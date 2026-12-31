import type {
  LabelDefinition,
  LabelReference,
  LabelTarget,
} from "../model/labelTypes.js";
import {
  FLOAT_ENVIRONMENTS,
  SECTIONING_COMMANDS,
  sectioningLevel,
} from "../model/labelTypes.js";
import {
  buildLineIndex,
  getLineText,
  offsetToPosition,
  type LineIndex,
} from "../util/position.js";
import {
  blankComments,
  nextGroup,
  parseKeyValueList,
  skipWhitespace,
  splitCommaList,
} from "./latexScanner.js";

// Parses the three things the label feature reasons about — sectioning headings,
// float environments, `\label` definitions and `\ref`-family references — in one
// pass over the same comment-blanked text, so a target and its label are matched
// against identical offsets.
//
// Commented-out source is invisible here. That is deliberate: it makes a
// commented-out section behave exactly like a deleted one, which the lifecycle
// in managedLabelStore.ts is built to handle.

/** Longest first, so `\subsection` never matches as `\section`. */
const HEADING_COMMAND = new RegExp(
  `\\\\(${[...SECTIONING_COMMANDS].sort((a, b) => b.length - a.length).join("|")})(?![A-Za-z@])`,
  "g",
);

/** `\begin{figure}`, `\begin{table*}`, … */
const FLOAT_BEGIN = new RegExp(
  `\\\\begin\\s*\\{\\s*(${[...FLOAT_ENVIRONMENTS].sort((a, b) => b.length - a.length).join("|")})(\\*?)\\s*\\}`,
  "g",
);

const LABEL_COMMAND = /\\label(?![A-Za-z@])/g;

/** Commands that pull an external file into a float — the slug source. */
const INCLUDE_COMMAND =
  /\\(includegraphics|includesvg|includepdf|lstinputlisting|input|include|import|subimport)(?![A-Za-z@])/g;

/** Extensions stripped from an included path before it becomes a slug. */
const ASSET_EXTENSIONS =
  /\.(tex|pdf|png|jpe?g|eps|ps|svg|tikz|pgf|gif|bmp|csv|txt)$/i;

/**
 * Commands that reference a label: plain LaTeX, hyperref, cleveref, varioref
 * and zref.
 */
const REFERENCE_COMMANDS = [
  "ref",
  "pageref",
  "eqref",
  "autoref",
  "autopageref",
  "nameref",
  "Nameref",
  "vref",
  "Vref",
  "vpageref",
  "Vpageref",
  "vrefrange",
  "vpagerefrange",
  "fref",
  "Fref",
  "cref",
  "Cref",
  "crefrange",
  "Crefrange",
  "cpageref",
  "Cpageref",
  "cpagerefrange",
  "Cpagerefrange",
  "labelcref",
  "labelcpageref",
  "namecref",
  "nameCref",
  "namecrefs",
  "nameCrefs",
  "lcnamecref",
  "lcnamecrefs",
  "zref",
  "zpageref",
  "hyperref",
] as const;

const REFERENCE_COMMAND = new RegExp(
  `\\\\(${[...REFERENCE_COMMANDS].sort((a, b) => b.length - a.length).join("|")})(?![A-Za-z@])`,
  "g",
);

/** Reference commands taking two mandatory label arguments: `\crefrange{a}{b}`. */
const RANGE_REFERENCE_COMMANDS: ReadonlySet<string> = new Set([
  "crefrange",
  "Crefrange",
  "cpagerefrange",
  "Cpagerefrange",
  "vrefrange",
  "vpagerefrange",
]);

/** Everything one pass over a `.tex` file yields for the label feature. */
export interface LabelParseResult {
  /** Headings and floats that can carry a generated label, in source order. */
  readonly targets: LabelTarget[];
  readonly labels: LabelDefinition[];
  readonly references: LabelReference[];
}

/**
 * Parse targets, label definitions and label references from a `.tex` file.
 *
 * @param text     Raw file contents.
 * @param filePath Absolute path, stamped onto every returned record.
 */
