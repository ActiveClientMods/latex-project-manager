import * as vscode from "vscode";
import { CitationIndex } from "./model/citationIndex.js";
import { GlossaryIndex } from "./model/glossaryIndex.js";
import { LabelIndex } from "./model/labelIndex.js";
import { CitationViewProvider } from "./view/citationViewProvider.js";
import { GlossaryViewProvider } from "./view/glossaryViewProvider.js";
import { LabelViewProvider } from "./view/labelViewProvider.js";
import { parseBib } from "./parsers/bibParser.js";
import { parseTex } from "./parsers/texParser.js";
import {
  detectGlossaryWrapperCommands,
  parseGlossaryDefinitions,
  parseGlossaryUsages,
  type GlossaryUsageCommand,
} from "./parsers/glossaryParser.js";
import { parseLabels } from "./parsers/labelParser.js";
import { KeyedDebouncer } from "./util/debounce.js";
import type { CitationNode } from "./model/types.js";
import {
  SCOPE_FEATURES,
  Scope,
  type ScopeFeature,
  type ScopeOverride,
  type ScopeRules,
} from "./model/scope.js";
import {
  DEFAULT_LABEL_PREFIXES,
  LABELLABLE_COMMANDS,
} from "./model/labelTypes.js";
import { ManagedLabelStore } from "./features/labels/managedLabelStore.js";
import { isEmptyPlan } from "./features/labels/labelPlanner.js";
import {
  LabelSynchronizer,
  describePlan,
  describeResult,
  type LabelSyncMode,
  type LabelSyncOptions,
} from "./features/labels/labelSynchronizer.js";
import {
  refreshLabelDiagnostics,
  type LabelLintSettings,
} from "./features/labels/labelDiagnostics.js";
import type { LabelStrictness } from "./features/labels/labelLint.js";
import {
  FIX_LABEL_NAME_COMMAND,
  IGNORE_LABEL_COMMAND,
  INSERT_LABEL_COMMAND,
  LabelCodeActionProvider,
  applyInsertLabel,
  type FixLabelNameArgs,
  type IgnoreLabelArgs,
  type InsertLabelArgs,
  type LintContextFor,
} from "./features/labels/labelCodeActions.js";
import { refreshGlossaryDiagnostics } from "./features/glossary/glossaryDiagnostics.js";
import {
  APPLY_LABELS_COMMAND,
  COPY_CITATION_KEY_COMMAND,
  COPY_GLOSSARY_KEY_COMMAND,
  GENERATE_LABELS_COMMAND,
  GO_TO_BIB_DEFINITION_COMMAND,
  GO_TO_GLOSSARY_DEFINITION_COMMAND,
  GO_TO_USAGE_COMMAND,
  REFRESH_COMMAND,
  RESUME_LABEL_SYNC_COMMAND,
  copyCitationKey,
  copyGlossaryKey,
  goToBibDefinition,
  goToGlossaryDefinition,
  goToUsage,
} from "./commands.js";

// The extension's single workspace hub.
//
// Citations, glossary entries and labels all come out of the same `.tex` files,
// so there is exactly one full scan on activation, one debounce per document,
// and one file-watcher pair. Everything after activation is a single-file delta
// fanned out to three indexes.

const CITATION_VIEW_ID = "latexProject.citations";
const GLOSSARY_VIEW_ID = "latexProject.glossary";
const LABEL_VIEW_ID = "latexProject.labels";
const CONFIG_SECTION = "latex-project-manager";
const MANAGED_LABELS_KEY = "latex-project-manager.managedLabels";
const BIB_GLOB = "**/*.bib";
const TEX_GLOB = "**/*.tex";
const DEFAULT_DEBOUNCE_MS = 250;
/** How long a pending workspace rescan waits, so a burst collapses into one. */
const RESCAN_DELAY_MS = 400;

/** Settings that change how files are parsed, and so require a full rescan. */
const RESCAN_SETTINGS: readonly string[] = [
  "glossary.extraUsageCommands",
  "glossary.detectWrapperCommands",
  "scope",
  "citations.scope",
  "glossary.scope",
  "labels.scope",
];

/** Everything a `.tex` document contributes, parsed in one pass. */
type DocumentKind = "bib" | "tex";

