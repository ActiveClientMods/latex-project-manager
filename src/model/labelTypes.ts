// Data model for the label generator and reference synchronizer.
// No `vscode` import, so the parser, the slug rules and the lifecycle state
// machine are all unit-testable without the editor.

/** Sectioning commands that can carry a generated label, outermost first. */
export const SECTIONING_COMMANDS = [
  "part",
  "chapter",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph",
] as const;

export type SectioningCommand = (typeof SECTIONING_COMMANDS)[number];

/**
 * Float environments that can carry a generated label.
 *
 * Starred variants (`figure*`) are normalised to the unstarred name, since
 * unlike a starred heading they are still numbered and still referenceable.
 *
 * Not all of these are floats in the strict LaTeX sense: `longtable` and
 * `xltabular` break across pages and so cannot be, and `wrapfigure` is set into
 * the text. What they share is what matters here — they are numbered by
 * `\caption` and referenced by `\ref`, so a wrong or missing label on one is the
 * same defect as on a `table`, and it is listed so that it is judged the same
 * way. An environment absent from this list is invisible to the whole feature:
 * no generated label, and no naming check on the label already there.
 */
export const FLOAT_ENVIRONMENTS = [
  "figure",
  "wrapfigure",
  "sidewaysfigure",
  "table",
  "longtable",
  "xltabular",
  "wraptable",
  "sidewaystable",
  "lstlisting",
  "listing",
  "algorithm",
  "algorithm2e",
] as const;

export type FloatEnvironment = (typeof FLOAT_ENVIRONMENTS)[number];

/** Default `command -> label prefix` map, overridable from settings. */
export const DEFAULT_LABEL_PREFIXES: Readonly<Record<string, string>> = {
  part: "part",
  chapter: "chap",
  section: "sec",
  subsection: "subsec",
  subsubsection: "subsubsec",
  paragraph: "par",
  subparagraph: "subpar",
  figure: "fig",
  wrapfigure: "fig",
  sidewaysfigure: "fig",
  table: "tab",
  longtable: "tab",
  xltabular: "tab",
  wraptable: "tab",
  sidewaystable: "tab",
  lstlisting: "lst",
  listing: "lst",
  algorithm: "alg",
  algorithm2e: "alg",
};

/** Every command/environment a prefix can be configured for. */
export const LABELLABLE_COMMANDS: readonly string[] = [
  ...SECTIONING_COMMANDS,
  ...FLOAT_ENVIRONMENTS,
];

/** Nesting depth of a sectioning command; `\part` is 0. */
export function sectioningLevel(command: string): number {
  const index = (SECTIONING_COMMANDS as readonly string[]).indexOf(command);
  return index === -1 ? SECTIONING_COMMANDS.length : index;
}

/** A `\label{name}` occurrence in a `.tex` file. */
export interface LabelDefinition {
  /** The label name, e.g. `sec:introduction`. */
  name: string;
  filePath: string;
  /** 0-based line of the name. */
  line: number;
  /** 0-based column where the name starts. */
  character: number;
  /** 0-based column just past the name. */
  endCharacter: number;
  /** Absolute offset of the leading backslash of `\label`. */
  commandOffset: number;
  /** Absolute offset of the first character of the name. */
  nameStart: number;
  /** Absolute offset just past the name. */
  nameEnd: number;
  /** Absolute offset just past the closing brace. */
  endOffset: number;
  /** Trimmed source line, shown as a preview. */
  lineText: string;
}

/** A `\ref`-family occurrence naming a label. */
export interface LabelReference {
  name: string;
  /** The command used, without its backslash, e.g. `ref`, `cref`, `autoref`. */
  command: string;
  filePath: string;
  line: number;
  character: number;
  endCharacter: number;
  nameStart: number;
  nameEnd: number;
  lineText: string;
}

/** What a label can be generated for: a heading, or a float environment. */
export type LabelTargetKind = "heading" | "float";

/**
 * Something that can carry a generated label.
 *
 * Headings and floats differ only in where the slug comes from, so the planner
 * and synchronizer treat them uniformly through this one shape.
 */
export interface LabelTarget {
  kind: LabelTargetKind;
  /** Sectioning command or float environment, e.g. `section`, `figure`. */
  command: string;
  /** Nesting depth for headings; `undefined` for floats. */
  level?: number;
  /** True for `\section*{...}`, which is unnumbered. Floats are never starred. */
  starred: boolean;
  /** Heading title or float caption — the fallback slug source. */
  titleText: string;
  /**
   * The optional argument of a float's `\caption[short]{long}`, if it has one.
   *
   * Preferred over `titleText`: the short form is what the author wrote for the
   * List of Figures, so it is a deliberate title, whereas the long form is prose
   * — often a sentence or two, which slugifies into something unreadable and
   * then gets cut off by `maxLength` anyway. Never set for headings.
   */
  shortCaption?: string;
  /**
   * Basename of the file the float includes, without directories or extension.
   *
   * Takes precedence over `titleText`, so a figure that pulls in
   * `figures/test-architecture.pdf` is labelled `fig:test-architecture`
   * regardless of its caption wording.
   */
  includeName?: string;
  filePath: string;
  /** 0-based line of the command / `\begin`. */
  line: number;
  character: number;
  /** Absolute offset of the leading backslash. */
  commandOffset: number;
  /** Absolute offset just past the construct (title brace, or `\end{...}`). */
  endOffset: number;
  /** Absolute offset where a generated `\label` is inserted. */
  insertOffset: number;
  lineText: string;
  /** Indentation to reuse on the inserted label's line. */
  indent: string;
  /** The `\label{...}` attached to this target, if any. */
  label?: LabelDefinition;
}

/**
 * Lifecycle state of a generated label. A target can vanish because it was
 * deleted, commented out, or lost to a branch switch — indistinguishable from
 * one parse — so nothing is ever destroyed.
 *
 * - `managed`  — the target exists, carries this label, and is kept in sync.
 * - `orphaned` — a tombstone. Re-links automatically if the source comes back;
 *   references to it are reported, never rewritten.
 * - `released` — the user overruled us (undid a rename, or hand-edited the
 *   label). Never touched again.
 */
export type ManagedLabelState = "managed" | "orphaned" | "released";

/** A label the extension created and now tracks across its lifetime. */
export interface ManagedLabel {
  /** The current label name; also the record's identity. */
  name: string;
  state: ManagedLabelState;
  /** Workspace-relative path of the file that held the target. */
  relPath: string;
  /** The command or environment the label was generated for. */
  command: string;
  /** Target text as of the last successful sync, for diagnostics and restore. */
  headingText: string;
  /** `Date.now()` of the last state transition. */
  updatedAt: number;
  /** Why the record was released or orphaned, surfaced in the UI. */
  note?: string;
}

/** A reference naming a label that no `.tex` file defines. */
export interface DanglingReference {
  reference: LabelReference;
  /** True when a tombstone exists for the name — the target is recoverable. */
  recoverable: boolean;
}
