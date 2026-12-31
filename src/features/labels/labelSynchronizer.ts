import * as vscode from "vscode";
import type { LabelIndex } from "../../model/labelIndex.js";
import { parseLabels } from "../../parsers/labelParser.js";
import type { ManagedLabelStore } from "./managedLabelStore.js";
import {
  isEmptyPlan,
  planLabels,
  slugSource,
  type LabelPlan,
  type LabelPlanOptions,
  type LabelRename,
} from "./labelPlanner.js";

// Applies label plans to real documents. The decisions live in labelPlanner.ts;
// this owns the editor-facing parts: when a pass runs, how edits are applied,
// and how we notice the user disagreed with us.
//
// Two things worth knowing:
//
//   - A rename is staged into ONE WorkspaceEdit covering the `\label` and every
//     `\ref` across every file, so a single Ctrl+Z reverses all of it. Piecemeal
//     edits would need one undo per file and could strand the project half-renamed.
//   - Offsets are recomputed from each file's *current* text immediately before
//     the edit is built. The index may be a keystroke stale, and a stale offset
//     here would corrupt prose.

/** When automatic label passes run. */
export type LabelSyncMode = "onType" | "onSave" | "manual" | "off";

/** Behaviour switches for the synchronizer. */
export interface LabelSyncOptions extends LabelPlanOptions {
  readonly mode: LabelSyncMode;
  /** Rewrite `\ref`-family commands when a generated label is renamed. */
  readonly syncReferences: boolean;
  /**
   * Whether labels may be generated for a file at all.
   *
   * A pass re-parses the document from its live text, so this is applied here
   * as well as in the manager's indexing — otherwise a scoped-out file would
   * quietly regain its targets the moment someone typed in it.
   */
  readonly inScope?: (filePath: string) => boolean;
}

/**
 * How long a just-applied rename counts as "recent" for undo detection. Long
 * enough to cover a slow debounce plus a re-parse, short enough that a genuine
 * retitle minutes later is never mistaken for an undo.
 */
const UNDO_WINDOW_MS = 20_000;

/** Outcome of one pass, used for status reporting and tests. */
export interface SyncResult {
  readonly inserted: readonly string[];
  readonly renamed: readonly {
    from: string;
    to: string;
    references: number;
    files: number;
  }[];
  readonly released: readonly string[];
}

const EMPTY_RESULT: SyncResult = { inserted: [], renamed: [], released: [] };

export class LabelSynchronizer {
  private readonly recentRenames = new Map<string, number>();
  /** Lines changed since the last pass, per document. */
  private readonly pendingLines = new Map<string, Set<number>>();

  constructor(
    private readonly index: LabelIndex,
    readonly store: ManagedLabelStore,
    private readonly options: () => LabelSyncOptions,
    private readonly persist: () => void,
  ) {}

  // ---- Change tracking --------------------------------------------------

  /**
   * Record which lines an edit touched. Both the pre-edit range and the extent
   * of the inserted text are marked, since typing can move a target's line and
   * pasting adds lines that did not exist before.
   */
  noteChanges(
    document: vscode.TextDocument,
    changes: readonly vscode.TextDocumentContentChangeEvent[],
  ): void {
    const key = document.uri.fsPath;
    let lines = this.pendingLines.get(key);
    if (!lines) {
      lines = new Set();
      this.pendingLines.set(key, lines);
    }
    for (const change of changes) {
      const from = Math.max(0, change.range.start.line - 1);
      const to = change.range.end.line + countNewlines(change.text) + 1;
      for (let line = from; line <= to; line++) {
        lines.add(line);
      }
    }
  }

  /** Forget a document's pending lines (closed, deleted, or synced). */
  forget(filePath: string): void {
    this.pendingLines.delete(filePath);
  }

  // ---- Planning ---------------------------------------------------------

  /**
   * Compute what a pass would do, without changing anything.
   *
   * Drives the manual-mode status bar and the confirmation prompt.
   * `wholeFile` ignores the touched-lines restriction, as an explicit,
   * user-invoked pass does.
   */
  plan(document: vscode.TextDocument, wholeFile: boolean): LabelPlan {
    const options = this.options();
    const touched = wholeFile
      ? undefined
      : (this.pendingLines.get(document.uri.fsPath) ?? new Set<number>());
    return this.computePlan(
      document,
      touched,
      wholeFile ? { ...options, autoInsert: true } : options,
    );
  }

