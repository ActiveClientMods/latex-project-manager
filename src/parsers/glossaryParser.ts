import type {
  GlossaryEntry,
  GlossaryEntryKind,
  GlossaryUsage,
} from "../model/glossaryTypes.js";
import {
  buildLineIndex,
  getLineText,
  offsetToPosition,
} from "../util/position.js";
import {
  blankComments,
  nextGroup,
  parseKeyValueList,
  skipWhitespace,
  type BraceGroup,
} from "./latexScanner.js";

// Parsers for `glossaries` / `glossaries-extra`.
//
// Declarations take positional arguments whose meaning depends on the command,
// so each needs a spec:
//     \newacronym[opts]{key}{short}{long}
//     \newglossaryentry{matrix}{name=matrix, description={...}}
//
// Usages all put the key in their first mandatory group, whatever else they
// take, so one generic scan covers all ~70 variants:
//     \gls{key}   \gls*[format=textbf]{key}[insert]   \glslink{key}{link text}
//
// Both scans run over comment-blanked text, so a commented-out `\gls` is not
// counted — as with a commented `\cite`.
//
// A third scan reads macro definitions, for two reasons that are really one:
// the body of `\newcommand{\acrofirst}[2]{...\glsentryshort{#1}...}` contains
// glossary commands applied to *parameter tokens*, which are not keys and must
// never be indexed — while simultaneously proving that `\acrofirst`'s first
// argument IS a key everywhere else in the project.

// ---- Key validity ---------------------------------------------------------

/**
 * Characters that can never occur in a glossary key.
 *
 * `#` is the important one. A macro parameter token (`#1`, and `##1` inside a
 * nested definition) is not a key and never can be — `\newacronym{#1}{...}` is
 * not expressible — so a `\glsentryshortpl{##1}` sitting in a `\renewcommand`
 * body must not enter the index. Without this guard it becomes a phantom entry
 * named `##1`, listed in the Glossary view and reported as undefined in the
 * Problems panel.
 *
 * The rest are LaTeX control characters that would have terminated the group or
 * changed meaning long before `glossaries` ever saw them. `_` is deliberately
 * absent: it is awkward in LaTeX but keys like `payment_services` are common and
 * do work, and wrongly rejecting one silently drops a real usage — the failure
 * this guard exists to prevent, pointed the other way.
 */