export function parseLabels(text: string, filePath: string): LabelParseResult {
  const clean = blankComments(text);
  const lineIndex = buildLineIndex(text);
  const labels = parseLabelDefinitions(clean, filePath, lineIndex);

  const targets = [
    ...parseHeadings(clean, filePath, lineIndex, labels),
    ...parseFloats(clean, filePath, lineIndex, labels),
  ].sort((a, b) => a.commandOffset - b.commandOffset);

  return {
    targets,
    labels,
    references: parseReferences(clean, filePath, lineIndex),
  };
}

// ---- Headings -------------------------------------------------------------

function parseHeadings(
  clean: string,
  filePath: string,
  lineIndex: LineIndex,
  labels: readonly LabelDefinition[],
): LabelTarget[] {
  const headings: LabelTarget[] = [];

  HEADING_COMMAND.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HEADING_COMMAND.exec(clean)) !== null) {
    const command = match[1];
    let cursor = match.index + match[0].length;

    const afterStar = skipWhitespace(clean, cursor);
    const starred = clean[afterStar] === "*";
    if (starred) {
      cursor = afterStar + 1;
    }

    // `\section[Short ToC title]{Real title}` — the slug comes from the
    // mandatory group, which is what renders in the body.
    const group = nextGroup(clean, cursor, { star: false });
    if (!group) {
      continue;
    }

    const position = offsetToPosition(lineIndex, match.index);
    headings.push({
      kind: "heading",
      command,
      level: sectioningLevel(command),
      starred,
      titleText: clean.slice(group.start, group.end),
      filePath,
      line: position.line,
      character: position.character,
      commandOffset: match.index,
      endOffset: group.after,
      // Anchored on the line of the *closing* brace: a title spread over
      // several lines would otherwise get its label inside its own braces.
      insertOffset: endOfLineOffset(
        lineIndex,
        offsetToPosition(lineIndex, group.end).line,
      ),
      lineText: getLineText(lineIndex, position.line),
      indent: leadingWhitespace(lineIndex, position.line),
      label: attachedLabelOf(clean, group, labels),
    });

    HEADING_COMMAND.lastIndex = group.after;
  }

  return headings;
}

/**
 * Find the `\label{...}` that belongs to a heading.
 *
 * Only two placements count: inside the heading's own braces, or after the
 * closing brace with nothing but whitespace in between. The scan stops at the
 * first real character rather than hunting forward — anything looser would let a
 * heading claim a figure's label further down and then rename it out from under
 * every reference to that figure.
 *
 * Comments were blanked to spaces before parsing, which is what makes the very
 * common `\section{X}%` + newline + `\label{sec:x}` idiom attach correctly.
 */
function attachedLabelOf(
  clean: string,
  group: { start: number; end: number; after: number },
  labels: readonly LabelDefinition[],
): LabelDefinition | undefined {
  const inside = labels.find(
    (label) =>
      label.commandOffset >= group.start && label.commandOffset < group.end,
  );
  if (inside) {
    return inside;
  }
  const next = skipWhitespace(clean, group.after);
  return labels.find((label) => label.commandOffset === next);
}

// ---- Floats ---------------------------------------------------------------

/**
 * Parse `\begin{figure}…\end{figure}` and friends.
 *
 * A float's label name comes from the file it includes when there is one —
 * `\includegraphics{figures/test-architecture}` gives `fig:test-architecture` —
 * because that name is stable, unique and already meaningful, whereas a caption
 * is prose that gets reworded. The caption is the fallback.
 */