  private computePlan(
    document: vscode.TextDocument,
    touchedLines: ReadonlySet<number> | undefined,
    options: LabelSyncOptions,
  ): LabelPlan {
    const filePath = document.uri.fsPath;

    // Re-parse from the document's live text so the plan and the edit agree.
    // Labels and references are kept even when the file is out of scope, so its
    // cross-references stay resolvable; only its targets are dropped, which is
    // what makes the plan empty.
    const parsed = parseLabels(document.getText(), filePath);
    const inScope = options.inScope?.(filePath) ?? true;
    this.index.updateFile(
      filePath,
      inScope ? parsed : { ...parsed, targets: [] },
    );
    this.store.reconcile(this.index.getDefinedNames(), false);

    return planLabels({
      filePath,
      relPath: vscode.workspace.asRelativePath(filePath),
      slice: this.index.getFile(filePath),
      definedNames: this.index.getDefinedNames(),
      definitionCount: (name) => this.index.getDefinitions(name).length,
      referencesTo: (name) =>
        options.syncReferences ? this.index.getReferences(name) : [],
      store: this.store,
      touchedLines,
      options,
    });
  }

  // ---- Passes -----------------------------------------------------------

  /** Run an automatic pass, restricted to the lines touched since the last one. */
  async sync(document: vscode.TextDocument): Promise<SyncResult> {
    const options = this.options();
    if (options.mode !== "onType" && options.mode !== "onSave") {
      return EMPTY_RESULT;
    }
    const touched =
      this.pendingLines.get(document.uri.fsPath) ?? new Set<number>();
    this.pendingLines.delete(document.uri.fsPath);
    return this.run(document, this.computePlan(document, touched, options));
  }

  /**
   * Apply every pending change in a document. The user asked explicitly, so the
   * touched-lines restriction and the `mode` setting are both bypassed.
   */
  async applyAll(document: vscode.TextDocument): Promise<SyncResult> {
    this.pendingLines.delete(document.uri.fsPath);
    return this.run(document, this.plan(document, true));
  }

  /**
   * Rename one label on the user's explicit instruction, from a quick fix.
   *
   * Unlike an automatic rename this applies to *any* label, hand-written
   * included — the point of a quick fix is that the user has read the finding
   * and agreed. The label is adopted afterwards, so a later retitle keeps it in
   * sync rather than immediately reporting the same mismatch again.
   *
   * @returns How much was rewritten, or `undefined` when the name is defined in
   *          more than one place and a rename would silently repoint only some
   *          references.
   */
  async renameLabel(
    document: vscode.TextDocument,
    from: string,
    to: string,
  ): Promise<{ references: number; files: number } | undefined> {
    const definitions = this.index.getDefinitions(from);
    if (from === to || definitions.length !== 1 || this.index.isDefined(to)) {
      return undefined;
    }

    const edit = new vscode.WorkspaceEdit();
    const stats = await this.stageRename(edit, document, {
      from,
      to,
      command: "",
      line: definitions[0].line,
      definition: definitions[0],
      references: this.options().syncReferences
        ? this.index.getReferences(from)
        : [],
      headingText: "",
    });
    if (!(await vscode.workspace.applyEdit(edit))) {
      return undefined;
    }

    this.store.adopt(to, {
      relPath: vscode.workspace.asRelativePath(document.uri.fsPath),
      command: "",
      headingText: "",
    });
    this.recentRenames.set(`${from} ${to}`, Date.now());
    if (this.store.takeDirty()) {
      this.persist();
    }
    return stats;
  }

  private async run(
    document: vscode.TextDocument,
    plan: LabelPlan,
  ): Promise<SyncResult> {
    for (const { name, headingText } of plan.inSync) {
      this.store.touch(name, {
        relPath: vscode.workspace.asRelativePath(document.uri.fsPath),
        headingText,
      });
    }
    const { renames, released } = this.filterUndoneRenames(plan.renames);
    const result = await this.apply(document, { ...plan, renames }, released);
    if (this.store.takeDirty()) {
      this.persist();
    }
    return result;
  }