export class LatexProjectManager {
  readonly citations = new CitationIndex();
  readonly glossary = new GlossaryIndex();
  readonly labels = new LabelIndex();
  readonly labelStore = new ManagedLabelStore();
  readonly synchronizer: LabelSynchronizer;

  private readonly citationView: CitationViewProvider;
  private readonly glossaryView: GlossaryViewProvider;
  private readonly labelView: LabelViewProvider;
  private readonly debouncer: KeyedDebouncer;
  private readonly labelDiagnostics: vscode.DiagnosticCollection;
  private readonly glossaryDiagnostics: vscode.DiagnosticCollection;
  // Coalesces many index updates into a single view repaint per tick.
  private refreshScheduled = false;

  // Glossary wrappers (`\newcommand{\acrofirst}...`) detected per file, plus the
  // merged set every usage scan runs with. A wrapper defined in one file governs
  // how every *other* file is read, which is why the merged set is tracked
  // globally and a change to it forces a rescan.
  private readonly wrappersByFile = new Map<string, GlossaryUsageCommand[]>();
  private usageCommands: GlossaryUsageCommand[] = [];
  private usageCommandSignature = "";
  private rescanScheduled = false;

  // Which files each feature reports on. Refreshed at the top of every full
  // scan, which is also what a scope settings change schedules.
  private scope = Scope.everything();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.citationView = new CitationViewProvider(this.citations, context);
    this.glossaryView = new GlossaryViewProvider(this.glossary, context);
    this.debouncer = new KeyedDebouncer(this.debounceDelay());
    this.labelDiagnostics =
      vscode.languages.createDiagnosticCollection("latex-labels");
    this.glossaryDiagnostics =
      vscode.languages.createDiagnosticCollection("latex-glossary");

    this.labelStore.load(context.workspaceState.get(MANAGED_LABELS_KEY));
    this.synchronizer = new LabelSynchronizer(
      this.labels,
      this.labelStore,
      () => this.labelSyncOptions(),
      () =>
        void context.workspaceState.update(
          MANAGED_LABELS_KEY,
          this.labelStore.toSnapshot(),
        ),
    );
    this.labelView = new LabelViewProvider(
      this.labels,
      this.labelStore,
      this.synchronizer,
      context,
      () => this.labelSyncOptions().mode,
    );

    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(
        CITATION_VIEW_ID,
        this.citationView,
        {
          webviewOptions: { retainContextWhenHidden: true },
        },
      ),
      vscode.window.registerWebviewViewProvider(
        GLOSSARY_VIEW_ID,
        this.glossaryView,
        {
          webviewOptions: { retainContextWhenHidden: true },
        },
      ),
      vscode.window.registerWebviewViewProvider(LABEL_VIEW_ID, this.labelView, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
      vscode.languages.registerCodeActionsProvider(
        { language: "latex", scheme: "file" },
        new LabelCodeActionProvider(this.labels, (filePath) =>
          this.lintContextFor(filePath),
        ),
        LabelCodeActionProvider.metadata,
      ),
      this.labelDiagnostics,
      this.glossaryDiagnostics,
      { dispose: () => this.debouncer.dispose() },
      ...this.registerCommands(),
      ...this.createWatchers(),
      this.createLiveEditListener(),
      this.createSaveListener(),
      this.createConfigListener(),
      // The Labels view plans against the active editor, so it repaints when that changes.
      vscode.window.onDidChangeActiveTextEditor(() => this.labelView.refresh()),
    );

