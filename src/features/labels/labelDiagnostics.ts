import * as vscode from "vscode";
import type { LabelIndex } from "../../model/labelIndex.js";
import type { ManagedLabelStore } from "./managedLabelStore.js";
import type { LabelPlanOptions } from "./labelPlanner.js";
import {
  lintLabels,
  type LabelIssue,
  type LabelStrictness,
} from "./labelLint.js";

// Reports broken label links — the counterpart to the store never deleting
// anything. When a target is removed or commented out its references dangle, and
// the tempting fix (stripping them) is the one thing we must not do: `\ref{...}`
// sits inside prose, so removing it leaves a hole the user cannot recover, since
// they no longer know what the sentence pointed at.
//
// LaTeX's own behaviour is the model: an unresolved reference typesets as `??`
// and warns. These say the same thing earlier, plus — when a tombstone exists —
// what the reference used to point at.

export const DIAGNOSTIC_SOURCE = "LaTeX labels";

/** Codes so users can filter or suppress a category in the Problems panel. */
export const enum LabelDiagnosticCode {
  Dangling = "dangling-reference",
  Recoverable = "dangling-reference-recoverable",
  Duplicate = "duplicate-label",
}

/** How strictly names are checked, and how loudly to complain. */
export interface LabelLintSettings {
  readonly strictness: LabelStrictness;
  readonly severity: vscode.DiagnosticSeverity;
  readonly options: LabelPlanOptions;
  readonly requireLabelOn: ReadonlySet<string>;
}

/** What a refresh should report, and where. */
export interface LabelDiagnosticOptions {
  /** Report unresolvable references and duplicate labels. */
  readonly enabled: boolean;
  /**
   * Naming checks, which are separate from the link-integrity ones above on
   * purpose: "this reference is broken" is a fact, "this label is named wrongly"
   * is a house style, and a project should be able to want one without the other.
   */
  readonly lint?: LabelLintSettings;
  /**
   * Whether a file may carry diagnostics at all.
   *
   * A file excluded by the scope settings is still fully indexed — its labels
   * resolve references elsewhere and its references are still rewritten on a
   * rename — it simply is not somewhere the user wants to be told about.
   */
  readonly reportsIn?: (filePath: string) => boolean;
}

/**
 * Recompute label diagnostics for every indexed file. Rebuilt wholesale because
 * one edit changes the status of references in *other* files: defining
 * `\label{sec:x}` resolves every dangling `\ref{sec:x}` at once.
 */
export function refreshLabelDiagnostics(
  collection: vscode.DiagnosticCollection,
  index: LabelIndex,
  store: ManagedLabelStore,
  options: LabelDiagnosticOptions,
): void {
  collection.clear();
  const reportsIn = options.reportsIn ?? (() => true);

  const byFile = new Map<string, vscode.Diagnostic[]>();
  const add = (filePath: string, diagnostic: vscode.Diagnostic): void => {
    if (!reportsIn(filePath)) {
      return;
    }
    const list = byFile.get(filePath);
    if (list) {
      list.push(diagnostic);
    } else {
      byFile.set(filePath, [diagnostic]);
    }
  };

  if (options.lint && options.lint.strictness !== "off") {
    for (const filePath of index.getFilePaths()) {
      for (const issue of lintLabels({
        filePath,
        slice: index.getFile(filePath),
        strictness: options.lint.strictness,
        options: options.lint.options,
        requireLabelOn: options.lint.requireLabelOn,
        isReleased: (name) => store.get(name)?.state === "released",
      })) {
        add(filePath, toDiagnostic(issue, options.lint.severity));
      }
    }
  }

  if (!options.enabled) {
    for (const [filePath, diagnostics] of byFile) {
      collection.set(vscode.Uri.file(filePath), diagnostics);
    }
    return;
  }

  for (const { reference, recoverable } of index.getDanglingReferences(
    store.tombstones(),
  )) {
    const record = store.get(reference.name);
    const diagnostic = new vscode.Diagnostic(
      rangeOf(reference),
      recoverable && record
        ? `Reference to "${reference.name}" does not resolve. This extension generated that label for the ${
            record.command ? `\\${record.command}` : "target"
          } "${shorten(record.headingText)}"${record.relPath ? ` in ${record.relPath}` : ""}. ` +
            "It is most likely commented out or deleted — restore it and the link repairs itself."
        : `Reference to "${reference.name}" does not resolve: no \\label{${reference.name}} exists in the workspace. LaTeX will typeset this as "??".`,
      vscode.DiagnosticSeverity.Warning,
    );
    diagnostic.source = DIAGNOSTIC_SOURCE;
    diagnostic.code = recoverable
      ? LabelDiagnosticCode.Recoverable
      : LabelDiagnosticCode.Dangling;
    add(reference.filePath, diagnostic);
  }

  for (const name of index.getDuplicateNames()) {
    const definitions = index.getDefinitions(name);
    for (const definition of definitions) {
      const others = definitions
        .filter((other) => other !== definition)
        .map(
          (other) =>
            `${vscode.workspace.asRelativePath(other.filePath)}:${other.line + 1}`,
        );
      const diagnostic = new vscode.Diagnostic(
        rangeOf(definition),
        `Label "${name}" is defined ${definitions.length} times (also at ${others.join(", ")}). ` +
          "LaTeX resolves references to whichever definition it reads last. " +
          "Auto-sync is paused for this label until the duplicate is resolved.",
        vscode.DiagnosticSeverity.Warning,
      );
      diagnostic.source = DIAGNOSTIC_SOURCE;
      diagnostic.code = LabelDiagnosticCode.Duplicate;
      add(definition.filePath, diagnostic);
    }
  }

  for (const [filePath, diagnostics] of byFile) {
    collection.set(vscode.Uri.file(filePath), diagnostics);
  }
}

function rangeOf(item: {
  line: number;
  character: number;
  endCharacter: number;
}): vscode.Range {
  return new vscode.Range(
    item.line,
    item.character,
    item.line,
    item.endCharacter,
  );
}

/**
 * Turn a lint finding into a diagnostic.
 *
 * Only the code travels with it. Attaching the whole finding would not survive
 * the trip to a code-action provider — custom fields are dropped in conversion —
 * so the provider re-runs the lint for the one file it is asked about instead.
 */
function toDiagnostic(
  issue: LabelIssue,
  severity: vscode.DiagnosticSeverity,
): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(
    rangeOf(issue),
    issue.message,
    severity,
  );
  diagnostic.source = DIAGNOSTIC_SOURCE;
  diagnostic.code = issue.code;
  return diagnostic;
}

/** Trim target text for a diagnostic message. */
function shorten(text: string, max = 50): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
