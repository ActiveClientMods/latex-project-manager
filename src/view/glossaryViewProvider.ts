import * as vscode from "vscode";
import type { GlossaryIndex } from "../model/glossaryIndex.js";
import type { GlossaryUsage } from "../model/glossaryTypes.js";
import {
  buildGlossaryViewModel,
  DEFAULT_GLOSSARY_STATE,
  type GlossaryViewState,
} from "../model/glossaryViewModel.js";
import {
  GLOSSARY_FILTER_OPTIONS,
  GLOSSARY_GROUP_OPTIONS,
  GLOSSARY_SORT_OPTIONS,
  isGlossaryFilterMode,
  isGlossaryGroupMode,
  isGlossarySortKey,
} from "../model/glossaryViewOptions.js";
import type {
  GlossaryInboundMessage,
  GlossaryUpdateMessage,
  WireGlossaryUsage,
} from "../model/webviewProtocol.js";
import {
  copyGlossaryKey,
  goToGlossaryDefinition,
  openLocation,
} from "../commands.js";
import { glossaryViewHtml } from "./webviewContent.js";

// Webview host for the Glossary view. A thin shell, by the same split as the
// Citations provider: search / filter / sort live in the pure
// `glossaryViewModel` module, and this class owns only the persisted UI state,
// the HTML, and the messaging.

const STATE_KEY = "latex-project-manager.glossaryViewState";

/** Persisted slice of the UI state — everything except the transient query. */
type PersistedState = Omit<GlossaryViewState, "query">;

// The wire shapes live in `model/webviewProtocol.ts`, which `media/*.js` also
// names from JSDoc — so a field renamed here fails the build on whichever side
// was not updated, instead of quietly rendering `undefined` in the sidebar.

export class GlossaryViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private state: GlossaryViewState;

  constructor(
    private readonly index: GlossaryIndex,
    private readonly context: vscode.ExtensionContext,
  ) {
    const persisted = context.globalState.get<PersistedState>(STATE_KEY);
    this.state = { ...DEFAULT_GLOSSARY_STATE, ...persisted, query: "" };
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    const webview = webviewView.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };
    webview.html = glossaryViewHtml(webview, this.context.extensionUri);

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });

    webview.onDidReceiveMessage((message: GlossaryInboundMessage) =>
      this.onMessage(message),
    );
  }

  /** Recompute and push a fresh model, and refresh the view chrome. */
  refresh(): void {
    this.post();
    this.updateChrome();
  }

  // ---- Messaging --------------------------------------------------------

  private onMessage(message: GlossaryInboundMessage): void {
    switch (message.type) {
      case "ready":
        this.refresh();
        break;
      case "state":
        this.state = sanitizeState(message.state);
        void this.context.globalState.update(
          STATE_KEY,
          toPersisted(this.state),
        );
        this.post();
        break;
      case "goToLocation": {
        const { filePath, line, character, endCharacter } = message.location;
        void openLocation(filePath, line, character, endCharacter);
        break;
      }
      case "goToDefinition":
        void goToGlossaryDefinition(message.key, this.index);
        break;
      case "copyKey":
        void copyGlossaryKey(message.key);
        break;
    }
  }

  private post(): void {
    if (!this.view) {
      return;
    }
    const model = buildGlossaryViewModel(this.index, this.state);
    const showOverview = vscode.workspace
      .getConfiguration("latex-project-manager")
      .get<boolean>("glossary.showOverview", true);
    void this.view.webview.postMessage({
      type: "update",
      showOverview,
      state: this.state,
      // Menu labels live in glossaryViewOptions; the webview only renders them,
      // so the menus cannot drift from the ids the model acts on.
      options: {
        groups: GLOSSARY_GROUP_OPTIONS,
        filters: GLOSSARY_FILTER_OPTIONS,
        sorts: GLOSSARY_SORT_OPTIONS,
      },
      model: {
        hasGlossary: model.hasGlossary,
        filtering: model.filtering,
        regexError: model.regexError,
        visibleEntries: model.visibleEntries,
        totalEntries: model.totalEntries,
        stats: model.stats,
        entries: model.entries.map((entry) => ({
          key: entry.key,
          kind: entry.kind,
          name: entry.name,
          short: entry.short,
          long: entry.long,
          description: entry.description,
          count: entry.count,
          used: entry.used,
          usages: entry.usages.map((usage) => this.toWireGlossaryUsage(usage)),
        })),
        undefinedKeys: model.undefinedKeys.map((row) => ({
          key: row.key,
          count: row.count,
          usages: row.usages.map((usage) => this.toWireGlossaryUsage(usage)),
        })),
      },
    } satisfies GlossaryUpdateMessage);
  }

  private toWireGlossaryUsage(usage: GlossaryUsage): WireGlossaryUsage {
    return {
      ...usage,
      relPath: vscode.workspace.asRelativePath(usage.filePath),
      displayLine: usage.line + 1,
    };
  }

  /** Surface the header summary and undefined-entry badge on the view. */
  private updateChrome(): void {
    if (!this.view) {
      return;
    }
    const stats = this.index.getStats();
    this.view.description =
      stats.totalEntries === 0
        ? undefined
        : `${stats.usedEntries}/${stats.totalEntries} used · ${stats.totalUsages} usages`;
    this.view.badge =
      stats.undefinedKeys > 0
        ? {
            value: stats.undefinedKeys,
            tooltip: `${stats.undefinedKeys} undefined glossary ${stats.undefinedKeys === 1 ? "entry" : "entries"}`,
          }
        : undefined;
  }
}

/** Coerce an untrusted state object from the webview back to a known-good shape. */
function sanitizeState(state: GlossaryViewState): GlossaryViewState {
  return {
    query: typeof state.query === "string" ? state.query : "",
    matchCase: Boolean(state.matchCase),
    matchWholeWord: Boolean(state.matchWholeWord),
    useRegex: Boolean(state.useRegex),
    filter: isGlossaryFilterMode(state.filter)
      ? state.filter
      : DEFAULT_GLOSSARY_STATE.filter,
    sort: isGlossarySortKey(state.sort)
      ? state.sort
      : DEFAULT_GLOSSARY_STATE.sort,
    groupBy: isGlossaryGroupMode(state.groupBy)
      ? state.groupBy
      : DEFAULT_GLOSSARY_STATE.groupBy,
  };
}

function toPersisted(state: GlossaryViewState): PersistedState {
  const { query: _query, ...rest } = state;
  return rest;
}