    void this.fullScan();
  }

  // ---- Configuration ----------------------------------------------------

  private config(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(CONFIG_SECTION);
  }

  private debounceDelay(): number {
    const configured = this.config().get<number>(
      "debounceDelay",
      DEFAULT_DEBOUNCE_MS,
    );
    return Number.isFinite(configured) && configured >= 0
      ? configured
      : DEFAULT_DEBOUNCE_MS;
  }

  /** Wrapper commands configured by hand, independent of what is detected. */
  private configuredUsageCommands(): GlossaryUsageCommand[] {
    return readUsageCommands(
      this.config().get<unknown[]>("glossary.extraUsageCommands", []),
    );
  }

  private detectWrappers(): boolean {
    return this.config().get<boolean>("glossary.detectWrapperCommands", true);
  }

  /** How strictly label names are checked, and how loudly. */
  private labelLintSettings(): LabelLintSettings {
    const config = this.config();
    return {
      strictness: readStrictness(
        config.get<string>("labels.strictness", "standard"),
      ),
      severity: readSeverity(
        config.get<string>("labels.diagnosticSeverity", "warning"),
      ),
      options: this.labelSyncOptions(),
      requireLabelOn: new Set(
        readStringList(config.get<unknown>("labels.requireLabelOn")).filter(
          (command) => LABELLABLE_COMMANDS.includes(command),
        ),
      ),
    };
  }

  /** Rebuild the scope from settings: one shared rule, three optional overrides. */
  private readScope(): Scope {
    const config = this.config();
    const shared: ScopeRules = {
      include: readStringList(config.get<unknown>("scope.include")),
      exclude: readStringList(config.get<unknown>("scope.exclude")),
    };
    const overrides: Partial<Record<ScopeFeature, ScopeOverride>> = {};
    for (const feature of SCOPE_FEATURES) {
      overrides[feature] = readScopeOverride(
        config.get<unknown>(`${feature}.scope`),
      );
    }
    return Scope.resolve(shared, overrides);
  }

  private labelSyncOptions(): LabelSyncOptions {
    const config = this.config();
    const configured = config.get<Record<string, string>>(
      "labels.prefixes",
      {},
    );
    return {
      mode: readMode(config.get<string>("labels.mode", "onType")),
      autoInsert: config.get<boolean>("labels.autoInsert", true),
      syncReferences: config.get<boolean>("labels.syncReferences", true),
      includeStarred: config.get<boolean>("labels.includeStarred", false),
      maxLength: clampLength(config.get<number>("labels.maxLength", 60)),
      prefixes: mergePrefixes(configured),
      inScope: (filePath) =>
        this.scope.includes(
          "labels",
          vscode.workspace.asRelativePath(filePath),
        ),
    };
  }

  // ---- Commands ---------------------------------------------------------

  private registerCommands(): vscode.Disposable[] {
    return [
      vscode.commands.registerCommand(REFRESH_COMMAND, () => this.fullScan()),
      vscode.commands.registerCommand(
        GO_TO_USAGE_COMMAND,
        (node: CitationNode) => goToUsage(node),
      ),
      vscode.commands.registerCommand(
        GO_TO_BIB_DEFINITION_COMMAND,
        (node: CitationNode) => goToBibDefinition(node, this.citations),
      ),
      vscode.commands.registerCommand(
        COPY_CITATION_KEY_COMMAND,
        (node: CitationNode) => copyCitationKey(node),
      ),
      vscode.commands.registerCommand(
        GO_TO_GLOSSARY_DEFINITION_COMMAND,
        (key: string) => goToGlossaryDefinition(key, this.glossary),
      ),
      vscode.commands.registerCommand(
        COPY_GLOSSARY_KEY_COMMAND,
        (key: string) => copyGlossaryKey(key),
      ),
      vscode.commands.registerCommand(GENERATE_LABELS_COMMAND, () =>
        this.applyLabels(false),
      ),
      vscode.commands.registerCommand(APPLY_LABELS_COMMAND, () =>
        this.applyLabels(true),
      ),
      vscode.commands.registerCommand(RESUME_LABEL_SYNC_COMMAND, () =>
        this.resumeLabelSync(),
      ),
      vscode.commands.registerCommand(
        FIX_LABEL_NAME_COMMAND,
        (args: FixLabelNameArgs) => this.fixLabelName(args),
      ),
      vscode.commands.registerCommand(
        INSERT_LABEL_COMMAND,
        (args: InsertLabelArgs) => this.insertLabel(args),
      ),
      vscode.commands.registerCommand(
        IGNORE_LABEL_COMMAND,
        (args: IgnoreLabelArgs) => this.ignoreLabel(args),
      ),
    ];
  }

  // ---- Quick fixes -------------------------------------------------------

  /**
   * Settings for a lint pass over one file, or `undefined` when that file is not
   * being checked — which is also what stops quick fixes appearing in a file the
   * scope settings exclude.
   */
  private lintContextFor(filePath: string): ReturnType<LintContextFor> {
    const lint = this.labelLintSettings();
    if (
      lint.strictness === "off" ||
      !this.scope.includes("labels", vscode.workspace.asRelativePath(filePath))
    ) {
      return undefined;
    }
    return {
      strictness: lint.strictness,
      options: lint.options,
      requireLabelOn: lint.requireLabelOn,
      isReleased: (name: string) =>
        this.labelStore.get(name)?.state === "released",
    };
  }

  private async fixLabelName(args: FixLabelNameArgs): Promise<void> {
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.parse(args.uri),
    );
    const stats = await this.synchronizer.renameLabel(
      document,
      args.from,
      args.to,
    );
    if (!stats) {
      void vscode.window.showWarningMessage(
        `Could not rename \\label{${args.from}}: it is defined in more than one place, or "${args.to}" is already taken.`,
      );
      return;
    }
    this.persistLabelStore();
    this.repaint();
    vscode.window.setStatusBarMessage(
      `Renamed \\label{${args.from}} to {${args.to}} · ${stats.references} reference(s) in ${stats.files} file(s) updated`,
      5000,
    );
  }

  private async insertLabel(args: InsertLabelArgs): Promise<void> {
    if (await applyInsertLabel(this.labels, this.labelStore, args)) {
      this.persistLabelStore();
      this.repaint();
      vscode.window.setStatusBarMessage(`Wrote \\label{${args.name}}`, 4000);
      return;
    }
    void vscode.window.showWarningMessage(
      `Could not write \\label{${args.name}}: the heading moved, or the name is already taken.`,
    );
  }

  private ignoreLabel(args: IgnoreLabelArgs): void {
    this.labelStore.release(
      args.name,
      "Kept as it is: reported by a naming check and accepted by the user.",
    );
    this.persistLabelStore();
    this.repaint();
    vscode.window.setStatusBarMessage(
      `\\label{${args.name}} will no longer be reported or auto-renamed.`,
      5000,
    );
  }

  /**
   * Add and update every label in the active `.tex` file.
   *
   * The manual path: with `labels.mode` set to `manual` or `off`, nothing is
   * written until the user runs this — or clicks Apply in the Labels view — and
   * confirms the listed changes.
   */
  private async applyLabels(confirm: boolean): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || documentKind(editor.document) !== "tex") {
      void vscode.window.showInformationMessage(
        "Open a .tex file to generate its labels.",
      );
      return;
    }

    const relPath = vscode.workspace.asRelativePath(editor.document.uri.fsPath);
    // Saying nothing here would look like a bug: the command runs, reports "all
    // up to date", and never writes anything.
    if (!this.scope.includes("labels", relPath)) {
      void vscode.window.showInformationMessage(
        `${relPath} is excluded from label generation by the "latex-project-manager.scope" settings.`,
      );
      return;
    }

    const plan = this.synchronizer.plan(editor.document, true);
    if (isEmptyPlan(plan)) {
      void vscode.window.showInformationMessage(
        `Every heading, figure and table in ${relPath} already has an up-to-date label.`,
      );
      this.labelView.refresh();
      return;
    }

    if (confirm) {
      const { summary, detail } = describePlan(plan, relPath);
      const choice = await vscode.window.showInformationMessage(
        summary,
        { modal: true, detail },
        "Apply",
      );
      if (choice !== "Apply") {
        return;
      }
    }

    const result = await this.synchronizer.applyAll(editor.document);
    this.repaint();
    vscode.window.setStatusBarMessage(
      describeResult(result) ?? "No label changes were needed.",
      5000,
    );
  }

  /**
   * Bring released labels back under auto-sync. `released` is otherwise a
   * one-way door, so that an undo is never second-guessed; only the user can say
   * the earlier "no" no longer applies.
   */
  private async resumeLabelSync(): Promise<void> {
    const released = this.labelStore.byState("released");
    if (released.length === 0) {
      void vscode.window.showInformationMessage(
        "No labels have auto-sync disabled.",
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      released.map((label) => ({
        label: label.name,
        description: label.relPath || undefined,
        detail: label.note,
        name: label.name,
      })),
      { canPickMany: true, title: "Resume automatic label sync for…" },
    );
    if (!picked || picked.length === 0) {
      return;
    }
    for (const item of picked) {
      this.labelStore.adopt(item.name, {
        relPath: item.description ?? "",
        command: "",
        headingText: "",
      });
    }
    this.persistLabelStore();
    this.repaint();
    vscode.window.setStatusBarMessage(
      `Resumed auto-sync for ${picked.length} label(s).`,
      4000,
    );
  }

  // ---- Initial / full scan ----------------------------------------------

  /**
   * Scan the whole workspace once. This is the *only* path that reads every
   * file; all subsequent updates are single-file deltas.
   *
   * `.tex` files are read once and parsed twice: wrapper definitions first,
   * because `\acrofirst` declared in `header.tex` decides how `chapter3.tex` is
   * read, and a single pass would index the chapters before knowing about it.
   */
  private async fullScan(): Promise<void> {
    this.scope = this.readScope();

    const [bibFiles, texFiles] = await Promise.all([
      vscode.workspace.findFiles(BIB_GLOB),
      vscode.workspace.findFiles(TEX_GLOB),
    ]);

    const texts = await Promise.all(
      texFiles.map(async (uri) => ({
        filePath: uri.fsPath,
        text: await this.readText(uri),
      })),
    );

    this.wrappersByFile.clear();
    for (const { filePath, text } of texts) {
      if (text !== undefined) {
        this.noteWrappers(filePath, text);
      }
    }
    this.recomputeUsageCommands();

    await Promise.all(bibFiles.map((uri) => this.reindexBib(uri)));
    for (const { filePath, text } of texts) {
      if (text !== undefined) {
        this.indexTexText(text, filePath);
      }
    }

    // Only a full scan has seen every file, so only a full scan may conclude
    // that a managed label has gone missing.
    this.labelStore.reconcile(this.labels.getDefinedNames(), true);
    this.persistLabelStore();
    this.repaint();
  }

  /**
   * Rescan everything on the next tick.
   *
   * Used when the *interpretation* of every file changes — a new glossary
   * wrapper, or a settings change — rather than the contents of one file.
   * Coalesced, because a burst of keystrokes inside a `\newcommand` body would
   * otherwise queue one workspace scan per character.
   */
  private scheduleRescan(): void {
    if (this.rescanScheduled) {
      return;
    }
    this.rescanScheduled = true;
    setTimeout(() => {
      this.rescanScheduled = false;
      void this.fullScan();
    }, RESCAN_DELAY_MS);
  }

  // ---- Glossary wrapper commands ----------------------------------------

  /** Record the wrappers one file defines. */
  private noteWrappers(filePath: string, text: string): void {
    const detected = this.detectWrappers()
      ? detectGlossaryWrapperCommands(text)
      : [];
    if (detected.length === 0) {
      this.wrappersByFile.delete(filePath);
    } else {
      this.wrappersByFile.set(filePath, detected);
    }
  }

  /**
   * Rebuild the merged usage-command set.
   *
   * @returns True when the set changed, meaning already-indexed files were read
   *          under the wrong assumptions and must be re-read.
   */
  private recomputeUsageCommands(): boolean {
    const merged = new Map<string, number>();
    // Hand-configured commands are applied last so they win: they are the
    // escape hatch for a wrapper detection gets wrong.
    for (const specs of this.wrappersByFile.values()) {
      for (const spec of specs) {
        merged.set(spec.command, spec.keyArgument);
      }
    }
    for (const spec of this.configuredUsageCommands()) {
      merged.set(spec.command, spec.keyArgument);
    }

    const commands = [...merged]
      .map(([command, keyArgument]) => ({ command, keyArgument }))
      .sort((a, b) => a.command.localeCompare(b.command));
    const signature = commands
      .map((spec) => `${spec.command}:${spec.keyArgument}`)
      .join(" ");
    if (signature === this.usageCommandSignature) {
      return false;
    }
    this.usageCommands = commands;
    this.usageCommandSignature = signature;
    return true;
  }

  // ---- Watchers (disk changes: save / create / delete / external) -------

  private createWatchers(): vscode.Disposable[] {
    const bibWatcher = vscode.workspace.createFileSystemWatcher(BIB_GLOB);
    const texWatcher = vscode.workspace.createFileSystemWatcher(TEX_GLOB);

    bibWatcher.onDidCreate((uri) => this.onDiskChange(uri, "bib"));
    bibWatcher.onDidChange((uri) => this.onDiskChange(uri, "bib"));
    bibWatcher.onDidDelete((uri) => this.onDelete(uri, "bib"));

    texWatcher.onDidCreate((uri) => this.onDiskChange(uri, "tex"));
    texWatcher.onDidChange((uri) => this.onDiskChange(uri, "tex"));
    texWatcher.onDidDelete((uri) => this.onDelete(uri, "tex"));

    return [bibWatcher, texWatcher];
  }

  private async onDiskChange(
    uri: vscode.Uri,
    kind: DocumentKind,
  ): Promise<void> {
    if (kind === "bib") {
      await this.reindexBib(uri);
    } else {
      await this.reindexTex(uri);
    }
    this.scheduleRefresh();
  }

  /**
   * Handle a file disappearing. Note what does *not* happen: no label is
   * stripped and no reference rewritten. A deleted file is indistinguishable
   * from a branch switch, and the store's tombstones let it resolve itself if
   * the file returns.
   */
  private onDelete(uri: vscode.Uri, kind: DocumentKind): void {
    this.debouncer.cancel(uri.fsPath);
    this.synchronizer.forget(uri.fsPath);
    if (kind === "bib") {
      this.citations.removeBibFile(uri.fsPath);
    } else {
      this.citations.removeTexFile(uri.fsPath);
      this.glossary.removeFile(uri.fsPath);
      this.labels.removeFile(uri.fsPath);
      // Deleting the file that defined `\acrofirst` changes how every other
      // file must be read, exactly as editing it would.
      if (
        this.wrappersByFile.delete(uri.fsPath) &&
        this.recomputeUsageCommands()
      ) {
        this.scheduleRescan();
      }
    }
    this.scheduleRefresh();
  }

  // ---- Live edits (unsaved keystrokes) ----------------------------------

  private createLiveEditListener(): vscode.Disposable {
    return vscode.workspace.onDidChangeTextDocument((event) => {
      const doc = event.document;
      const kind = documentKind(doc);
      if (!kind || event.contentChanges.length === 0) {
        return;
      }
      if (kind === "tex") {
        this.synchronizer.noteChanges(doc, event.contentChanges);
      }
      // Debounce per file, then re-parse ONLY this document from its live
      // in-memory text — no disk read, no workspace rescan.
      this.debouncer.schedule(doc.uri.fsPath, () => {
        this.indexDocument(doc, kind);
        if (kind === "tex" && this.labelSyncOptions().mode === "onType") {
          void this.syncLabels(doc);
        } else {
          this.repaint();
        }
      });
    });
  }

  private createSaveListener(): vscode.Disposable {
    return vscode.workspace.onDidSaveTextDocument((doc) => {
      if (
        documentKind(doc) !== "tex" ||
        this.labelSyncOptions().mode !== "onSave"
      ) {
        return;
      }
      void this.syncLabels(doc);
    });
  }

  /** Run an automatic label pass and report what it did. */
  private async syncLabels(document: vscode.TextDocument): Promise<void> {
    const result = await this.synchronizer.sync(document);
    this.repaint();
    const message = describeResult(result);
    if (message) {
      // Non-modal: the edit is already in the buffer and undoable in one step,
      // so a dialog would be noise. The status bar records what happened for
      // anyone who looks up mid-sentence and wonders.
      vscode.window.setStatusBarMessage(message, 6000);
    }
  }

  /**
   * React to a settings change.
   *
   * Most settings only affect presentation, so a repaint is enough. The ones in
   * {@link RESCAN_SETTINGS} change how files are *parsed*, and a repaint would
   * just redraw stale index contents — those need the workspace read again.
   */
  private createConfigListener(): vscode.Disposable {
    return vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(CONFIG_SECTION)) {
        return;
      }
      if (
        RESCAN_SETTINGS.some((setting) =>
          event.affectsConfiguration(`${CONFIG_SECTION}.${setting}`),
        )
      ) {
        this.scheduleRescan();
        return;
      }
      this.repaint();
    });
  }

  // ---- Single-file reindex ----------------------------------------------

  private async reindexBib(uri: vscode.Uri): Promise<void> {
    const text = await this.readText(uri);
    if (text !== undefined) {
      this.citations.updateBibFile(uri.fsPath, parseBib(text, uri.fsPath));
    }
  }

  private async reindexTex(uri: vscode.Uri): Promise<void> {
    const text = await this.readText(uri);
    if (text !== undefined) {
      this.indexTexTextTrackingWrappers(text, uri.fsPath);
    }
  }

  private indexDocument(doc: vscode.TextDocument, kind: DocumentKind): void {
    if (kind === "bib") {
      this.citations.updateBibFile(
        doc.uri.fsPath,
        parseBib(doc.getText(), doc.uri.fsPath),
      );
    } else {
      this.indexTexTextTrackingWrappers(doc.getText(), doc.uri.fsPath);
    }
  }

  /**
   * Run all three `.tex` parsers over one text — "one read, three indexes".
   *
   * Scope decides what a file *contributes*, never what is known about it.
   * Glossary declarations and every `\label` / `\ref` are indexed from an
   * out-of-scope file just the same, because suppressing those would turn a
   * working document's cross-references into phantom errors. What an excluded
   * file loses is its citations, its glossary usages and its labellable targets.
   */
  private indexTexText(text: string, filePath: string): void {
    const relPath = vscode.workspace.asRelativePath(filePath);

    this.citations.updateTexFile(
      filePath,
      this.scope.includes("citations", relPath) ? parseTex(text, filePath) : [],
    );

    this.glossary.updateDefinitions(
      filePath,
      parseGlossaryDefinitions(text, filePath),
    );
    this.glossary.updateUsages(
      filePath,
      this.scope.includes("glossary", relPath)
        ? parseGlossaryUsages(text, filePath, this.usageCommands)
        : [],
    );

    const parsed = parseLabels(text, filePath);
    this.labels.updateFile(
      filePath,
      this.scope.includes("labels", relPath)
        ? parsed
        : { ...parsed, targets: [] },
    );
  }

  /**
   * Index one file and, if its wrapper definitions changed the merged set,
   * rescan the workspace so every other file is re-read with them.
   */
  private indexTexTextTrackingWrappers(text: string, filePath: string): void {
    this.noteWrappers(filePath, text);
    if (this.recomputeUsageCommands()) {
      this.scheduleRescan();
    }
    this.indexTexText(text, filePath);
  }

  private async readText(uri: vscode.Uri): Promise<string | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      return Buffer.from(bytes).toString("utf8");
    } catch {
      // File vanished between discovery and read; safe to ignore.
      return undefined;
    }
  }

  // ---- Refresh ----------------------------------------------------------

  /** Repaint both views, the status button, and both diagnostic collections. */
  private repaint(): void {
    this.citationView.refresh();
    this.glossaryView.refresh();
    this.labelView.refresh();
    const config = this.config();
    refreshLabelDiagnostics(
      this.labelDiagnostics,
      this.labels,
      this.labelStore,
      {
        enabled: config.get<boolean>("labels.diagnostics", true),
        lint: this.labelLintSettings(),
        reportsIn: (filePath) =>
          this.scope.includes(
            "labels",
            vscode.workspace.asRelativePath(filePath),
          ),
      },
    );
    refreshGlossaryDiagnostics(
      this.glossaryDiagnostics,
      this.glossary,
      config.get<boolean>("glossary.diagnostics", true),
    );
  }

  // Batch bursts of watcher events (e.g. a multi-file save) into one repaint
  // on the next microtask.
  private scheduleRefresh(): void {
    if (this.refreshScheduled) {
      return;
    }
    this.refreshScheduled = true;
    queueMicrotask(() => {
      this.refreshScheduled = false;
      this.repaint();
    });
  }

  private persistLabelStore(): void {
    if (this.labelStore.takeDirty()) {
      void this.context.workspaceState.update(
        MANAGED_LABELS_KEY,
        this.labelStore.toSnapshot(),
      );
    }
  }
}

