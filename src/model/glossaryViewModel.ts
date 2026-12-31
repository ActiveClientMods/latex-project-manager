// Pure view-model layer for the Glossary webview: which entries are visible, in
// what order, and what hangs off them. No `vscode` import, so search / filter /
// sort behaviour is unit-testable without the editor runtime.

import type {
  GlossaryEntry,
  GlossaryStats,
  GlossaryUsage,
} from "./glossaryTypes.js";
import type { GlossaryIndex } from "./glossaryIndex.js";
import {
  DEFAULT_GLOSSARY_FILTER,
  DEFAULT_GLOSSARY_GROUP,
  DEFAULT_GLOSSARY_SORT,
  type GlossaryFilterMode,
  type GlossaryGroupMode,
  type GlossarySortKey,
} from "./glossaryViewOptions.js";
import { compileQuery, type CompiledQuery } from "./search.js";

/** The complete, serialisable UI state driven from the webview. */
export interface GlossaryViewState {
  query: string;
  matchCase: boolean;
  matchWholeWord: boolean;
  useRegex: boolean;
  filter: GlossaryFilterMode;
  sort: GlossarySortKey;
  groupBy: GlossaryGroupMode;
}

export const DEFAULT_GLOSSARY_STATE: GlossaryViewState = {
  query: "",
  matchCase: false,
  matchWholeWord: false,
  useRegex: false,
  filter: DEFAULT_GLOSSARY_FILTER,
  sort: DEFAULT_GLOSSARY_SORT,
  groupBy: DEFAULT_GLOSSARY_GROUP,
};

/** A declared entry, enriched for display. */
export interface GlossaryRow {
  key: string;
  kind: GlossaryEntry["kind"];
  name?: string;
  short?: string;
  long?: string;
  description?: string;
  count: number;
  used: boolean;
  usages: GlossaryUsage[];
  /** Where the entry is declared, for go-to-definition. */
  filePath: string;
  line: number;
  character: number;
  endCharacter: number;
}

/** A used-but-undeclared key. */
export interface UndefinedGlossaryRow {
  key: string;
  count: number;
  usages: GlossaryUsage[];
}

/** Everything the webview needs to render one repaint. */
export interface GlossaryViewModel {
  hasGlossary: boolean;
  stats: GlossaryStats;
  entries: GlossaryRow[];
  undefinedKeys: UndefinedGlossaryRow[];
  visibleEntries: number;
  totalEntries: number;
  regexError: boolean;
  filtering: boolean;
}

function entryMatches(entry: GlossaryEntry, query: CompiledQuery): boolean {
  return (
    query.matches(entry.key) ||
    matchesOptional(entry.name, query) ||
    matchesOptional(entry.short, query) ||
    matchesOptional(entry.long, query) ||
    matchesOptional(entry.description, query)
  );
}

function matchesOptional(
  value: string | undefined,
  query: CompiledQuery,
): boolean {
  return value !== undefined && query.matches(value);
}

/** The text a row sorts by under the `name` orders. */
function displayName(row: GlossaryRow): string {
  return (row.name ?? row.short ?? row.long ?? row.key).toLowerCase();
}

function compareEntries(
  sort: GlossarySortKey,
): (a: GlossaryRow, b: GlossaryRow) => number {
  const byKeyAsc = (a: GlossaryRow, b: GlossaryRow): number =>
    a.key.localeCompare(b.key);
  switch (sort) {
    case "count-asc":
      return (a, b) => a.count - b.count || byKeyAsc(a, b);
    case "key-asc":
      return byKeyAsc;
    case "key-desc":
      return (a, b) => b.key.localeCompare(a.key);
    case "name-asc":
      return (a, b) =>
        displayName(a).localeCompare(displayName(b)) || byKeyAsc(a, b);
    case "name-desc":
      return (a, b) =>
        displayName(b).localeCompare(displayName(a)) || byKeyAsc(a, b);
    case "kind-asc":
      return (a, b) => a.kind.localeCompare(b.kind) || byKeyAsc(a, b);
    case "count-desc":
    default:
      return (a, b) => b.count - a.count || byKeyAsc(a, b);
  }
}

function passesFilter(row: GlossaryRow, filter: GlossaryFilterMode): boolean {
  switch (filter) {
    case "used":
      return row.used;
    case "unused":
      return !row.used;
    case "acronyms":
      return row.kind === "acronym" || row.kind === "abbreviation";
    case "entries":
      return row.kind === "entry" || row.kind === "symbol";
    case "undefined":
      return false; // handled by the undefined section alone
    case "all":
    default:
      return true;
  }
}

/** Compute the full view model for one repaint. */
export function buildGlossaryViewModel(
  index: GlossaryIndex,
  state: GlossaryViewState,
): GlossaryViewModel {
  const query = compileQuery(state);
  const stats = index.getStats();
  const showUndefined = state.filter === "all" || state.filter === "undefined";
  const showEntries = state.filter !== "undefined";

  const entries: GlossaryRow[] = [];
  if (showEntries) {
    for (const { entry, count } of index.getEntriesWithCounts()) {
      const used = count > 0;
      const row: GlossaryRow = {
        key: entry.key,
        kind: entry.kind,
        name: entry.name,
        short: entry.short,
        long: entry.long,
        description: entry.description,
        count,
        used,
        usages: used ? index.getUsages(entry.key) : [],
        filePath: entry.filePath,
        line: entry.line,
        character: entry.character,
        endCharacter: entry.endCharacter,
      };
      if (!passesFilter(row, state.filter) || !entryMatches(entry, query)) {
        continue;
      }
      entries.push(row);
    }
    entries.sort(compareEntries(state.sort));
  }

  const undefinedKeys: UndefinedGlossaryRow[] = [];
  if (showUndefined) {
    for (const key of index.getUndefinedKeys()) {
      if (!query.matches(key)) {
        continue;
      }
      undefinedKeys.push({
        key,
        count: index.getCount(key),
        usages: index.getUsages(key),
      });
    }
  }

  return {
    hasGlossary: index.hasGlossary(),
    stats,
    entries,
    undefinedKeys,
    visibleEntries: entries.length,
    totalEntries: stats.totalEntries,
    regexError: query.error,
    filtering: state.query.length > 0 || state.filter !== "all",
  };
}
