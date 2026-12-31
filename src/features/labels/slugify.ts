// Text -> label slug.
//
// The four stages run in this order for a reason:
//   1. LaTeX markup, so `\"{U}ber` becomes `Ueber` rather than `U`.
//   2. German folding (ä->ae, ß->ss). Must precede step 3, which would otherwise
//      split `ä` into `a` + combining diaeresis and lose the `e`.
//   3. Unicode decomposition, reducing remaining accents to ASCII (é->e, ñ->n).
//   4. Collapse whatever is left into hyphen-separated words.
//
// No `vscode` import, so every rule is unit-testable directly.

/** Options controlling slug generation. */
export interface SlugOptions {
  /**
   * Maximum slug length, excluding the prefix. Truncation happens on a word
   * boundary. `0` disables the cap.
   */
  readonly maxLength?: number;
}

const DEFAULT_MAX_LENGTH = 60;

/** German umlauts and eszett. Applied before Unicode decomposition. */
const GERMAN_FOLDING: ReadonlyArray<readonly [RegExp, string]> = [
  [/ä/g, "ae"],
  [/ö/g, "oe"],
  [/ü/g, "ue"],
  [/Ä/g, "Ae"],
  [/Ö/g, "Oe"],
  [/Ü/g, "Ue"],
  [/ß/g, "ss"],
  [/ẞ/g, "Ss"],
];

/**
 * LaTeX accent macros. `\"{U}ber` and `Über` must fold identically, or the same
 * heading would get a different label depending on how it was typed.
 */
const ACCENT_MACROS: ReadonlyArray<readonly [RegExp, string]> = [
  // \"a and \"{a} -> ae, for the vowels German folds to two letters.
  [/\\"\s*\{\s*([aouAOU])\s*\}|\\"\s*([aouAOU])/g, "$1$2e"],
  // A diaeresis on any other letter is just the base letter.
  [/\\"\s*\{\s*([A-Za-z])\s*\}|\\"\s*([A-Za-z])/g, "$1$2"],
  // \'e \`a \^o \~n \=a \.z — the accent char is not a letter, so the braceless
  // form is unambiguous.
  [/\\(['`^~=.])\s*\{\s*([A-Za-z])\s*\}|\\(['`^~=.])\s*([A-Za-z])/g, "$2$4"],
  // \u{a} \v{s} \H{o} \r{a} \c{c} \k{a} \d{a} \b{a}. Braces required: the accent
  // char is a letter here, so a braceless match would shred `\vspace` to `space`.
  [/\\[uvHrckdb]\s*\{\s*([A-Za-z])\s*\}/g, "$1"],
];

/** LaTeX letter macros that stand for a character rather than take an argument. */
const LETTER_MACROS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\\ss\b/g, "ss"],
  [/\\ae\b/g, "ae"],
  [/\\AE\b/g, "Ae"],
  [/\\oe\b/g, "oe"],
  [/\\OE\b/g, "Oe"],
  [/\\aa\b/g, "aa"],
  [/\\AA\b/g, "Aa"],
  [/\\o\b/g, "o"],
  [/\\O\b/g, "O"],
  [/\\l\b/g, "l"],
  [/\\L\b/g, "L"],
  [/\\LaTeXe\b/g, "latex2e"],
  [/\\LaTeX\b/g, "latex"],
  [/\\TeX\b/g, "tex"],
  [/\\BibTeX\b/g, "bibtex"],
  [/\\ldots\b/g, " "],
  [/\\dots\b/g, " "],
  [/\\&/g, " and "],
];

/**
 * Strip `\label{...}` from the text.
 *
 * A heading can carry its label inside its own braces
 * (`\section{Results\label{sec:results}}`); leaving it in would fold the old
 * name into the new slug and make every rename compound on the last one.
 */
export function stripLabelMacro(text: string): string {
  return text.replace(/\\label\s*\{[^{}]*\}/g, " ");
}

/**
 * Reduce LaTeX markup to the plain words it renders as. Formatting commands keep
 * their argument (`\textbf{Bold}` -> `Bold`), argument-less ones are dropped,
 * and math keeps its content but loses its delimiters.
 */
export function stripLatex(text: string): string {
  let out = stripLabelMacro(text);

  // Footnotes and index entries render nothing useful in a slug.
  out = out.replace(
    /\\(?:footnote|footnotemark|index|thanks)\s*\{[^{}]*\}/g,
    " ",
  );

  for (const [pattern, replacement] of ACCENT_MACROS) {
    out = out.replace(pattern, replacement);
  }
  for (const [pattern, replacement] of LETTER_MACROS) {
    out = out.replace(pattern, replacement);
  }

  // `\ss{}` uses an empty group only to terminate the command name, so it must
  // vanish rather than become a space: `Gr\"o\ss{}e` is `groesse`, not `groess-e`.
  out = out.replace(/\{\s*\}/g, "");

  out = out.replace(/\$\$?/g, " ").replace(/\\[()[\]]/g, " ");

  // Unwrap remaining commands to their argument, innermost first. Bounded so a
  // pathological input cannot spin.
  for (let pass = 0; pass < 8; pass++) {
    const next = out.replace(
      /\\[A-Za-z@]+\s*\*?\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g,
      " $1 ",
    );
    if (next === out) {
      break;
    }
    out = next;
  }

  // Argument-less commands and grouping braces.
  out = out
    .replace(/\\[A-Za-z@]+/g, " ")
    .replace(/\\\\/g, " ")
    .replace(/[{}]/g, " ");

  // Ties and dashes separate words rather than being characters.
  out = out.replace(/~/g, " ").replace(/-{2,}/g, "-");

  return out;
}

/**
 * Convert text into a label slug, without a prefix. Returns an empty string when
 * nothing sluggable remains (`\section{$\star$}`); the caller picks the fallback.
 */
export function slugify(text: string, options: SlugOptions = {}): string {
  const maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;

  let out = stripLatex(text);

  for (const [pattern, replacement] of GERMAN_FOLDING) {
    out = out.replace(pattern, replacement);
  }

  // Decompose, then drop the combining marks left behind (é -> e, ñ -> n).
  out = out.normalize("NFD").replace(/[̀-ͯ]/gu, "");

  out = out
    .toLowerCase()
    // Everything that is not an ASCII letter or digit is a separator.
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");

  return maxLength > 0 ? truncateOnWordBoundary(out, maxLength) : out;
}

/**
 * Cut to `maxLength` at the last hyphen, so a slug never ends mid-word. Hard-cuts
 * when the first word alone exceeds the cap.
 */
function truncateOnWordBoundary(slug: string, maxLength: number): string {
  if (slug.length <= maxLength) {
    return slug;
  }
  const cut = slug.slice(0, maxLength);
  const lastHyphen = cut.lastIndexOf("-");
  return (lastHyphen > 0 ? cut.slice(0, lastHyphen) : cut).replace(/-+$/, "");
}

/**
 * Append `-2`, `-3`, … until the name is free. Covers both two targets sharing a
 * title and a generated slug colliding with a hand-written label.
 */
export function uniquify(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) {
    return name;
  }
  for (let n = 2; n < 1000; n++) {
    const candidate = `${name}-${n}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  // Unreachable in practice; avoids throwing from a pure helper.
  return `${name}-${Date.now()}`;
}
