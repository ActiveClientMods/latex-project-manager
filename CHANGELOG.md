<!-- markdownlint-disable MD024 -->
<!-- Keep a Changelog repeats Added/Fixed/Changed headings under each release. -->

# Change Log

All notable changes to the **LaTeX Project Manager** extension (formerly **LaTeX Citation
Statistics**) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.3.0] - 2026-08-26

### Added

- **`xltabular`, `wraptable`, `sidewaystable`, `wrapfigure` and `sidewaysfigure` are now
  recognised.** Only listed environments are seen at all, so an `xltabular` was invisible to
  the whole label feature: no generated label, and — the part that bites — no naming check
  either, which let `\label{fig:testing}` sit on a table without a word of complaint. All
  five are now treated exactly as `table` and `figure` are, down to the `tab:` / `fig:`
  prefix, and all five are in the `labels.requireLabelOn` and `labels.prefixes` defaults.

  `longtable`, `xltabular` and `wrapfigure` are not floats in LaTeX's sense. They are
  included because what the feature actually needs is true of them: they are numbered by
  `\caption` and referenced by `\ref`, so a wrong label on one is the same defect as on a
  `table`.

  Expect new findings in a document that already uses these environments, and — under
  `labels.mode: auto` — labels generated for the ones that have none. Set `labels.mode` to
  `manual` to review them first.

## [2.2.0] - 2026-08-26

### Changed

- **A float's label now comes from its short caption when it has one.**
  `\caption[Measured results]{Measured results of the second experiment run, taken over ten
repetitions}` yields `tab:measured-results` rather than
  `tab:measured-results-of-the-second-experiment-run-taken`.

  This mostly affects **tables**, which hold a `tabular` rather than an included file and so
  had nothing but the long caption to be named after — a sentence that slugifies into
  something unreadable, gets cut off at `labels.maxLength`, and is rewritten every time the
  wording is polished. LaTeX already has the answer: the optional argument of `\caption` is
  the short form the author wrote for the List of Tables, so it is a deliberate title rather
  than prose.

  The full order is now **included file → short caption → long caption**. Nothing changes
  for a float with no short caption, and an included filename still wins, so a figure
  pulling in `figures/test-architecture.pdf` is still `fig:test-architecture`.

  This is a rename for any _generated_ label on a float that has a short caption, applied
  the same way every other rename is — one undoable edit, with every `\ref` to it rewritten.
  Hand-written labels are untouched, as always. Set `labels.mode` to `manual` to review the
  renames before they are written.

- `strict` strictness accepts a label drawn from any of the three sources, not just the
  preferred one. A label already named after a long caption is descriptive and stays
  unreported; the preference decides what is _generated_, not what is _correct_.

### Fixed

- **An optional argument is now read to its matching bracket, not its first one.** The scan
  was a flat `indexOf("]")`, so a short caption containing a bracket — `\caption[Values in
$[0,1]$]{…}`, or `\caption[After \cite[p.~5]{x}]{…}` — was cut short. The same fix applies
  to `\hyperref[…]`, harmlessly: a label name can hold none of those characters.

## [2.1.0] - 2026-08-10

### Added

- **Include / exclude paths, shared across all three features.**
  `latex-project-manager.scope.include` and `.scope.exclude` take globs; set them once and
  citations, glossary and labels all honour them. Each feature can override either key on
  its own via `citations.scope`, `glossary.scope` or `labels.scope` — an absent key
  inherits, so narrowing one feature does not mean restating the shared list.

  Include defaults to empty, meaning **every file**, so nothing changes without
  configuration. Prefer `exclude`: an include list fails _closed_, and a new chapter you
  forget to add would silently vanish from every view and stop being checked.

  Scope controls what is **reported and generated, never what is known**. An excluded file
  is still read: its glossary declarations still define entries, its `\label`s still
  resolve references elsewhere, and its `\ref`s are still rewritten when a label is
  renamed. Dropping any of those would manufacture failures — excluding a preamble would
  otherwise report every `\gls` in the project as undefined. Use VS Code's own
  `files.exclude` to stop a directory being read at all.

