// The contract between the extension host and the three webview clients.
//
// The webviews are plain `.js` files in `media/`: loaded through a `<script
// src>` with a CSP nonce, with no module resolver and no build step, so they
// cannot `import` anything at runtime. What they *can* do is reference these
// types from JSDoc, which TypeScript resolves at check time and erases
// completely — `media/tsconfig.json` type-checks them against this file.
//
// That is what this module is for. Both ends of `postMessage` name the same
// types, so renaming a field in `GlossaryRow` now fails the build on whichever
// side was not updated, instead of silently rendering `undefined` in a sidebar
// nobody re-tested.
//
// Two rules keep that possible:
//   1. No `vscode` import, here or in anything this file pulls in. A webview is
//      type-checked with the DOM lib and no Node types; the editor API does not
//      exist there.
//   2. Only data. Everything crossing `postMessage` is structured-cloned, so a
//      class instance, a function or a `Uri` would not survive the trip.

import type { Citation, CitationStats } from "./types.js";
import type {
  GlossaryEntryKind,
  GlossaryStats,
  GlossaryUsage,
} from "./glossaryTypes.js";
import type { ViewState } from "./viewModel.js";
import type { GlossaryViewState } from "./glossaryViewModel.js";
import type { LabelProblemRow, PendingChangeRow } from "./labelViewModel.js";
import type { ViewOption } from "./viewOptions.js";

// ---- Shared shapes --------------------------------------------------------

/**
 * The filter / sort / group menus, forwarded rather than duplicated.
 *
 * The webview renders whatever ids and labels it is given, so a menu can never
 * offer an option the model does not act on.
 */
export interface WireMenuOptions {
  readonly groups: readonly ViewOption<string>[];
  readonly filters: readonly ViewOption<string>[];
  readonly sorts: readonly ViewOption<string>[];
}

/**
 * The UI state as a *webview* holds it.
 *
 * Menu ids are plain strings here, deliberately, where `ViewState` narrows them
 * to a union of literals. A webview renders whatever option list the extension
 * sent it and echoes the chosen id straight back; deciding whether that id is
 * one the model acts on is the provider's job, and it already does it in
 * `sanitizeState`. Giving the client the narrow type would be claiming a
 * guarantee it is in no position to make.
 *
 * `ViewState` and `GlossaryViewState` are both assignable to this, so the
 * extension can keep its strict types while the client keeps honest ones.
 */
export interface WireUiState {
  query: string;
  matchCase: boolean;
  matchWholeWord: boolean;
  useRegex: boolean;
  filter: string;
  sort: string;
  groupBy: string;
}

/** The state keys a menu can change. */
export type WireUiStateMenuKey = "filter" | "sort" | "groupBy";

/** A place in a `.tex` file the webview asks the extension to reveal. */
export interface WireLocation {
  readonly filePath: string;
  readonly line: number;
  readonly character: number;
  readonly endCharacter: number;
}

/** Display fields added to every occurrence before it crosses the wire. */
interface WireDisplayFields {
  /** Workspace-relative path — the webview has no way to compute one. */
  readonly relPath: string;
  /** 1-based line, so the webview never has to remember to add one. */
  readonly displayLine: number;
}

// ---- Citations view -------------------------------------------------------

/** One `\cite` occurrence, ready to draw. */
export interface WireCitation extends Citation, WireDisplayFields {}

export interface WireCitationEntry {
  readonly key: string;
  readonly title?: string;
  readonly author?: string;
  readonly year?: number;
  readonly count: number;
  readonly used: boolean;
  readonly occurrences: readonly WireCitation[];
}

export interface WireUndefinedCitation {
  readonly key: string;
  readonly count: number;
  readonly occurrences: readonly WireCitation[];
}

export interface WireCitationModel {
  readonly hasBibliography: boolean;
  readonly filtering: boolean;
  readonly regexError: boolean;
  readonly visibleSources: number;
  readonly totalSources: number;
  readonly stats: CitationStats;
  readonly entries: readonly WireCitationEntry[];
  readonly undefinedKeys: readonly WireUndefinedCitation[];
}

/** Extension → Citations webview. */
export interface CitationUpdateMessage {
  readonly type: "update";
  readonly showOverview: boolean;
  readonly state: ViewState;
  readonly options: WireMenuOptions;
  readonly model: WireCitationModel;
}

/** Citations webview → extension. */
export type CitationInboundMessage =
  | { type: "ready" }
  | { type: "state"; state: ViewState }
  | { type: "goToUsage"; citation: Citation }
  | { type: "goToBibDefinition"; key: string }
  | { type: "copyKey"; key: string };

// ---- Glossary view --------------------------------------------------------

/** One `\gls`-family occurrence, ready to draw. */
export interface WireGlossaryUsage extends GlossaryUsage, WireDisplayFields {}

export interface WireGlossaryEntry {
  readonly key: string;
  readonly kind: GlossaryEntryKind;
  readonly name?: string;
  readonly short?: string;
  readonly long?: string;
  readonly description?: string;
  readonly count: number;
  readonly used: boolean;
  readonly usages: readonly WireGlossaryUsage[];
}

export interface WireUndefinedGlossary {
  readonly key: string;
  readonly count: number;
  readonly usages: readonly WireGlossaryUsage[];
}

export interface WireGlossaryModel {
  readonly hasGlossary: boolean;
  readonly filtering: boolean;
  readonly regexError: boolean;
  readonly visibleEntries: number;
  readonly totalEntries: number;
  readonly stats: GlossaryStats;
  readonly entries: readonly WireGlossaryEntry[];
  readonly undefinedKeys: readonly WireUndefinedGlossary[];
}

/** Extension → Glossary webview. */
export interface GlossaryUpdateMessage {
  readonly type: "update";
  readonly showOverview: boolean;
  readonly state: GlossaryViewState;
  readonly options: WireMenuOptions;
  readonly model: WireGlossaryModel;
}

/** Glossary webview → extension. */
export type GlossaryInboundMessage =
  | { type: "ready" }
  | { type: "state"; state: GlossaryViewState }
  | { type: "goToLocation"; location: WireLocation }
  | { type: "goToDefinition"; key: string }
  | { type: "copyKey"; key: string };

// ---- Labels view ----------------------------------------------------------

/** A label problem, with the paths already made relative. */
export interface WireLabelProblem extends LabelProblemRow, WireDisplayFields {}

export interface WireLabelModel {
  readonly mode: string;
  /** Absent when no `.tex` file is active; the view says so rather than blanking. */
  readonly activeFile?: string;
  readonly pending: readonly PendingChangeRow[];
  readonly problems: readonly WireLabelProblem[];
  readonly managed: number;
  readonly orphaned: number;
  readonly released: number;
}

/** Extension → Labels webview. */
export interface LabelUpdateMessage {
  readonly type: "update";
  readonly model: WireLabelModel;
}

/** Labels webview → extension. */
export type LabelInboundMessage =
  | { type: "ready" }
  | { type: "apply" }
  | { type: "goToLocation"; location: WireLocation };