function parseFloats(
  clean: string,
  filePath: string,
  lineIndex: LineIndex,
  labels: readonly LabelDefinition[],
): LabelTarget[] {
  const floats: LabelTarget[] = [];

  FLOAT_BEGIN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FLOAT_BEGIN.exec(clean)) !== null) {
    const environment = match[1];
    const bodyStart = match.index + match[0].length;
    const end = findEnvironmentEnd(clean, environment, bodyStart);
    if (!end) {
      continue;
    }
    FLOAT_BEGIN.lastIndex = end.after;

    const body = clean.slice(bodyStart, end.bodyEnd);
    const caption = findCaption(clean, bodyStart, end.bodyEnd);
    const position = offsetToPosition(lineIndex, match.index);

    // `\begin{lstlisting}[label={lst:x}]` declares its label in the option
    // list rather than with a `\label` macro. Treat that as already labelled:
    // the extension cannot manage it, and must not add a second one.
    if (hasKeyValueLabel(clean, bodyStart)) {
      continue;
    }

    floats.push({
      kind: "float",
      command: environment,
      starred: false,
      titleText: caption?.text ?? "",
      shortCaption: caption?.shortText,
      includeName: findIncludeName(body),
      filePath,
      line: position.line,
      character: position.character,
      commandOffset: match.index,
      endOffset: end.after,
      // LaTeX numbers a float at its `\caption`, so the label must follow the
      // caption to pick up the right number. Without one, put it just before
      // `\end{...}`. Either way it is clamped to stay inside the environment,
      // which matters for a float written entirely on one line.
      insertOffset: Math.min(
        caption
          ? endOfLineOffset(
              lineIndex,
              offsetToPosition(lineIndex, caption.end).line,
            )
          : endOfLineOffset(
              lineIndex,
              Math.max(
                0,
                offsetToPosition(lineIndex, end.beginEndOffset).line - 1,
              ),
            ),
        end.beginEndOffset,
      ),
      lineText: getLineText(lineIndex, position.line),
      indent: floatIndent(lineIndex, caption, position.line),
      label: labels.find(
        (label) =>
          label.commandOffset >= bodyStart && label.commandOffset < end.bodyEnd,
      ),
    });
  }

  return floats;
}

/** Indent a float's label like its caption, falling back to the `\begin` line + one tab. */
function floatIndent(
  lineIndex: LineIndex,
  caption: { end: number } | undefined,
  beginLine: number,
): string {
  if (caption) {
    return leadingWhitespace(
      lineIndex,
      offsetToPosition(lineIndex, caption.end).line,
    );
  }
  const outer = leadingWhitespace(lineIndex, beginLine);
  return `${outer}\t`;
}

/** Locate the matching `\end{env}`, allowing the same environment to nest. */
function findEnvironmentEnd(
  clean: string,
  environment: string,
  from: number,
): { bodyEnd: number; beginEndOffset: number; after: number } | undefined {
  const marker = new RegExp(
    `\\\\(begin|end)\\s*\\{\\s*${environment}\\*?\\s*\\}`,
    "g",
  );
  marker.lastIndex = from;
  let depth = 0;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(clean)) !== null) {
    if (match[1] === "begin") {
      depth++;
      continue;
    }
    if (depth === 0) {
      return {
        bodyEnd: match.index,
        beginEndOffset: match.index,
        after: match.index + match[0].length,
      };
    }
    depth--;
  }
  return undefined;
}

/**
 * The first `\caption{...}` in a range, with its text and closing offset.
 *
 * `\caption[Short form]{The long form, spelled out}` is read as both: the
 * optional argument is the name the author chose for the List of Figures, which
 * is a title rather than the prose the mandatory one usually is. `shortText` is
 * therefore the better slug source, and the planner prefers it — see
 * {@link slugSource}.
 *
 * `end` stays the closing brace of the *mandatory* group either way, because
 * that is where the float is numbered and so where its label must go.
 */
function findCaption(
  clean: string,
  from: number,
  to: number,
): { text: string; shortText?: string; end: number } | undefined {
  const caption = /\\caption(?![A-Za-z@])/g;
  caption.lastIndex = from;
  const match = caption.exec(clean);
  if (!match || match.index >= to) {
    return undefined;
  }

  // `\caption*` is unnumbered but still names the float, so the star is stepped
  // over rather than treated as the end of the command.
  let cursor = skipWhitespace(clean, match.index + match[0].length);
  if (clean[cursor] === "*") {
    cursor = skipWhitespace(clean, cursor + 1);
  }

  const short = readBracketArgument(clean, cursor);
  if (short) {
    cursor = short.after;
  }

  // Brackets are already consumed above; letting `nextGroup` do it again would
  // silently skip a second optional argument that is not a caption's to have.
  const group = nextGroup(clean, cursor, { star: false, brackets: false });
  if (!group || group.end > to) {
    return undefined;
  }
  return {
    text: clean.slice(group.start, group.end),
    shortText: short
      ? clean.slice(short.start, short.end).trim() || undefined
      : undefined,
    end: group.end,
  };
}