- **Label strictness levels**, via `latex-project-manager.labels.strictness`:

  | Level                  | Adds                                                                                            |
  | ---------------------- | ----------------------------------------------------------------------------------------------- |
  | `off`                  | nothing                                                                                         |
  | `lenient`              | `\label{}`, a bare `\label{sec:}`, and names containing whitespace or a LaTeX control character |
  | `standard` _(default)_ | a numbered heading or float should carry a label, and its prefix should match what it labels    |
  | `strict`               | the name must be the exact slug generation would produce from the title — the 1:1 rule          |

  Every finding carries a quick fix: **rename** (rewriting each reference in one undoable
  edit), **insert**, or **Keep as it is** — which marks the label as the user's own by
  reusing the existing `released` lifecycle state, so the answer is remembered rather than
  re-asked on the next parse, and is reversible with **Resume Automatic Label Sync**.

  `latex-project-manager.labels.diagnosticSeverity` chooses how loudly (`error`, `warning`,
  `information`, `hint`), and `labels.requireLabelOn` chooses which constructs must carry a
  label at `standard` and above. This is deliberately separate from `labels.diagnostics`,
  which reports links that are genuinely broken: one is a fact about the build, the other a
  house style.

- **Custom glossary wrapper macros are followed.** A project that wraps `\gls` in its own
  macro no longer sees every entry reported as unused. The definition itself identifies the
  key argument — in

  ```latex
  \newcommand{\acrofirst}[2]{…\hyperlink{\glolinkprefix #1}{\glsentryshort{#1}}\glsunset{#1}}
  ```

  `#1` is handed straight to `\glsentryshort` and `\glsunset`, and nothing but a glossary
  key can be — so `\acrofirst{psd3}{…}` now counts as a use of `psd3`. Detection reaches one
  level deep and can be turned off with `glossary.detectWrapperCommands`.

- `latex-project-manager.glossary.extraUsageCommands` — declare key-taking commands by hand,
  as `"acrofirst"` when the key is the first mandatory argument or
  `{ "command": "myterm", "keyArgument": 2 }` when it is not. Overrides detection; built-in
  commands cannot be redefined.
- `\glsunset`, `\glsreset`, `\glslocalunset` and `\glslocalreset` are recognised as uses,
  and the missing `\Glsentryshortpl` / `\Glsentrylongpl` were added to the usage list.

### Fixed

