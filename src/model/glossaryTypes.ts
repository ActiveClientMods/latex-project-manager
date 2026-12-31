// Data model for glossary and acronym tracking.
// No `vscode` import, so the parsers stay unit-testable without the editor.

/** How an entry was declared, which is also how it is grouped and filtered. */
export type GlossaryEntryKind = "acronym" | "abbreviation" | "entry" | "symbol";

/** A glossary or acronym entry declared in a `.tex` file. */
export interface GlossaryEntry {
  /** The entry key used by `\gls{...}`, e.g. `api`. */
  key: string;
  kind: GlossaryEntryKind;
  /** The declaring command without its backslash, e.g. `newacronym`. */
  command: string;
  /** Display name: `name` for an entry, the short form for an acronym. */
  name?: string;
  /** Long form of an acronym / abbreviation. */
  long?: string;
  /** Short form of an acronym / abbreviation. */
  short?: string;
  description?: string;
  /** The `type=` glossary this entry belongs to, e.g. `main`, `acronym`. */
  type?: string;
  /** Absolute path of the declaring file. */
  filePath: string;
  /** 0-based line of the key. */
  line: number;
  /** 0-based column where the key starts. */
  character: number;
  /** 0-based column just past the key. */
  endCharacter: number;
}

/** A single use of a glossary key in a `.tex` file. */
export interface GlossaryUsage {
  /** The referenced entry key. */
  key: string;
  /** The command used, without its backslash, e.g. `gls`, `Glspl`, `acrshort`. */
  command: string;
  filePath: string;
  line: number;
  character: number;
  endCharacter: number;
  lineText: string;
}

/** An entry paired with its live usage count. */
export interface GlossaryEntryWithCount {
  entry: GlossaryEntry;
  count: number;
}

/** Aggregate figures for the Overview node and the view header. */
export interface GlossaryStats {
  /** Entries declared across all files. */
  totalEntries: number;
  /** Entries used at least once. */
  usedEntries: number;
  /** Entries never used. */
  unusedEntries: number;
  /** Total usage occurrences. */
  totalUsages: number;
  /** Keys used somewhere but declared nowhere. */
  undefinedKeys: number;
}