/**
 * The basename of the first file a float includes, or `undefined`.
 *
 * Directories and a known asset extension are stripped, so
 * `figures/arch/test-architecture.pdf` and `figures/test-architecture.tex` both
 * yield `test-architecture`.
 */
function findIncludeName(body: string): string | undefined {
  INCLUDE_COMMAND.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INCLUDE_COMMAND.exec(body)) !== null) {
    // `\subimport{dir/}{file}` takes two groups; the second names the file.
    const groups = match[1] === "subimport" || match[1] === "import" ? 2 : 1;
    let cursor = match.index + match[0].length;
    let path: string | undefined;
    for (let n = 0; n < groups; n++) {
      const group = nextGroup(body, cursor, { brackets: n === 0 });
      if (!group) {
        path = undefined;
        break;
      }
      path = body.slice(group.start, group.end).trim();
      cursor = group.after;
    }
    const basename = path ? basenameOf(path) : undefined;
    if (basename) {
      return basename;
    }
  }
  return undefined;
}

/** Last path segment with any known asset extension removed. */
export function basenameOf(path: string): string | undefined {
  const segment = path.split(/[\\/]/).pop()?.trim();
  if (!segment) {
    return undefined;
  }
  const stripped = segment.replace(ASSET_EXTENSIONS, "").trim();
  return stripped.length > 0 ? stripped : undefined;
}

/** True when a `\begin{...}[...]` option list already carries a `label=`. */
function hasKeyValueLabel(clean: string, bodyStart: number): boolean {
  const i = skipWhitespace(clean, bodyStart);
  if (clean[i] !== "[") {
    return false;
  }
  const close = clean.indexOf("]", i + 1);
  return (
    close !== -1 && parseKeyValueList(clean.slice(i + 1, close)).has("label")
  );
}

// ---- Label definitions ----------------------------------------------------

function parseLabelDefinitions(
  clean: string,
  filePath: string,
  lineIndex: LineIndex,
): LabelDefinition[] {
  const definitions: LabelDefinition[] = [];

  LABEL_COMMAND.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LABEL_COMMAND.exec(clean)) !== null) {
    const group = nextGroup(clean, match.index + match[0].length, {
      star: false,
    });
    if (!group) {
      continue;
    }
    const name = clean.slice(group.start, group.end).trim();

    // An empty `\label{}` is recorded rather than skipped. It is a slot the user
    // opened but has not named, and a target that carries one must not be seen
    // as unlabelled — otherwise a second label gets inserted above it. The name
    // range spans the whole group so filling it in replaces any stray spaces.
    const nameStart = name
      ? group.start + indexOfTrimmedStart(clean, group.start, group.end)
      : group.start;
    const nameEnd = name ? nameStart + name.length : group.end;

    const position = offsetToPosition(lineIndex, nameStart);
    definitions.push({
      name,
      filePath,
      line: position.line,
      character: position.character,
      endCharacter: position.character + (nameEnd - nameStart),
      commandOffset: match.index,
      nameStart,
      nameEnd,
      endOffset: group.after,
      lineText: getLineText(lineIndex, position.line),
    });
    LABEL_COMMAND.lastIndex = group.after;
  }

  return definitions;
}

function indexOfTrimmedStart(text: string, start: number, end: number): number {
  const slice = text.slice(start, end);
  return slice.length - slice.trimStart().length;
}

// ---- References -----------------------------------------------------------

