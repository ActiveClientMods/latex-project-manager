import * as vscode from "vscode";

// Static HTML shell for the sidebar webviews.
//
// Both views have the identical chrome — a search box with three toggles and
// three popup menus — so one builder emits it for both and only the script,
// title and placeholder differ. The list body and the menus themselves are
// rendered client-side from the model and option list the provider posts in.

// Inline SVGs so the toolbar needs no icon-font asset (keeps the bundle offline
// and dependency-free). All use `currentColor` so they follow the theme.
const FILTER_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M2 3h12l-4.5 5.5V13l-3 1.5V8.5L2 3z"/></svg>';
const SORT_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 2l3 3H5v9H3V5H1l3-3zm7 12l-3-3h2V2h2v9h2l-3 3z"/></svg>';
// A bulleted, indented list — evokes the grouped / nested outline.
const GROUP_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M2 2.75a1 1 0 100 2 1 1 0 000-2zM6 3h8v1.5H6V3zm-4 4a1 1 0 100 2 1 1 0 000-2zm4 .25h8v1.5H6v-1.5zM2 11.25a1 1 0 100 2 1 1 0 000-2zm4 .25h8V13H6v-1.5z"/></svg>';

/** A cryptographically-unremarkable nonce; enough to satisfy the script CSP. */
function makeNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

/** What distinguishes one sidebar view's HTML from the other's. */
export interface WebviewShellOptions {
  /** Document title, e.g. `LaTeX Glossary`. */
  readonly title: string;
  /** Search box placeholder and aria-label, e.g. `Search glossary`. */
  readonly searchPlaceholder: string;
  /** The view's own client script in `media/`, e.g. `glossaryView.js`. */
  readonly script: string;
  /** Noun used in the menu button tooltips, e.g. `glossary entries`. */
  readonly noun: string;
}

/** Build the full HTML document for a sidebar webview. */
export function sidebarViewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  options: WebviewShellOptions,
): string {
  const nonce = makeNonce();
  // Resolved to a string here rather than at each interpolation: a `Uri` in a
  // template literal only works by way of an implicit `toString()`, which is
  // exactly the sort of accident `restrict-template-expressions` exists to catch.
  const asset = (file: string): string =>
    webview
      .asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", file))
      .toString();
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource}`,
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="${csp}" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<link href="${asset("view.css")}" rel="stylesheet" />
	<title>${options.title}</title>
</head>
<body>
	<div id="toolbar">
		<div class="search-row">
			<div class="search-box" id="searchBox">
				<input id="search" type="text" placeholder="${options.searchPlaceholder}" spellcheck="false"
					aria-label="${options.searchPlaceholder}" />
				<div class="toggles">
					<button id="tgCase" class="toggle" title="Match Case" aria-label="Match Case" aria-pressed="false">Aa</button>
					<button id="tgWord" class="toggle" title="Match Whole Word" aria-label="Match Whole Word" aria-pressed="false"><span class="word">ab</span></button>
					<button id="tgRegex" class="toggle" title="Use Regular Expression" aria-label="Use Regular Expression" aria-pressed="false">.*</button>
				</div>
			</div>
			<div class="menu-anchor">
				<button id="btnGroup" class="icon-button" title="Group ${options.noun}" aria-label="Group ${options.noun}" aria-haspopup="true" aria-expanded="false">${GROUP_ICON}</button>
				<div id="groupMenu" class="menu" role="menu" hidden></div>
			</div>
			<div class="menu-anchor">
				<button id="btnFilter" class="icon-button" title="Filter ${options.noun}" aria-label="Filter ${options.noun}" aria-haspopup="true" aria-expanded="false">${FILTER_ICON}</button>
				<div id="filterMenu" class="menu" role="menu" hidden></div>
			</div>
			<div class="menu-anchor">
				<button id="btnSort" class="icon-button" title="Sort ${options.noun}" aria-label="Sort ${options.noun}" aria-haspopup="true" aria-expanded="false">${SORT_ICON}</button>
				<div id="sortMenu" class="menu" role="menu" hidden></div>
			</div>
		</div>
		<div id="resultInfo" class="result-info" hidden></div>
	</div>
	<div id="content" tabindex="0"></div>
	<script nonce="${nonce}" src="${asset("viewCommon.js")}"></script>
	<script nonce="${nonce}" src="${asset(options.script)}"></script>
</body>
</html>`;
}

/** The Citations view's HTML. */
export function citationViewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
): string {
  return sidebarViewHtml(webview, extensionUri, {
    title: "LaTeX Citations",
    searchPlaceholder: "Search citations",
    script: "citationView.js",
    noun: "citations",
  });
}

/** The Glossary view's HTML. */
export function glossaryViewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
): string {
  return sidebarViewHtml(webview, extensionUri, {
    title: "LaTeX Glossary",
    searchPlaceholder: "Search glossary",
    script: "glossaryView.js",
    noun: "glossary entries",
  });
}

/**
 * The Labels view's HTML — a plain list with no toolbar.
 *
 * It shows pending changes and problems rather than a large searchable
 * collection, so the search box and the three menus would be dead chrome.
 */
export function labelViewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
): string {
  const nonce = makeNonce();
  // String, not `Uri` — see `sidebarViewHtml`.
  const asset = (file: string): string =>
    webview
      .asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", file))
      .toString();
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource}`,
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="${csp}" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<link href="${asset("view.css")}" rel="stylesheet" />
	<title>LaTeX Labels</title>
</head>
<body>
	<div id="content" tabindex="0"></div>
	<script nonce="${nonce}" src="${asset("viewCommon.js")}"></script>
	<script nonce="${nonce}" src="${asset("labelView.js")}"></script>
</body>
</html>`;
}
