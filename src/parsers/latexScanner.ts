// Low-level LaTeX scanning primitives shared by the citation, glossary and label
// parsers: blank comments without shifting offsets, match braces through
// nesting, and skip the `*` / `[opt]` / `(note)` arguments before a command's
// first mandatory group.
//
// `\cite[p.~5]{key}`, `\gls[format=textbf]{key}` and `\cref{sec:a,sec:b}` are the
// same scanning problem wearing different names, which is why this lives in one
// place. No `vscode` import, so it is unit-testable on its own.

/**
 * Return a same-length copy of `text` with LaTeX comments (an unescaped `%` to
 * the end of its line) replaced by spaces.
 *
 * Length preservation is the whole point: every parser reports positions as
 * offsets into the *original* text, so blanking must never move a character.
 * An escaped `\%` is a literal percent sign and does not start a comment.
 */
export function blankComments(text: string): string {
  const out = text.split("");
  let inComment = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (ch === "\n") {
      inComment = false;
      continue;
    }
    if (inComment) {
      out[i] = " ";
      continue;
    }
    if (ch === "%" && !isEscaped(out, i)) {
      inComment = true;
      out[i] = " ";
    }
  }
  return out.join("");
}

/**
 * True if the character at `index` is escaped by a backslash.
 *
 * Counts the run of preceding backslashes: an odd run escapes the character, an
 * even run is a sequence of literal backslashes (`\\%` *does* start a comment,
 * because `\\` is a line break and the `%` that follows is bare).
 */
function isEscaped(chars: readonly string[], index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && chars[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

/**
 * Index of the `}` matching the `{` at `openIndex`, or -1 when unbalanced.
 *
 * Escaped braces (`\{`, `\}`) are literal characters and do not affect depth.
 */
export function matchBrace(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "{" && ch !== "}") {
      continue;
    }
    if (isEscapedAt(text, i)) {
      continue;
    }
    if (ch === "{") {
      depth++;
    } else {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/** `isEscaped` over a string rather than a char array. */
function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

/** First index at or after `pos` that is not whitespace. */
export function skipWhitespace(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && /\s/.test(text[i])) {
    i++;
  }
  return i;
}

/** The bounds of a `{...}` group: inner content, plus where scanning resumes. */
export interface BraceGroup {
  /** Offset of the first character *inside* the braces. */
  readonly start: number;
  /** Offset of the closing `}`. */
  readonly end: number;
  /** Offset just past the closing `}`. */
  readonly after: number;
}

/** Options for {@link nextGroup}. */
export interface NextGroupOptions {
  /** Consume a `*` immediately after the command name (`\gls*{k}`). Default true. */
  readonly star?: boolean;
  /** Consume `[...]` optional arguments. Default true. */
  readonly brackets?: boolean;
  /** Consume up to this many `(...)` arguments (biblatex multinotes). Default 0. */
  readonly parens?: number;
}

/**
 * From `pos`, skip the modifiers described by `options` and return the bounds of
 * the `{...}` group that follows.
 *
 * Returns `undefined` when no group follows, which is what stops a bare `\cite`
 * or a trailing `\gls` at end-of-file from swallowing unrelated text.
 */
export function nextGroup(
  text: string,
  pos: number,
  options: NextGroupOptions = {},
): BraceGroup | undefined {
  const { star = true, brackets = true, parens = 0 } = options;
  let i = skipWhitespace(text, pos);

  if (star && text[i] === "*") {
    i = skipWhitespace(text, i + 1);
  }

  for (let n = 0; n < parens && text[i] === "("; n++) {
    const close = text.indexOf(")", i + 1);
    if (close === -1) {
      break;
    }
    i = skipWhitespace(text, close + 1);
  }

  if (brackets) {
    while (text[i] === "[") {
      // Optional arguments may themselves contain brackets in rare cases, but
      // the flat scan matches how LaTeX itself reads them and keeps a stray
      // `[` from consuming the rest of the file.
      const close = text.indexOf("]", i + 1);
      if (close === -1) {
        return undefined;
      }
      i = skipWhitespace(text, close + 1);
    }
  }

  if (text[i] !== "{") {
    return undefined;
  }
  const end = matchBrace(text, i);
  if (end === -1) {
    return undefined;
  }
  return { start: i + 1, end, after: end + 1 };
}

/** One comma-separated item inside a group, with its absolute offset. */
export interface SplitItem {
  /** The trimmed item text. */
  readonly value: string;
  /** Absolute offset of the item's first non-space character. */
  readonly offset: number;
}

/**
 * Split the content of a group into comma-separated items, keeping each item's
 * absolute offset so callers can report an exact column.
 *
 * Empty items are dropped, so `{a,,b,}` yields just `a` and `b`.
 */
export function splitCommaList(
  text: string,
  start: number,
  end: number,
): SplitItem[] {
  const items: SplitItem[] = [];
  const raw = text.slice(start, end);
  let cursor = 0;
  for (const part of raw.split(",")) {
    const leading = part.length - part.trimStart().length;
    const value = part.trim();
    if (value) {
      items.push({ value, offset: start + cursor + leading });
    }
    cursor += part.length + 1; // account for the split comma
  }
  return items;
}

/**
 * Parse a brace-aware `key=value, key={v,alue}` list, as used by
 * `\newglossaryentry{key}{name=..., plural=...}`.
 *
 * Splitting on commas naively is wrong because values routinely contain commas
 * inside braces (`description={a, b and c}`), so this walks the string tracking
 * brace depth. Keys are lower-cased; values keep their case but are stripped of
 * one layer of wrapping braces.
 */
export function parseKeyValueList(content: string): Map<string, string> {
  const result = new Map<string, string>();
  let depth = 0;
  let itemStart = 0;

  const commit = (endIndex: number): void => {
    const item = content.slice(itemStart, endIndex);
    const eq = indexOfTopLevelEquals(item);
    if (eq === -1) {
      return;
    }
    const key = item.slice(0, eq).trim().toLowerCase();
    if (key && !result.has(key)) {
      result.set(key, unwrapBraces(item.slice(eq + 1).trim()));
    }
  };

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if ((ch === "{" || ch === "}") && !isEscapedAt(content, i)) {
      depth += ch === "{" ? 1 : -1;
    } else if (ch === "," && depth === 0) {
      commit(i);
      itemStart = i + 1;
    }
  }
  commit(content.length);
  return result;
}

/** Index of the first `=` at brace depth zero, or -1. */
function indexOfTopLevelEquals(item: string): number {
  let depth = 0;
  for (let i = 0; i < item.length; i++) {
    const ch = item[i];
    if ((ch === "{" || ch === "}") && !isEscapedAt(item, i)) {
      depth += ch === "{" ? 1 : -1;
    } else if (ch === "=" && depth === 0) {
      return i;
    }
  }
  return -1;
}

/** Strip one layer of wrapping braces: `{Foo}` -> `Foo`, `{a}{b}` -> unchanged. */
function unwrapBraces(value: string): string {
  if (value.length < 2 || value[0] !== "{") {
    return value;
  }
  // Only unwrap when the opening brace closes at the very end, so `{a}{b}` and
  // `{a} plus {b}` keep their structure.
  return matchBrace(value, 0) === value.length - 1 ? value.slice(1, -1) : value;
}