/**
 * Classify a document, or return `undefined` if it is none of our business.
 *
 * The workspace-folder check keeps live edits scoped the same way `findFiles`
 * and the watchers already are. Without it a `.tex` file opened from outside the
 * workspace would be indexed on its first keystroke, never re-checked by a full
 * scan, and never removed — making counts depend on which stray files are open.
 */
function documentKind(doc: vscode.TextDocument): DocumentKind | undefined {
  if (
    doc.uri.scheme !== "file" ||
    !vscode.workspace.getWorkspaceFolder(doc.uri)
  ) {
    return undefined;
  }
  if (doc.languageId === "bibtex" || doc.fileName.endsWith(".bib")) {
    return "bib";
  }
  if (doc.languageId === "latex" || doc.fileName.endsWith(".tex")) {
    return "tex";
  }
  return undefined;
}

/**
 * Read `glossary.extraUsageCommands` into specs.
 *
 * Two shapes are accepted, because the common case deserves the short form:
 * `"acrofirst"` means "the key is the first mandatory argument", and
 * `{ "command": "myterm", "keyArgument": 2 }` covers a wrapper that puts it
 * elsewhere. A leading backslash is tolerated — it is what people type.
 * Anything unrecognised is dropped rather than throwing: a typo in settings must
 * not take the extension down with it.
 */