  /**
   * Drop renames the user already undid, and release those labels — otherwise
   * the undo is itself a change that re-triggers the same rename, forever.
   *
   * Detected by the plan repeating: a rename that sticks leaves the new name in
   * place and plans nothing next pass, so the identical `from -> to` pair coming
   * back means it was reverted. Retitling back to the old wording gives the
   * *reversed* pair, so it is correctly not caught. Releasing is permanent; a
   * one-shot skip would just restart the loop.
   */
  private filterUndoneRenames(renames: readonly LabelRename[]): {
    renames: LabelRename[];
    released: string[];
  } {
    const now = Date.now();
    const kept: LabelRename[] = [];
    const released: string[] = [];

    for (const rename of renames) {
      const key = `${rename.from} ${rename.to}`;
      const appliedAt = this.recentRenames.get(key);
      if (appliedAt !== undefined && now - appliedAt < UNDO_WINDOW_MS) {
        this.recentRenames.delete(key);
        this.store.release(
          rename.from,
          `Auto-sync stopped for this label because a generated rename to "${rename.to}" was undone.`,
        );
        released.push(rename.from);
        continue;
      }
      kept.push(rename);
    }

    return { renames: kept, released };
  }

  // ---- Edit application -------------------------------------------------

  private async apply(
    document: vscode.TextDocument,
    plan: LabelPlan,
    released: string[],
  ): Promise<SyncResult> {
    if (isEmptyPlan(plan)) {
      return { ...EMPTY_RESULT, released };
    }

    const edit = new vscode.WorkspaceEdit();
    const relPath = vscode.workspace.asRelativePath(document.uri.fsPath);
    // Written text must match the file's own line endings, or a CRLF document
    // acquires a lone LF on every generated label.
    const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";

    for (const insertion of plan.insertions) {
      // `offset === endOffset` for an insert, so one call covers both kinds.
      edit.replace(
        document.uri,
        toRange(document, insertion.offset, insertion.endOffset),
        insertion.text.replace(/\n/g, eol),
      );
    }

    const renameStats: {
      from: string;
      to: string;
      references: number;
      files: number;
    }[] = [];
    for (const rename of plan.renames) {
      renameStats.push({
        from: rename.from,
        to: rename.to,
        ...(await this.stageRename(edit, document, rename)),
      });
    }

    if (!(await vscode.workspace.applyEdit(edit))) {
      // The document changed underneath us; the next pass re-plans from fresh
      // text, so dropping this one is the right recovery.
      return { ...EMPTY_RESULT, released };
    }

    for (const insertion of plan.insertions) {
      this.store.adopt(insertion.name, {
        relPath,
        command: insertion.target.command,
        headingText: slugSource(insertion.target),
      });
    }
    for (const rename of plan.renames) {
      this.store.rename(rename.from, rename.to, rename.headingText);
      this.recentRenames.set(`${rename.from} ${rename.to}`, Date.now());
    }
    this.pruneRecentRenames();

    return {
      inserted: plan.insertions.map((i) => i.name),
      renamed: renameStats,
      released,
    };
  }

  /**
   * Stage every edit a rename needs, re-parsing each affected file first.
   *
   * A file that cannot be opened is skipped rather than aborting: a partially
   * updated rename still leaves working documents, whereas refusing outright
   * would leave the label permanently out of sync with a retitled target.
   */
  private async stageRename(
    edit: vscode.WorkspaceEdit,
    current: vscode.TextDocument,
    rename: LabelRename,
  ): Promise<{ references: number; files: number }> {
    const paths = new Set<string>([rename.definition.filePath]);
    for (const reference of rename.references) {
      paths.add(reference.filePath);
    }

    let references = 0;
    let files = 0;
    // Empty when reference syncing is off, in which case only the `\label` moves
    // and the stale references are reported as dangling instead.
    const rewriteReferences = rename.references.length > 0;

    for (const filePath of paths) {
      const document = await this.openDocument(filePath, current);
      if (!document) {
        continue;
      }
      const parsed = parseLabels(document.getText(), filePath);
      let touchedThisFile = false;

      for (const definition of parsed.labels) {
        if (definition.name === rename.from) {
          edit.replace(
            document.uri,
            toRange(document, definition.nameStart, definition.nameEnd),
            rename.to,
          );
          touchedThisFile = true;
        }
      }

      if (rewriteReferences) {
        for (const reference of parsed.references) {
          if (reference.name === rename.from) {
            edit.replace(
              document.uri,
              toRange(document, reference.nameStart, reference.nameEnd),
              rename.to,
            );
            references++;
            touchedThisFile = true;
          }
        }
      }

      if (touchedThisFile) {
        files++;
      }
    }

    return { references, files };
  }