const INVALID_KEY_CHARACTER = /[#\\{}%$&^~]/;

/**
 * True when `key` could plausibly be a glossary key.
 *
 * Deliberately a character test rather than a whitelist: entries are keyed by
 * arbitrary user text, and rejecting something merely unusual would silently
 * drop a real usage — the failure mode this whole guard exists to avoid.
 */
export function isValidGlossaryKey(key: string): boolean {
  return key.length > 0 && !INVALID_KEY_CHARACTER.test(key);
}

// ---- Declarations ---------------------------------------------------------

/**
 * Declaration commands and what their positional arguments mean.
 *
 * All indices count *mandatory* `{...}` groups only, starting at 0 for the key.
 * The optional `[...]` list is not a group and does not shift them.
 */
interface DeclarationSpec {
  readonly kind: GlossaryEntryKind;
  /** Total mandatory groups to read. */
  readonly arity: number;
  /** Index of the `key=value` argument, or -1. */
  readonly keyValueArg: number;
  /** Index of the short form, or -1. */
  readonly shortArg: number;
  /** Index of the long form, or -1. */
  readonly longArg: number;
  /** Index of a standalone description argument, or -1. */
  readonly descriptionArg: number;
}

const DECLARATIONS: Readonly<Record<string, DeclarationSpec>> = {
  // \newacronym[opts]{key}{short}{long}
  newacronym: {
    kind: "acronym",
    arity: 3,
    keyValueArg: -1,
    shortArg: 1,
    longArg: 2,
    descriptionArg: -1,
  },
  // \newabbreviation[opts]{key}{short}{long}   (glossaries-extra)
  newabbreviation: {
    kind: "abbreviation",
    arity: 3,
    keyValueArg: -1,
    shortArg: 1,
    longArg: 2,
    descriptionArg: -1,
  },
  // \newacro[opts]{key}{short}{long} — alias shipped by some classes.
  newacro: {
    kind: "acronym",
    arity: 3,
    keyValueArg: -1,
    shortArg: 1,
    longArg: 2,
    descriptionArg: -1,
  },
  // \newglossaryentry{key}{name=..., description=...}
  newglossaryentry: {
    kind: "entry",
    arity: 2,
    keyValueArg: 1,
    shortArg: -1,
    longArg: -1,
    descriptionArg: -1,
  },
  // \longnewglossaryentry{key}{name=...}{description}
  longnewglossaryentry: {
    kind: "entry",
    arity: 3,
    keyValueArg: 1,
    shortArg: -1,
    longArg: -1,
    descriptionArg: 2,
  },
  // \provideglossaryentry{key}{name=...}
  provideglossaryentry: {
    kind: "entry",
    arity: 2,
    keyValueArg: 1,
    shortArg: -1,
    longArg: -1,
    descriptionArg: -1,
  },
  // \glsxtrnewsymbol[opts]{key}{symbol}
  glsxtrnewsymbol: {
    kind: "symbol",
    arity: 2,
    keyValueArg: -1,
    shortArg: -1,
    longArg: -1,
    descriptionArg: -1,
  },
  // \newdualentry[opts]{key}{short}{long}{description} — a widely-copied recipe.
  newdualentry: {
    kind: "acronym",
    arity: 4,
    keyValueArg: -1,
    shortArg: 1,
    longArg: 2,
    descriptionArg: 3,
  },
};

const DECLARATION_COMMAND = new RegExp(
  `\\\\(${Object.keys(DECLARATIONS)
    .sort((a, b) => b.length - a.length)
    .join("|")})(?![A-Za-z@])`,
  "g",
);

/**
 * Parse every glossary/acronym declaration in a file's text.
 *
 * @param text     Raw file contents.
 * @param filePath Absolute path, stamped onto each entry.
 */
export function parseGlossaryDefinitions(
  text: string,
  filePath: string,
): GlossaryEntry[] {
  const clean = blankComments(text);
  const lineIndex = buildLineIndex(text);
  const entries: GlossaryEntry[] = [];

  DECLARATION_COMMAND.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DECLARATION_COMMAND.exec(clean)) !== null) {
    const command = match[1];
    const spec = DECLARATIONS[command];
    let cursor = match.index + match[0].length;

    // Read the positional arguments. Only the first may be preceded by the
    // `[...]` option list, so later groups must not skip brackets — otherwise a
    // `[` in a description would swallow text.
    const groups: { start: number; end: number; after: number }[] = [];
    for (let n = 0; n < spec.arity; n++) {
      const group = nextGroup(clean, cursor, {
        brackets: n === 0,
        star: n === 0,
      });
      if (!group) {
        break;
      }
      groups.push(group);
      cursor = group.after;
    }
    // The key argument is the first group; without it there is nothing to record.
    if (groups.length === 0) {
      continue;
    }
    DECLARATION_COMMAND.lastIndex = cursor;

    const keyGroup = groups[0];
    const key = clean.slice(keyGroup.start, keyGroup.end).trim();
    if (!isValidGlossaryKey(key)) {
      continue;
    }

    const keyOffset =
      keyGroup.start + leadingSpaceCount(clean, keyGroup.start, keyGroup.end);
    const position = offsetToPosition(lineIndex, keyOffset);

    const options = readOptionList(clean, match.index + match[0].length);
    const fields =
      spec.keyValueArg >= 0 && groups[spec.keyValueArg]
        ? parseKeyValueList(
            clean.slice(
              groups[spec.keyValueArg].start,
              groups[spec.keyValueArg].end,
            ),
          )
        : new Map<string, string>();

    const groupText = (index: number): string | undefined => {
      const group = index >= 0 ? groups[index] : undefined;
      if (!group) {
        return undefined;
      }
      const value = clean.slice(group.start, group.end).trim();
      return value.length > 0 ? value : undefined;
    };

    const short = groupText(spec.shortArg) ?? pick(options, fields, "short");
    const long = groupText(spec.longArg) ?? pick(options, fields, "long");

    entries.push({
      key,
      kind: spec.kind,
      command,
      // An acronym's display name is its short form unless `name=` overrides it.
      name: pick(options, fields, "name") ?? short,
      short,
      long,
      description:
        groupText(spec.descriptionArg) ?? pick(options, fields, "description"),
      type: pick(options, fields, "type"),
      filePath,
      line: position.line,
      character: position.character,
      endCharacter: position.character + key.length,
    });
  }

  return entries;
}

