import * as vscode from "vscode";
import { LatexProjectManager } from "./latexProjectManager.js";
import type { CitationIndex } from "./model/citationIndex.js";
import type { GlossaryIndex } from "./model/glossaryIndex.js";
import type { LabelIndex } from "./model/labelIndex.js";
import type { LabelSynchronizer } from "./features/labels/labelSynchronizer.js";
import type { ManagedLabelStore } from "./features/labels/managedLabelStore.js";

/**
 * Public API returned from `activate()`. Other extensions — and the integration
 * tests — can read the live indexes and drive a label sync through this handle.
 */
export interface LatexProjectApi {
  readonly citations: CitationIndex;
  readonly glossary: GlossaryIndex;
  readonly labels: LabelIndex;
  readonly labelStore: ManagedLabelStore;
  readonly synchronizer: LabelSynchronizer;
}

// Thin activation entry point. All real work lives in LatexProjectManager, which
// registers everything it owns on the extension context for automatic disposal.
export function activate(context: vscode.ExtensionContext): LatexProjectApi {
  const manager = new LatexProjectManager(context);
  return {
    citations: manager.citations,
    glossary: manager.glossary,
    labels: manager.labels,
    labelStore: manager.labelStore,
    synchronizer: manager.synchronizer,
  };
}

export function deactivate(): void {
  // Nothing to do: every disposable is registered on the extension context.
}
