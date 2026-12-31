// Ambient declarations for the webview runtime.
//
// A webview client has two globals that exist only inside VS Code's webview
// host and are therefore invisible to the DOM lib: the messaging API injected
// by the editor, and the `window.LatexView` namespace `viewCommon.js` publishes
// for the three view scripts.
//
// Declaring them here is what lets `media/tsconfig.json` check the clients
// without a build step, a bundler, or a runtime import anywhere.

/**
 * A menu entry, or a separator between two groups of them.
 *
 * A union rather than one shape with optional fields, so that `if (item.sep)
 * continue;` actually narrows and the id below is known to exist.
 */
type LatexMenuItem =
  | { readonly sep: true; readonly id?: undefined; readonly label?: undefined }
  | { readonly sep?: false; readonly id: string; readonly label: string };

/** One toolbar button and the popup it owns. */
interface LatexMenuSpec {
  readonly key: string;
  readonly button: HTMLElement;
  readonly menu: HTMLElement;
  readonly title: string;
  /** Read at open time, so a menu always reflects the latest pushed state. */
  readonly items: () => readonly LatexMenuItem[];
  readonly current: () => string;
  readonly onPick: (id: string) => void;
}

/** The controls the search box owns. */
interface LatexSearchRefs {
  readonly input: HTMLInputElement;
  readonly matchCase: HTMLElement;
  readonly matchWholeWord: HTMLElement;
  readonly useRegex: HTMLElement;
}

/** The search-related fields `viewCommon` reads off a view's state object. */
interface LatexSearchState {
  query: string;
  matchCase: boolean;
  matchWholeWord: boolean;
  useRegex: boolean;
}

/** What to show on the "N of M" line under the search row. */
interface LatexResultInfo {
  readonly regexError: boolean;
  readonly filtering: boolean;
  readonly text: string;
}

/** The shared chrome published by `viewCommon.js`. */
interface LatexViewApi {
  /** Wrap an SVG path in a sized, theme-following `<span>`. */
  svg(path: string, cls?: string): string;
  /** Named SVG path data, keyed by icon name. */
  readonly ICON: Readonly<Record<string, string>>;
  escapeHtml(text: string): string;
  escapeRegExp(text: string): string;
  /** The presentational matcher for the current query, or null for none. */
  highlightRegex(state: LatexSearchState): RegExp | null;
  /** HTML-escape `text`, wrapping matches of `re` in a highlight span. */
  highlight(text: string, re: RegExp | null): string;
  rowIcon(name: string, extraClass?: string): string;
  twisty(isExpandable: boolean): string;
  /** Group options into menu items, inserting a separator between groups. */
  toMenuItems(
    opts: readonly { id: string; label: string; group?: string }[] | undefined,
  ): LatexMenuItem[];
  createMenuBar(specs: readonly LatexMenuSpec[]): {
    open(key: string): void;
    close(): void;
  };
  createSearchBox(
    refs: LatexSearchRefs,
    getState: () => LatexSearchState,
    onChange: () => void,
  ): { sync(state: LatexSearchState): void };
  syncResultInfo(
    element: HTMLElement,
    box: HTMLElement,
    options: LatexResultInfo,
  ): void;
}

interface Window {
  LatexView: LatexViewApi;
}

/** The messaging handle VS Code injects into every webview. */
interface VsCodeWebviewApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeWebviewApi;