/**
 * Read the `[key=value, ...]` option list that may follow a declaration command,
 * e.g. `\newacronym[type=abbrev]{os}{OS}{Operating System}`.
 */
function readOptionList(clean: string, pos: number): Map<string, string> {
  let i = pos;
  while (i < clean.length && /\s/.test(clean[i])) {
    i++;
  }
  if (clean[i] !== "[") {
    return new Map();
  }
  const close = clean.indexOf("]", i + 1);
  return close === -1
    ? new Map()
    : parseKeyValueList(clean.slice(i + 1, close));
}

/** Prefer an explicit `[option]` over a `key=value` field; both beat nothing. */
function pick(
  options: ReadonlyMap<string, string>,
  fields: ReadonlyMap<string, string>,
  name: string,
): string | undefined {
  const value = options.get(name) ?? fields.get(name);
  return value !== undefined && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function leadingSpaceCount(text: string, start: number, end: number): number {
  const slice = text.slice(start, end);
  return slice.length - slice.trimStart().length;
}

// ---- Usages ---------------------------------------------------------------

/** Commands that take a glossary key as their first mandatory argument. */
const USAGE_COMMANDS: readonly string[] = [
  // Core
  "gls",
  "Gls",
  "GLS",
  "glspl",
  "Glspl",
  "GLSpl",
  "glsdisp",
  "glslink",
  "glsadd",
  // Explicit field access
  "glstext",
  "Glstext",
  "GLStext",
  "glsplural",
  "Glsplural",
  "GLSplural",
  "glsfirst",
  "Glsfirst",
  "glsfirstplural",
  "Glsfirstplural",
  "glsname",
  "Glsname",
  "glssymbol",
  "Glssymbol",
  "glsdesc",
  "Glsdesc",
  "glsuseri",
  "glsentrytext",
  "Glsentrytext",
  "glsentryname",
  "Glsentryname",
  "glsentryplural",
  "Glsentryplural",
  "glsentryfirst",
  "glsentryfirstplural",
  "glsentryshort",
  "Glsentryshort",
  "glsentryshortpl",
  "Glsentryshortpl",
  "glsentrylong",
  "Glsentrylong",
  "glsentrylongpl",
  "Glsentrylongpl",
  "glsentrydesc",
  "glsentrysymbol",
  // First-use flag control. These name a key without typesetting it, which
  // still makes the entry "used" — and, more usefully, a `\glsunset{#1}` in a
  // macro body is a strong signal that the macro wraps a glossary key.
  "glsunset",
  "glsreset",
  "glslocalunset",
  "glslocalreset",
  // Acronym family
  "acrshort",
  "Acrshort",
  "ACRshort",
  "acrshortpl",
  "Acrshortpl",
  "ACRshortpl",
  "acrlong",
  "Acrlong",
  "ACRlong",
  "acrlongpl",
  "Acrlongpl",
  "ACRlongpl",
  "acrfull",
  "Acrfull",
  "ACRfull",
  "acrfullpl",
  "Acrfullpl",
  "ACRfullpl",
  // `\ac` shortcuts
  "ac",
  "Ac",
  "acp",
  "Acp",
  "acs",
  "Acs",
  "acsp",
  "acl",
  "Acl",
  "aclp",
  "acf",
  "Acf",
  "acfp",
  // glossaries-extra
  "glsxtrshort",
  "Glsxtrshort",
  "glsxtrshortpl",
  "glsxtrlong",
  "Glsxtrlong",
  "glsxtrlongpl",
  "glsxtrfull",
  "Glsxtrfull",
  "glsxtrfullpl",
  "glsfmttext",
  "glsfmtshort",
  "glsfmtlong",
  "glsfmtname",
  "glsfmtplural",
];

/**
 * A command whose Nth mandatory group holds a glossary key.
 *
 * Every built-in command puts the key first, but a project's own wrapper need
 * not: `\myterm{display text}{key}` is just as reasonable as
 * `\acrofirst{key}{display text}`.
 */
export interface GlossaryUsageCommand {
  /** Command name without its backslash, e.g. `acrofirst`. */
  readonly command: string;
  /** 1-based index of the mandatory group holding the key. */
  readonly keyArgument: number;
}

/** Command names are spliced into a regex, so only real macro names are taken. */
const MACRO_NAME = /^[A-Za-z@]+$/;

/** A compiled scanner for one set of usage commands. */
interface UsageMatcher {
  readonly regex: RegExp;
  readonly keyArgumentOf: ReadonlyMap<string, number>;
}

// One entry is enough: a scan uses the same command set for every file, so the
// matcher is rebuilt only when settings or a wrapper definition change. The
// built-in matcher is held separately because wrapper detection interleaves with
// usage parsing and would otherwise evict the configured one on every file.
let cachedMatcher: { signature: string; matcher: UsageMatcher } | undefined;
let builtinMatcher: UsageMatcher | undefined;

function usageMatcher(extra: readonly GlossaryUsageCommand[]): UsageMatcher {
  if (extra.length === 0) {
    builtinMatcher ??= buildMatcher([]);
    return builtinMatcher;
  }

  const accepted = extra
    .filter((spec) => MACRO_NAME.test(spec.command) && spec.keyArgument >= 1)
    .map((spec) => ({
      command: spec.command,
      keyArgument: Math.trunc(spec.keyArgument),
    }));

  const signature = accepted
    .map((spec) => `${spec.command}:${spec.keyArgument}`)
    .sort()
    .join(" ");
  if (cachedMatcher?.signature === signature) {
    return cachedMatcher.matcher;
  }

  const matcher = buildMatcher(accepted);
  cachedMatcher = { signature, matcher };
  return matcher;
}

function buildMatcher(extra: readonly GlossaryUsageCommand[]): UsageMatcher {
  const keyArgumentOf = new Map<string, number>();
  for (const command of USAGE_COMMANDS) {
    keyArgumentOf.set(command, 1);
  }
  for (const spec of extra) {
    // Built-ins win. A wrapper detected as `gls` would be a parse bug, and a
    // typo in settings must not be able to break core scanning.
    if (!keyArgumentOf.has(spec.command)) {
      keyArgumentOf.set(spec.command, spec.keyArgument);
    }
  }

  return {
    regex: new RegExp(
      `\\\\(${[...keyArgumentOf.keys()].sort((a, b) => b.length - a.length).join("|")})(?![A-Za-z@])`,
      "g",
    ),
    keyArgumentOf,
  };
}

/**
 * Parse every glossary usage in a file's text.
 *
 * Configuration commands (`\makeglossaries`, `\printglossaries`, `\glsaddall`)
 * are absent from the list above, and the trailing `(?![A-Za-z@])` guard is what
 * stops `\glsaddall` being read as `\glsadd` followed by `all`.
 *
 * @param extraCommands Project-specific wrappers, from settings or from
 *                      {@link detectGlossaryWrapperCommands}.
 */
export function parseGlossaryUsages(
  text: string,
  filePath: string,
  extraCommands: readonly GlossaryUsageCommand[] = [],
): GlossaryUsage[] {
  const clean = blankComments(text);
  const lineIndex = buildLineIndex(text);
  const usages: GlossaryUsage[] = [];
  const { regex, keyArgumentOf } = usageMatcher(extraCommands);

  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(clean)) !== null) {
    const command = match[1];
    // `\gls*{key}` and `\gls[format=...]{key}` both put the key in the first
    // mandatory group; a wrapper may put it in a later one.
    const group = nthGroup(
      clean,
      match.index + match[0].length,
      keyArgumentOf.get(command) ?? 1,
    );
    if (!group) {
      continue;
    }
    const key = clean.slice(group.start, group.end).trim();
    regex.lastIndex = group.after;
    // A parameter token from a macro body (`\glsentryshort{#1}`) is not a key.
    if (!isValidGlossaryKey(key)) {
      continue;
    }

    const keyOffset =
      group.start + leadingSpaceCount(clean, group.start, group.end);
    const position = offsetToPosition(lineIndex, keyOffset);
    usages.push({
      key,
      command,
      filePath,
      line: position.line,
      character: position.character,
      endCharacter: position.character + key.length,
      lineText: getLineText(lineIndex, position.line),
    });
  }

  return usages;
}