export function readUsageCommands(
  value: readonly unknown[] | undefined,
): GlossaryUsageCommand[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const specs: GlossaryUsageCommand[] = [];
  for (const item of value) {
    const raw =
      typeof item === "string"
        ? { command: item, keyArgument: 1 }
        : isRecord(item) && typeof item.command === "string"
          ? { command: item.command, keyArgument: item.keyArgument }
          : undefined;
    if (!raw) {
      continue;
    }

    const command = raw.command.trim().replace(/^\\+/, "");
    const keyArgument =
      typeof raw.keyArgument === "number" ? Math.trunc(raw.keyArgument) : 1;
    if (/^[A-Za-z@]+$/.test(command) && keyArgument >= 1 && keyArgument <= 9) {
      specs.push({ command, keyArgument });
    }
  }
  return specs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Read a string list, dropping blanks so a stray empty entry cannot match. */
export function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (item): item is string =>
        typeof item === "string" && item.trim().length > 0,
    )
    .map((g) => g.trim());
}

/**
 * Read one feature's scope override.
 *
 * Absent keys mean "inherit", which is the point of the override being an
 * object rather than a pair of settings: a feature can narrow `exclude` without
 * having to restate the shared `include`.
 */
export function readScopeOverride(value: unknown): ScopeOverride | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const override: { include?: string[]; exclude?: string[] } = {};
  if (Array.isArray(value.include)) {
    override.include = readStringList(value.include);
  }
  if (Array.isArray(value.exclude)) {
    override.exclude = readStringList(value.exclude);
  }
  return override.include || override.exclude ? override : undefined;
}

