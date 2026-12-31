// Filter, sort and grouping options for the Glossary view, mirroring
// `viewOptions.ts`. Declaring them once means the union types are derived from
// these arrays and the webview renders the same list the model acts on, so a
// menu entry can never name an id the model does not handle.

import type { ViewOption } from "./viewOptions.js";

export const GLOSSARY_FILTER_OPTIONS = [
  { id: "all", label: "All entries", group: "filter" },
  { id: "used", label: "Used only", group: "filter" },
  { id: "unused", label: "Unused only", group: "filter" },
  { id: "undefined", label: "Undefined only", group: "filter" },
  { id: "acronyms", label: "Acronyms only", group: "kind" },
  { id: "entries", label: "Glossary entries only", group: "kind" },
] as const satisfies readonly ViewOption<string>[];

export const GLOSSARY_SORT_OPTIONS = [
  { id: "count-desc", label: "Most used", group: "count" },
  { id: "count-asc", label: "Least used", group: "count" },
  { id: "key-asc", label: "Key (A–Z)", group: "key" },
  { id: "key-desc", label: "Key (Z–A)", group: "key" },
  { id: "name-asc", label: "Name (A–Z)", group: "name" },
  { id: "name-desc", label: "Name (Z–A)", group: "name" },
  { id: "kind-asc", label: "Kind, then key", group: "kind" },
] as const satisfies readonly ViewOption<string>[];

// The same two-dimensional outline the Citations view offers, with entry in
// place of source. Listing the four valid combinations rather than two
// independent pickers means a grouping can never name the same axis twice.
export const GLOSSARY_GROUP_OPTIONS = [
  { id: "entry", label: "Entry", group: "entry" },
  { id: "entry-file", label: "Entry, then file", group: "entry" },
  { id: "file", label: "File", group: "file" },
  { id: "file-entry", label: "File, then entry", group: "file" },
] as const satisfies readonly ViewOption<string>[];

export type GlossaryFilterMode = (typeof GLOSSARY_FILTER_OPTIONS)[number]["id"];
export type GlossarySortKey = (typeof GLOSSARY_SORT_OPTIONS)[number]["id"];
export type GlossaryGroupMode = (typeof GLOSSARY_GROUP_OPTIONS)[number]["id"];

export const DEFAULT_GLOSSARY_FILTER: GlossaryFilterMode = "all";
export const DEFAULT_GLOSSARY_SORT: GlossarySortKey = "count-desc";
export const DEFAULT_GLOSSARY_GROUP: GlossaryGroupMode = "entry";

const FILTER_IDS: ReadonlySet<string> = new Set(
  GLOSSARY_FILTER_OPTIONS.map((o) => o.id),
);
const SORT_IDS: ReadonlySet<string> = new Set(
  GLOSSARY_SORT_OPTIONS.map((o) => o.id),
);
const GROUP_IDS: ReadonlySet<string> = new Set(
  GLOSSARY_GROUP_OPTIONS.map((o) => o.id),
);

export function isGlossaryFilterMode(
  value: unknown,
): value is GlossaryFilterMode {
  return typeof value === "string" && FILTER_IDS.has(value);
}

export function isGlossarySortKey(value: unknown): value is GlossarySortKey {
  return typeof value === "string" && SORT_IDS.has(value);
}

export function isGlossaryGroupMode(
  value: unknown,
): value is GlossaryGroupMode {
  return typeof value === "string" && GROUP_IDS.has(value);
}