- **Macro parameter tokens are no longer indexed as glossary entries.** A preamble hook such
  as

  ```latex
  \renewcommand*{\Genplacrfullformat}[2]{…\glsentryshortpl{##1}…}
  ```

  produced a phantom entry named `##1`, listed in the Glossary view and reported as an
  undefined entry in the Problems panel. A glossary key can never contain `#`, `\`, `{`,
  `}`, `%`, `$`, `&`, `^` or `~`, so keys containing one are now rejected outright.

- Settings that change how files are _parsed_ now trigger a workspace rescan instead of only
  repainting the views with stale index contents.

### Changed

- **The webview clients are type-checked.** `media/*.js` carried `// @ts-nocheck` and was
  outside the TypeScript project entirely — roughly 1400 lines, including all three
  sidebars, verified by nothing. They are now checked through `checkJs` and JSDoc under a
  second project, `media/tsconfig.json`, with the DOM lib and no Node types.

  The wire shapes moved into one module, `src/model/webviewProtocol.ts`, which the
  extension imports normally and the clients reference from JSDoc `import(...)` types.
  TypeScript resolves those at check time and erases them completely, so both ends of every
  `postMessage` are held to the same declarations — rename a field and the other side stops
  compiling — while the runtime is unchanged: still no bundler, no module resolver and no
  import anywhere in `media/`.

  Nothing new is shipped; `.vscodeignore` already excluded `**/*.ts` and `**/tsconfig.json`.

  Two real robustness fixes fell out of it: `document.getElementById` results are no longer
  assumed non-null (a missing shell element now throws with the id, rather than failing
  silently), and `event.target` is narrowed to `Element` before `closest()` is called.

- The `typescript/no-unsafe-*` and `no-implied-eval` suppressions added for `media/**` are
  gone. They were only ever needed because the files had no types; with types, the
  type-aware rules pass on their own. The override now sets `env: browser` and nothing else.
- `tsconfig.json` gained an explicit `"include": ["src"]`, so the host project no longer
  pulls in webview files and checks them against Node globals they do not have.

## [2.0.0] - 2026-07-31

The extension's scope has broadened from citations to the whole cross-reference surface of
a LaTeX project, so it has been **renamed** and two features added. Citation behaviour is
unchanged; see **Changed** for the setting and command IDs that moved.

### Added

- **Glossary usage statistics** — a second sidebar view tracking `glossaries` /
  `glossaries-extra` entries, with the same search box, filter, sort and grouping controls
  as the Citations view.
  - Declarations parsed from `\newacronym`, `\newglossaryentry`, `\longnewglossaryentry`,
    `\newabbreviation`, `\provideglossaryentry`, `\glsxtrnewsymbol` and `\newdualentry`,
    including brace-aware `key=value` lists so a comma inside `description={a, b}` never
    splits the list.
  - Usages counted across the whole family — `\gls`, `\Gls`, `\GLS`, `\glspl`, `\glsdisp`,
    `\glslink`, `\glstext`, `\acrshort`, `\acrlongpl`, `\ac`/`\acp`, the `\glsxtr…`
    commands and more — including starred and optional-argument variants
    (`\gls*[format=textbf]{key}`). Configuration commands such as `\printglossaries` and
    `\glsaddall` are correctly never counted.
  - **Unused** entries are flagged, and **undefined** ones (a real LaTeX build failure)
    collected in their own section and reported in the Problems panel.
- **Automatic label generation and reference synchronisation**, for both headings and
  floats — figures, tables, listings and algorithms.
  - **Headings are named after their title**: lower-cased and hyphenated, with German
    umlauts and eszett folded to two letters (`ä`→`ae`, `ö`→`oe`, `ü`→`ue`, `ß`→`ss`),
    other accents reduced to their base letter, and LaTeX markup resolved first — so
    `\"{U}ber` and `Über` yield the same label. `\section{Über den Bären}` becomes
    `\label{sec:ueber-den-baeren}`.
  - **Floats are named after the file they include.** A figure pulling in
    `figures/test-architecture.pdf` — or `figures/test-architecture.tex` via `\input` —
    becomes `\label{fig:test-architecture}` whatever its caption says, because a filename
    is stable and unique where a caption is prose that gets reworded. Directories and the
    extension are stripped, so `./img/deep/test-architecture.png` and
    `figures/test-architecture` give the same name. `\includegraphics`, `\includesvg`,
    `\includepdf`, `\lstinputlisting`, `\input`, `\include`, `\import` and `\subimport` are
    all recognised; a float that includes nothing falls back to its caption. The label is
    inserted **after** the `\caption`, because that is where LaTeX numbers a float.
  - **A prefix per construct**, all configurable: `part:`, `chap:`, `sec:`, `subsec:`,
    `subsubsec:`, `par:`, `subpar:`, `fig:`, `tab:`, `lst:` and `alg:`.
  - Retitling a heading, or pointing a figure at a different file, renames its label **and
    every reference to it across the workspace** — `\ref`, `\cref`, `\Cref`, `\autoref`,
    `\pageref`, `\eqref`, `\nameref`, `\vref`, `\crefrange`, `\hyperref[…]` and friends —
    applied as one `WorkspaceEdit`, so a single undo reverses the whole rename.
  - **Lifecycle management.** The extension only ever touches labels it generated, and
    never deletes anything: a heading or float that is deleted or commented out leaves a
    _tombstone_ rather than stripping the label or the references that point at it, because
    those cases are indistinguishable from a branch switch and stripping a `\ref` out of
    prose is not recoverable. Restoring the source re-links automatically, since identity is
    carried by the label name itself. Undoing a generated rename **releases** the label
    permanently instead of re-applying it, which is what stops an undo loop.
  - **An empty `\label{}` is filled in place**, not duplicated. Clearing a label's name
    leaves a slot the user opened but has not named; the next apply writes the generated
    name into those braces instead of adding a second `\label` above them.
  - Written text follows the document's own line endings, so a CRLF file does not acquire
    a lone LF on every generated label.
  - **Four write modes.** `onType` (default) and `onSave` write automatically, restricted to
    the lines the current edit touched so that opening a document can never mass-insert
    labels. **`manual`** writes nothing on its own: pending changes are listed in the Labels
    view and applied **only after you confirm**. `off` disables the feature entirely.
- **Labels view**, the third in the sidebar. Shows the label changes pending for the file
  you are editing — each naming its file, line and (for a rename) how many references it
  would update — with an Apply row that runs them behind a confirmation. Below that,
  **workspace-wide problems**: every reference that resolves to no label, and every label
  defined more than once. A dangling reference whose label this extension generated is
  marked restorable. The same problems appear in the Problems panel; the view exists so a
  broken reference in a file you do not have open is still visible.
  - Commands **Generate and Update Labels in This File**, **Review and Apply Label
    Changes…**, and **Resume Automatic Label Sync…** (which brings released labels back
    under management).
  - Diagnostics for references that resolve to no `\label` (naming the originating heading
    or float when a tombstone exists) and for labels defined more than once.
- Settings for the new features: `glossary.showOverview`, `glossary.diagnostics`,
  `labels.mode`, `labels.autoInsert`, `labels.syncReferences`, `labels.includeStarred`,
  `labels.maxLength`, `labels.diagnostics`, and `labels.prefixes`.

### Changed

- **Renamed the extension** from `latex-citation-statistics` / **LaTeX Citation
  Statistics** to `latex-project-manager` / **LaTeX Project Manager**, since it is no
  longer only about citations. The Marketplace treats this as a new extension ID
  (`ActiveClientMods.latex-project-manager`). Command and setting IDs moved to the new
  namespace, and `showOverview` is now `citations.showOverview`; see the README's
  _Upgrading from 1.x_ table.
- The activity-bar container is now **LaTeX Project** and holds two views, **Citations**
  and **Glossary**.
- **Internal restructuring for shared logic.** The three features all parse the same `.tex`
  files, so a single scanner (`parsers/latexScanner.ts`) now provides offset-preserving
  comment blanking, brace matching, argument skipping and brace-aware `key=value` parsing
  to all of them; one search matcher (`model/search.ts`) backs both views' toggles; and one
  set of webview chrome (`media/viewCommon.js`, `media/view.css`) backs both sidebars.
  A single workspace scan, debounce and file-watcher pair now feeds all three indexes.
- Live edits are now indexed only for documents inside the workspace, matching how
  discovery and the file watchers already behaved. Previously a `.tex` file opened from
  outside the workspace was added to the index on its first keystroke, never re-checked by
  a full scan, and never removed.
- A new icon, and a dedicated activity-bar glyph.

### Fixed

- Escaped braces (`\{`, `\}`) are no longer counted when matching brace depth in `.tex`
  sources, so a command argument containing one is read to its true end.
- A `%` following an even run of backslashes now correctly starts a comment (`\\%` is a
  line break followed by a comment), where previously the escape check looked only at the
  single preceding character.

## [1.2.2] - 2026-07-24

### Added

- **Group by menu** in the Citations view toolbar (alongside **Filter** and **Sort**) that
  chooses how the occurrence tree is outlined across the two dimensions — source (bibkey)
  and file:
  - **Source** (default) — sources at the top, each expanding to its occurrences.
  - **Source, then file** — within a source, occurrences are grouped by `.tex` file.
  - **File, then source** — files at the top, each listing the sources it cites, which in
    turn expand to their occurrences (undefined keys are folded in and flagged inline).
  - **File** — files at the top, each listing every citation occurrence in line order.

  Only these four outlines are offered, so every grouping is valid by construction. File
  and per-file group headers carry an occurrence count, clicking a file group jumps to the
  first citation in it, and the chosen grouping **persists across restarts**.

### Changed

- Replaced the **Go to Bib Definition** row-action icon with a clearer open-book glyph.

## [1.2.1] - 2026-07-23

_Re-published under a fresh version number after the 1.2.0 Marketplace upload failed
validation, and renamed (see **Changed** below). The feature set is otherwise identical to
the unreleased 1.2.0._

### Added

- **Search bar** at the top of the Citations view with the same three toggles as VS Code's
  Search panel: **Match Case** (`Aa`), **Match Whole Word** (`ab`), and **Use Regular
  Expression** (`.*`). Search matches each source's key, title, author, and year (and
  undefined keys), runs entirely in-memory, and invalid regular expressions are flagged
  inline instead of throwing.
- **Filter menu** — show _all_, _used only_, _unused only_, or _undefined only_.
- **Sort menu** — order sources by citation count, author, title, year, or key, ascending
  or descending. The chosen filter, sort, and search toggles **persist across restarts**.
- The `.bib` parser now extracts **author** and **year** fields, powering author/year
  search and sort.

### Changed

- **Renamed the extension** from `latex-citation-stats` / **LaTeX Citation Stats** to
  `latex-citation-statistics` / **LaTeX Citation Statistics**, consistently throughout: the
  command IDs (e.g. `latex-citation-statistics.refresh`), the setting keys
  (`latex-citation-statistics.debounceDelay`, `latex-citation-statistics.showOverview`), and
  the internal view identifiers. The Marketplace treats this as a new extension ID
  (`ActiveClientMods.latex-citation-statistics`).
- The Citations view is now rendered as a **webview** instead of a native tree, so the
  search bar and filter/sort controls can live inside the view. Existing behaviour is
  preserved: the Overview node, live counts, unused/undefined markers, click-to-navigate,
  and the header summary + activity-bar badge all carry over. Source and undefined-key
  actions (**Go to Bib Definition**, **Copy Citation Key**) are now inline hover buttons on
  each row rather than a native right-click menu.
- Development tooling: switched the linter from **ESLint** to **oxlint**, and updated
  **TypeScript** to `7.0.2`.
- Internal restructuring for maintainability: the domain model (types, index, view-model,
  and the single-source-of-truth filter/sort options) now lives under `src/model/`, and the
  webview provider and its HTML under `src/view/`. No behavioural change.

### Removed

- The `latex-citation-stats.sortOrder` setting. Sorting is now controlled from the view's
  toolbar (with more orders than before) and remembered across restarts.

## [1.1.0] - 2026-07-17

### Added

- **Multicite support** — `\cites`, `\parencites`, `\textcites`, `\autocites` and friends
  take a repeating sequence of groups, and every key is now collected:
  `\cites[S.~12-22]{key1}[S.~1]{key2}` and `\cites[S.~12-22]{key1}{key2}` both yield two
  citations, each with its own exact line and column.
- **Go to Bib Definition** — clicking an **unused** source opens its declaration in the
  `.bib` file with the key selected.
- **Context menu** on sources and occurrences offering **Go to Usage**, **Go to Bib
  Definition**, and **Copy Citation Key**. Occurrences of undefined keys omit the
  definition action, since there is nothing to navigate to.
- **Overview node** at the top of the tree showing total sources, used vs. unused, and
  total citation occurrences across all `.tex` files.
- **View header summary** (`12/47 used · 83 citations`) beside the view title, and an
  **activity-bar badge** counting undefined citation keys.
- Settings **`latex-citation-stats.showOverview`** (default `true`) and
  **`latex-citation-stats.sortOrder`** (`usage` or `alphabetical`).

### Fixed

- Citation keys in `\cites`-style multicite commands were silently dropped: only the first
  key group was read, so `\cites[S.~12-22]{key1}[S.~1]{key2}` counted `key1` but never
  `key2`. Commas inside optional arguments (`[S.~4,6,19]`) are also never mistaken for key
  separators.
- `\citestyle{...}` and `\citereset` no longer count their argument as a citation, and the
  `\nocite{*}` wildcard is no longer treated as a citation key.
- Resolving an entry's title is now a map lookup instead of a linear scan, removing
  quadratic work when rendering large bibliographies.

### Changed

- Repetition of key groups applies only to known multicite commands, so `\cite{a}{b}`
  correctly ignores `{b}` rather than treating it as a second key.
- The internal `latex-citation-stats.openCitation` command was replaced by
  `latex-citation-stats.goToUsage`, alongside the new `goToBibDefinition` and
  `copyCitationKey` commands.

## [1.0.0] - 2026-07-16

Initial release.

### Added

- **LaTeX Citations sidebar view** in the activity bar listing every entry from the
  workspace's `.bib` file(s).
- **Live citation counts** per source, aggregated across all `.tex` files, ordered
  most-cited first.
- **Unused-reference detection** — sources with zero citations are flagged as `unused`
  with a distinct warning icon.
- **Expandable occurrences** — each source expands to show every citation instance as
  `file:line`, with a preview of the source line.
- **Jump-to-citation** — clicking an occurrence opens the `.tex` file and selects the
  citation key at its exact line and column.
- **Undefined-citation tracking** — keys cited in `.tex` but absent from every `.bib` file
  are grouped under a dedicated node.
- **BibTeX parsing** with brace-depth-aware extraction of entry types, keys, and titles
  (including nested braces); `@comment`, `@string`, and `@preamble` are skipped.
- **LaTeX citation parsing** for the full `\...cite...` family (`\cite`, `\citep`,
  `\citet`, `\textcite`, `\parencite`, `\autocite`, `\footcite`, `\nocite`, capitalized
  biblatex variants, …), including multi-key groups split with per-key columns, skipped
  optional arguments, and correct handling of LaTeX comments and escaped `\%`.
- **Real-time updates** via debounced text-change handling and file-system watchers for
  create/change/delete of `.bib` and `.tex` files.
- **Incremental caching** that re-parses only the changed document and merges the delta
  into the global index, avoiding full-workspace rescans on every edit.
- **`latex-citation-stats.debounceDelay`** setting (default `250` ms).
- **`Refresh Citations`** command with a title-bar button to force a full re-scan.
- Fully **offline** operation: no network requests, no telemetry, and zero runtime
  dependencies.
