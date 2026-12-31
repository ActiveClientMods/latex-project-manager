import * as vscode from "vscode";
import type { LabelIndex } from "../model/labelIndex.js";
import type { ManagedLabelStore } from "../features/labels/managedLabelStore.js";
import type { LabelSynchronizer } from "../features/labels/labelSynchronizer.js";
import { isEmptyPlan } from "../features/labels/labelPlanner.js";
import {
  collectProblems,
  toPendingRows,
  type LabelViewModel,
} from "../model/labelViewModel.js";
import type {
  LabelInboundMessage,
  LabelUpdateMessage,
  WireLabelProblem,
} from "../model/webviewProtocol.js";
import { APPLY_LABELS_COMMAND, openLocation } from "../commands.js";
import { labelViewHtml } from "./webviewContent.js";

// Webview host for the Labels view: what an apply would change in the active
// file, and every label problem across the workspace.

// The wire shapes live in `model/webviewProtocol.ts`, which `media/*.js` also
// names from JSDoc — so a field renamed here fails the build on whichever side
// was not updated, instead of quietly rendering `undefined` in the sidebar.

export class LabelViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;

  constructor(
    private readonly index: LabelIndex,
    private readonly store: ManagedLabelStore,
    private readonly synchronizer: LabelSynchronizer,
    private readonly context: vscode.ExtensionContext,
    private readonly mode: () => string,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    const webview = webviewView.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };
    webview.html = labelViewHtml(webview, this.context.extensionUri);

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });

    webview.onDidReceiveMessage((message: LabelInboundMessage) => {
      switch (message.type) {
        case "ready":
          this.refresh();
          break;
        case "apply":
          void vscode.commands.executeCommand(APPLY_LABELS_COMMAND);
          break;
        case "goToLocation": {
          const { filePath, line, character, endCharacter } = message.location;
          void openLocation(filePath, line, character, endCharacter);
          break;
        }
      }
    });
  }

  refresh(): void {
    this.post();
    this.updateChrome();
  }

  /**
   * Build the model.
   *
   * Pending changes are planned against the active editor only. Planning is
   * read-only — it re-parses the buffer and returns a plan without touching the
   * document — so it is safe to run on every repaint.
   */
  private build(): LabelViewModel {
    const editor = vscode.window.activeTextEditor;
    const isTex =
      editor?.document.uri.scheme === "file" &&
      editor.document.fileName.endsWith(".tex");

    const plan =
      isTex && editor
        ? this.synchronizer.plan(editor.document, true)
        : undefined;

    return {
      mode: this.mode(),
      activeFile:
        isTex && editor
          ? vscode.workspace.asRelativePath(editor.document.uri.fsPath)
          : undefined,
      pending: plan && !isEmptyPlan(plan) ? toPendingRows(plan) : [],
      problems: collectProblems(this.index, this.store),
      managed: this.store.byState("managed").length,
      orphaned: this.store.byState("orphaned").length,
      released: this.store.byState("released").length,
    };
  }

  private post(): void {
    if (!this.view) {
      return;
    }
    const model = this.build();
    void this.view.webview.postMessage({
      type: "update",
      model: {
        ...model,
        problems: model.problems.map((problem): WireLabelProblem => ({
          ...problem,
          relPath: vscode.workspace.asRelativePath(problem.filePath),
          displayLine: problem.line + 1,
          others: problem.others.map((other) => {
            const cut = other.lastIndexOf(":");
            return `${vscode.workspace.asRelativePath(other.slice(0, cut))}:${other.slice(cut + 1)}`;
          }),
        })),
      },
    } satisfies LabelUpdateMessage);
  }

  /** Header summary and a badge for anything needing attention. */
  private updateChrome(): void {
    if (!this.view) {
      return;
    }
    const model = this.build();
    const pending = model.pending.length;
    const problems = model.problems.length;

    this.view.description =
      pending > 0
        ? `${pending} pending`
        : problems > 0
          ? `${problems} problem${problems === 1 ? "" : "s"}`
          : undefined;

    const total = pending + problems;
    this.view.badge =
      total > 0
        ? { value: total, tooltip: describeBadge(pending, problems) }
        : undefined;
  }
}

function describeBadge(pending: number, problems: number): string {
  const parts: string[] = [];
  if (pending > 0) {
    parts.push(`${pending} pending label change${pending === 1 ? "" : "s"}`);
  }
  if (problems > 0) {
    parts.push(`${problems} label problem${problems === 1 ? "" : "s"}`);
  }
  return parts.join(" · ");
}