function parseReferences(
  clean: string,
  filePath: string,
  lineIndex: LineIndex,
): LabelReference[] {
  const references: LabelReference[] = [];

  REFERENCE_COMMAND.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = REFERENCE_COMMAND.exec(clean)) !== null) {
    const command = match[1];
    const cursor = match.index + match[0].length;

    // `\hyperref[label]{link text}` is the odd one out: its label is in the
    // OPTIONAL argument, and its mandatory group is prose that must never be
    // rewritten.
    if (command === "hyperref") {
      const bracket = readBracketArgument(clean, cursor);
      if (bracket) {
        pushReference(
          clean,
          bracket.start,
          bracket.end,
          command,
          filePath,
          lineIndex,
          references,
        );
        REFERENCE_COMMAND.lastIndex = bracket.after;
      }
      continue;
    }

    const first = nextGroup(clean, cursor);
    if (!first) {
      continue;
    }
    pushReference(
      clean,
      first.start,
      first.end,
      command,
      filePath,
      lineIndex,
      references,
    );
    let resumeAt = first.after;

    // `\crefrange{first}{last}` names two labels; both must follow a rename.
    if (RANGE_REFERENCE_COMMANDS.has(command)) {
      const second = nextGroup(clean, first.after, {
        star: false,
        brackets: false,
      });
      if (second) {
        pushReference(
          clean,
          second.start,
          second.end,
          command,
          filePath,
          lineIndex,
          references,
        );
        resumeAt = second.after;
      }
    }

    REFERENCE_COMMAND.lastIndex = resumeAt;
  }

  return references;
}

/**
 * Add one reference per comma-separated name. cleveref's `\cref{a,b}` is a list;
 * plain `\ref` takes one name, but a label may not contain a comma either way.
 */
function pushReference(
  clean: string,
  start: number,
  end: number,
  command: string,
  filePath: string,
  lineIndex: LineIndex,
  out: LabelReference[],
): void {
  for (const item of splitCommaList(clean, start, end)) {
    const position = offsetToPosition(lineIndex, item.offset);
    out.push({
      name: item.value,
      command,
      filePath,
      line: position.line,
      character: position.character,
      endCharacter: position.character + item.value.length,
      nameStart: item.offset,
      nameEnd: item.offset + item.value.length,
      lineText: getLineText(lineIndex, position.line),
    });
  }
}

/**
 * Bounds of the `[...]` optional argument at `pos`, or `undefined`.
 *
 * The closing bracket is matched rather than searched for: a short caption is
 * ordinary prose and routinely contains one inside a group or a nested optional
 * argument — `\caption[Values in $[0,1]$]{…}`, `\caption[After \cite[p.~5]{x}]{…}`
 * — where the first `]` is not the end of anything. A backslash escapes the
 * character after it, so `\[`, `\]` and the `\\[1ex]` line-break option all read
 * correctly.
 *
 * `\hyperref[…]` shares this, harmlessly: a label name can hold none of these
 * characters, so both scans agree there.
 */
function readBracketArgument(
  text: string,
  pos: number,
): { start: number; end: number; after: number } | undefined {
  const i = skipWhitespace(text, pos);
  if (text[i] !== "[") {
    return undefined;
  }
  let braces = 0;
  let brackets = 0;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") {
      j++;
    } else if (ch === "{") {
      braces++;
    } else if (ch === "}") {
      braces = Math.max(0, braces - 1);
    } else if (braces > 0) {
      continue;
    } else if (ch === "[") {
      brackets++;
    } else if (ch === "]") {
      if (brackets === 0) {
        return { start: i + 1, end: j, after: j + 1 };
      }
      brackets--;
    }
  }
  return undefined;
}

// ---- Line helpers ---------------------------------------------------------

function leadingWhitespace(lineIndex: LineIndex, line: number): string {
  return /^[ \t]*/.exec(rawLine(lineIndex, line))?.[0] ?? "";
}

function rawLine(lineIndex: LineIndex, line: number): string {
  const { text, lineStarts } = lineIndex;
  const start = lineStarts[line];
  const end = line + 1 < lineStarts.length ? lineStarts[line + 1] : text.length;
  return text.slice(start, end);
}

/** Absolute offset of the end of a line, before its `\r?\n` terminator. */
function endOfLineOffset(lineIndex: LineIndex, line: number): number {
  const { text, lineStarts } = lineIndex;
  const start = lineStarts[line];
  const end = line + 1 < lineStarts.length ? lineStarts[line + 1] : text.length;
  let stop = end;
  while (stop > start && (text[stop - 1] === "\n" || text[stop - 1] === "\r")) {
    stop--;
  }
  return stop;
}
