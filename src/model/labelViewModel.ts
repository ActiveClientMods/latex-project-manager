// Pure view-model for the Labels sidebar.
//
// Two halves, with deliberately different scopes:
//   - Pending changes are for the ACTIVE file, because that is what an apply
//     acts on and the user needs to know which file is about to change.
//   - Problems are workspace-wide, because a `\ref` in one file breaking is
//     usually caused by an edit in another, and that is exactly what a sidebar
//     is for.
//
// No `vscode` import, so it is unit-testable without the editor.

import type { LabelIndex } from "./labelIndex.js";
import type { ManagedLabelStore } from "../features/labels/managedLabelStore.js";
import type { LabelPlan } from "../features/labels/labelPlanner.js";

/** One edit an apply would make. */
export interface PendingChangeRow {
  kind: "insert" | "fill" | "rename";
  /** The name after the change. */
  name: string;
  /** The name before it, for a rename. */
  from?: string;
  /** Sectioning command or float environment, e.g. `section`, `figure`. */
  command: string;
  /** 0-based line of the target. */
  line: number;
  /** References that would be rewritten alongside a rename. */
  references: number;
}

/** Something wrong that the user should see across files. */
export interface LabelProblemRow {
  kind: "dangling" | "duplicate";
  /** The label name involved. */
  name: string;
  filePath: string;
  line: number;
  character: number;
  endCharacter: number;
  /** Trimmed source line, shown as a preview. */
  lineText: string;
  /** A dangling reference whose label has a tombstone can be restored. */
  recoverable: boolean;
  /** For a duplicate, the other places it is defined. */
  others: string[];
}

/** Everything the Labels webview needs for one repaint. */
export interface LabelViewModel {
  /** Current `labels.mode`, so the view can explain why nothing is pending. */
  mode: string;
  /** Workspace-relative path of the file the pending changes belong to. */
  activeFile?: string;
  pending: PendingChangeRow[];
  problems: LabelProblemRow[];
  /** Counts by lifecycle state, shown as a one-line summary. */
  managed: number;
  orphaned: number;
  released: number;
}

/** Flatten a plan into display rows. */
export function toPendingRows(plan: LabelPlan): PendingChangeRow[] {
  const rows: PendingChangeRow[] = [];
  for (const insertion of plan.insertions) {
    rows.push({
      kind: insertion.kind,
      name: insertion.name,
      command: insertion.target.command,
      line: insertion.target.line,
      references: 0,
    });
  }
  for (const rename of plan.renames) {
    rows.push({
      kind: "rename",
      name: rename.to,
      from: rename.from,
      command: rename.command,
      line: rename.line,
      references: rename.references.length,
    });
  }
  return rows.sort((a, b) => a.line - b.line);
}

/**
 * Collect every cross-file label problem: references that resolve to no label,
 * and names defined more than once.
 */
export function collectProblems(
  index: LabelIndex,
  store: ManagedLabelStore,
): LabelProblemRow[] {
  const problems: LabelProblemRow[] = [];

  for (const { reference, recoverable } of index.getDanglingReferences(
    store.tombstones(),
  )) {
    problems.push({
      kind: "dangling",
      name: reference.name,
      filePath: reference.filePath,
      line: reference.line,
      character: reference.character,
      endCharacter: reference.endCharacter,
      lineText: reference.lineText,
      recoverable,
      others: [],
    });
  }

  for (const name of index.getDuplicateNames()) {
    const definitions = index.getDefinitions(name);
    for (const definition of definitions) {
      problems.push({
        kind: "duplicate",
        name,
        filePath: definition.filePath,
        line: definition.line,
        character: definition.character,
        endCharacter: definition.endCharacter,
        lineText: definition.lineText,
        recoverable: false,
        others: definitions
          .filter((other) => other !== definition)
          .map((other) => `${other.filePath}:${other.line + 1}`),
      });
    }
  }

  return problems.sort(
    (a, b) =>
      a.filePath.localeCompare(b.filePath) ||
      a.line - b.line ||
      a.character - b.character,
  );
}