/**
 * Read forward to the `n`th (1-based) mandatory group after a command.
 *
 * Only the first group may be preceded by `*` or `[...]`; consuming brackets
 * later would let a `[` inside prose swallow the rest of the argument.
 */
function nthGroup(
  clean: string,
  pos: number,
  n: number,
): { start: number; end: number; after: number } | undefined {
  let cursor = pos;
  let group: ReturnType<typeof nextGroup> = undefined;
  for (let i = 0; i < n; i++) {
    group = nextGroup(clean, cursor, { brackets: i === 0, star: i === 0 });
    if (!group) {
      return undefined;
    }
    cursor = group.after;
  }
  return group;
}

/** Exposed for tests: every usage command this parser recognises. */
export function usageCommandNames(): readonly string[] {
  return USAGE_COMMANDS;
}

/** Exposed for tests: every declaration command this parser recognises. */
export function declarationCommandNames(): string[] {
  return Object.keys(DECLARATIONS);
}

// ---- Wrapper detection ----------------------------------------------------

// Almost every LaTeX project eventually wraps `\gls` in a macro of its own:
//
//     \newcommand{\acrofirst}[2]{%
//         \hypertarget{acrofirst:#1}{\emph{#2}}%
//         \space(\hyperlink{\glolinkprefix #1}{\glsentryshort{#1}})\glsunset{#1}%
//     }
//
// From then on `\acrofirst{psd3}{...}` is how the project uses `psd3`, and a
// scanner that only knows the built-in commands reports the entry as unused.
//
// The definition itself says which argument is the key: `#1` is handed straight
// to `\glsentryshort` and `\glsunset`, and nothing but a key can be. That is a
// far better source of truth than a setting the user has to maintain by hand,
// so it is read automatically — the setting remains as the escape hatch for
// wrappers whose body hides the key behind another layer of macros.