/** Keep a user-supplied slug cap inside a sane range; `0` means "no cap". */
function clampLength(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return 60;
  }
  return value === 0 ? 0 : Math.min(Math.max(Math.trunc(value), 8), 200);
}

function readMode(value: string | undefined): LabelSyncMode {
  return value === "onSave" || value === "manual" || value === "off"
    ? value
    : "onType";
}

function readStrictness(value: string | undefined): LabelStrictness {
  return value === "off" || value === "lenient" || value === "strict"
    ? value
    : "standard";
}

/**
 * Map the severity setting onto VS Code's enum.
 *
 * Warning by default rather than error: a naming convention is a house style,
 * and painting a document that compiles perfectly red would overstate it.
 */
function readSeverity(value: string | undefined): vscode.DiagnosticSeverity {
  switch (value) {
    case "error":
      return vscode.DiagnosticSeverity.Error;
    case "information":
      return vscode.DiagnosticSeverity.Information;
    case "hint":
      return vscode.DiagnosticSeverity.Hint;
    default:
      return vscode.DiagnosticSeverity.Warning;
  }
}

/**
 * Overlay user-configured prefixes on the defaults. Only known commands and
 * environments are read, so a typo in settings cannot introduce a prefix for
 * something the parser never produces.
 */
function mergePrefixes(
  configured: Record<string, string>,
): Record<string, string> {
  const prefixes: Record<string, string> = { ...DEFAULT_LABEL_PREFIXES };
  for (const command of LABELLABLE_COMMANDS) {
    const value = configured[command];
    if (typeof value === "string" && value.trim().length > 0) {
      prefixes[command] = value.trim().replace(/:+$/, "");
    }
  }
  return prefixes;
}