  private async openDocument(
    filePath: string,
    current: vscode.TextDocument,
  ): Promise<vscode.TextDocument | undefined> {
    if (current.uri.fsPath === filePath) {
      return current;
    }
    try {
      return await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    } catch {
      // Deleted or unreadable between indexing and now.
      return undefined;
    }
  }

  private pruneRecentRenames(): void {
    const cutoff = Date.now() - UNDO_WINDOW_MS;
    for (const [key, at] of this.recentRenames) {
      if (at < cutoff) {
        this.recentRenames.delete(key);
      }
    }
  }
}

/** A one-line summary of a pass, or `undefined` when nothing happened. */
export function describeResult(result: SyncResult): string | undefined {
  const parts: string[] = [];
  if (result.inserted.length === 1) {
    parts.push(`Wrote \\label{${result.inserted[0]}}`);
  } else if (result.inserted.length > 1) {
    parts.push(`Wrote ${result.inserted.length} labels`);
  }
  for (const rename of result.renamed) {
    const refs =
      rename.references === 0
        ? "no references"
        : `${rename.references} reference${rename.references === 1 ? "" : "s"} in ${rename.files} file${rename.files === 1 ? "" : "s"}`;
    parts.push(
      `Renamed \\label{${rename.from}} to {${rename.to}} · ${refs} updated`,
    );
  }
  for (const name of result.released) {
    parts.push(`Auto-sync disabled for \\label{${name}} (rename undone)`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * The confirmation text shown before a manual apply.
 *
 * The itemised list is capped: a modal listing eighty labels is unreadable and
 * unscrollable, and the Labels view already shows every entry with its line
 * number. The summary always names the file being changed, since that is the one
 * thing the dialog cannot leave the user guessing about.
 */
export function describePlan(
  plan: LabelPlan,
  relPath: string,
  maxItems = 8,
): { summary: string; detail: string } {
  const lines: string[] = [];
  for (const insertion of plan.insertions) {
    const verb = insertion.kind === "fill" ? "name empty label" : "add";
    lines.push(
      `${verb}  \\label{${insertion.name}}  · \\${insertion.target.command} on line ${insertion.target.line + 1}`,
    );
  }
  for (const rename of plan.renames) {
    const refs = rename.references.length;
    lines.push(
      `rename  ${rename.from} → ${rename.to}` +
        (refs > 0
          ? `  · ${refs} reference${refs === 1 ? "" : "s"} updated`
          : "  · no references"),
    );
  }

  const shown = lines.slice(0, maxItems);
  if (lines.length > maxItems) {
    shown.push(
      `…and ${lines.length - maxItems} more (see the Labels view for the full list)`,
    );
  }

  const added = plan.insertions.length;
  const renamed = plan.renames.length;
  const parts: string[] = [];
  if (added > 0) {
    parts.push(`write ${added} label${added === 1 ? "" : "s"}`);
  }
  if (renamed > 0) {
    parts.push(`rename ${renamed} label${renamed === 1 ? "" : "s"}`);
  }

  return {
    summary: `Apply ${parts.join(" and ")} in ${relPath}?`,
    detail: shown.join("\n"),
  };
}

function toRange(
  document: vscode.TextDocument,
  start: number,
  end: number,
): vscode.Range {
  return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      count++;
    }
  }
  return count;
}