/** Commands that define a macro, and how to find its body. */
const DEFINITION_COMMANDS: Readonly<Record<string, "latex" | "xparse">> = {
  // \newcommand{\name}[argc][default]{body}
  newcommand: "latex",
  renewcommand: "latex",
  providecommand: "latex",
  DeclareRobustCommand: "latex",
  // \NewDocumentCommand{\name}{mm}{body}
  NewDocumentCommand: "xparse",
  RenewDocumentCommand: "xparse",
  ProvideDocumentCommand: "xparse",
  DeclareDocumentCommand: "xparse",
  NewExpandableDocumentCommand: "xparse",
  DeclareExpandableDocumentCommand: "xparse",
};

const DEFINITION_COMMAND = new RegExp(
  `\\\\(${Object.keys(DEFINITION_COMMANDS)
    .sort((a, b) => b.length - a.length)
    .join("|")})(?![A-Za-z@])`,
  "g",
);

/**
 * A macro's own parameter token: `#1` … `#9`.
 *
 * Single hash only, and that is the point. `##1` inside a definition body
 * belongs to a macro being defined one level down — which is exactly what
 * `\renewcommand*{\Genplacrfullformat}[2]{...\Glsentrylongpl{##1}...}` is doing.
 * That hook is called by `glossaries` itself, never by the author, so reading it
 * as a project wrapper would add a command nobody writes.
 */
const OWN_PARAMETER = /^#([1-9])$/;

/**
 * Find every macro in a file that wraps a glossary command around one of its
 * own arguments.
 *
 * Detection is one level deep: the body must call a command this parser already
 * knows. A wrapper around a wrapper needs the explicit setting.
 *
 * @returns One spec per detected macro, in source order.
 */
export function detectGlossaryWrapperCommands(
  text: string,
): GlossaryUsageCommand[] {
  const clean = blankComments(text);
  const found = new Map<string, number>();

  DEFINITION_COMMAND.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DEFINITION_COMMAND.exec(clean)) !== null) {
    const flavour = DEFINITION_COMMANDS[match[1]];
    const name = readDefinedName(clean, match.index + match[0].length);
    if (!name) {
      continue;
    }

    // `\newcommand` puts `[argc][default]` before the body; `\NewDocumentCommand`
    // puts an argument-spec group there instead.
    const body =
      flavour === "xparse"
        ? skipGroupsThenBody(clean, name.after, 1)
        : nextGroup(clean, name.after, { star: false });
    if (!body) {
      continue;
    }
    DEFINITION_COMMAND.lastIndex = body.after;

    const keyArgument = keyArgumentIn(clean.slice(body.start, body.end));
    if (keyArgument !== undefined && !found.has(name.name)) {
      found.set(name.name, keyArgument);
    }
  }

  return [...found].map(([command, keyArgument]) => ({ command, keyArgument }));
}

/** Read the macro being defined, written either `{\name}` or bare `\name`. */
function readDefinedName(
  clean: string,
  pos: number,
): { name: string; after: number } | undefined {
  let i = skipWhitespace(clean, pos);
  if (clean[i] === "*") {
    i = skipWhitespace(clean, i + 1);
  }

  const braced = clean[i] === "{";
  if (braced) {
    i = skipWhitespace(clean, i + 1);
  }
  if (clean[i] !== "\\") {
    return undefined;
  }

  const name = /^[A-Za-z@]+/.exec(clean.slice(i + 1))?.[0];
  if (!name) {
    return undefined;
  }
  let after = i + 1 + name.length;
  if (braced) {
    after = skipWhitespace(clean, after);
    if (clean[after] !== "}") {
      return undefined;
    }
    after++;
  }
  return { name, after };
}

/** `\NewDocumentCommand`-style: skip `count` mandatory groups, then the body. */
function skipGroupsThenBody(
  clean: string,
  pos: number,
  count: number,
): BraceGroup | undefined {
  let cursor = pos;
  for (let i = 0; i < count; i++) {
    const group = nextGroup(clean, cursor, { star: false, brackets: false });
    if (!group) {
      return undefined;
    }
    cursor = group.after;
  }
  return nextGroup(clean, cursor, { star: false, brackets: false });
}

/**
 * The parameter number a macro body hands to a glossary command, or `undefined`.
 *
 * Scans with the built-in command set only, so detection cannot be influenced by
 * settings and can never be self-reinforcing.
 */
function keyArgumentIn(body: string): number | undefined {
  const { regex, keyArgumentOf } = usageMatcher([]);
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const group = nthGroup(
      body,
      match.index + match[0].length,
      keyArgumentOf.get(match[1]) ?? 1,
    );
    if (!group) {
      continue;
    }
    regex.lastIndex = group.after;
    const parameter = OWN_PARAMETER.exec(
      body.slice(group.start, group.end).trim(),
    );
    if (parameter) {
      return Number(parameter[1]);
    }
  }
  return undefined;
}
