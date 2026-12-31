import * as assert from "assert";
import * as os from "os";
import * as path from "path";
import * as fs from "fs/promises";
import * as vscode from "vscode";
import { LabelIndex } from "../model/labelIndex.js";
import { parseLabels } from "../parsers/labelParser.js";
import { ManagedLabelStore } from "../features/labels/managedLabelStore.js";
import {
  DEFAULT_PLAN_OPTIONS,
  isEmptyPlan,
} from "../features/labels/labelPlanner.js";
import {
  LabelSynchronizer,
  describePlan,
  describeResult,
  type LabelSyncOptions,
} from "../features/labels/labelSynchronizer.js";

// Integration tests for the synchronizer against real TextDocuments, covering
// the parts the pure planner cannot: applying a WorkspaceEdit, rewriting
// references in a second file, and detecting that the user undid a rename.

const OPTIONS: LabelSyncOptions = {
  ...DEFAULT_PLAN_OPTIONS,
  mode: "onType",
  syncReferences: true,
};

suite("features/labels/labelSynchronizer (integration)", () => {
  let dir: string;

  suiteSetup(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "lpm-"));
  });

  suiteTeardown(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // Best-effort temp cleanup: Windows may briefly hold a lock after the
    // editor closes, and failing to remove a temp dir must not fail the suite.
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch {
      /* ignore transient EBUSY on Windows */
    }
  });

  /** A fresh, isolated harness with its own files, index and store. */
  async function harness(files: Record<string, string>): Promise<{
    index: LabelIndex;
    store: ManagedLabelStore;
    sync: LabelSynchronizer;
    open: (name: string) => Promise<vscode.TextDocument>;
    text: (name: string) => Promise<string>;
    options: { current: LabelSyncOptions };
  }> {
    const scope = await fs.mkdtemp(path.join(dir, "case-"));
    const index = new LabelIndex();
    const store = new ManagedLabelStore();
    const options = { current: OPTIONS };

    const open = (name: string): Thenable<vscode.TextDocument> =>
      vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(scope, name)),
      );

    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(path.join(scope, name), content, "utf8");
      // Index under the *document's* path, not the Node one: VS Code
      // normalises the Windows drive letter to lower case, and a mismatched
      // key would silently make every lookup miss.
      const document = await open(name);
      index.updateFile(
        document.uri.fsPath,
        parseLabels(content, document.uri.fsPath),
      );
    }

    const sync = new LabelSynchronizer(
      index,
      store,
      () => options.current,
      () => {
        /* persistence is exercised by the store's own suite */
      },
    );

    const text = async (name: string): Promise<string> =>
      (await open(name)).getText();

    return {
      index,
      store,
      sync,
      open: (name) => Promise.resolve(open(name)),
      text,
      options,
    };
  }

  /** Mark every line of a document as touched, as typing in it would. */
  function touchAll(sync: LabelSynchronizer, doc: vscode.TextDocument): void {
    sync.noteChanges(doc, [
      {
        range: new vscode.Range(0, 0, doc.lineCount, 0),
        rangeOffset: 0,
        rangeLength: 0,
        text: doc.getText(),
      },
    ]);
  }

  const doc = (...lines: string[]): string => lines.join("\n");

  /** Poll until a document reaches `expected`, so async workbench edits settle. */
  async function waitForText(
    document: vscode.TextDocument,
    expected: string,
    timeoutMs = 3000,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && document.getText() !== expected) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  suite("generation", () => {
    test("inserts a label on the line below the heading", async () => {
      const h = await harness({
        "main.tex": doc(String.raw`\section{Über den Bären}`, ""),
      });
      const document = await h.open("main.tex");
      touchAll(h.sync, document);

      const result = await h.sync.sync(document);
      assert.deepStrictEqual(result.inserted, ["sec:ueber-den-baeren"]);
      assert.strictEqual(
        document.getText(),
        doc(
          String.raw`\section{Über den Bären}`,
          String.raw`\label{sec:ueber-den-baeren}`,
          "",
        ),
      );
      assert.strictEqual(h.store.isManaged("sec:ueber-den-baeren"), true);
    });

    test("applyAll labels a whole file regardless of touched lines", async () => {
      const h = await harness({
        "main.tex": doc(
          String.raw`\chapter{Methods}`,
          "Prose.",
          String.raw`\section{Setup}`,
          "",
        ),
      });
      const document = await h.open("main.tex");

      const result = await h.sync.applyAll(document);
      assert.deepStrictEqual(result.inserted, ["chap:methods", "sec:setup"]);
      assert.strictEqual(
        document.getText(),
        doc(
          String.raw`\chapter{Methods}`,
          String.raw`\label{chap:methods}`,
          "Prose.",
          String.raw`\section{Setup}`,
          String.raw`\label{sec:setup}`,
          "",
        ),
      );
    });

    test("an automatic pass leaves untouched headings alone", async () => {
      const h = await harness({
        "main.tex": doc(String.raw`\section{Intro}`, ""),
      });
      const document = await h.open("main.tex");
      // No noteChanges call: nothing was touched.
      const result = await h.sync.sync(document);
      assert.deepStrictEqual(result.inserted, []);
      assert.strictEqual(
        document.getText(),
        doc(String.raw`\section{Intro}`, ""),
      );
    });

    test('mode "off" disables automatic passes but not the explicit command', async () => {
      const h = await harness({
        "main.tex": doc(String.raw`\section{Intro}`, ""),
      });
      const document = await h.open("main.tex");
      h.options.current = { ...OPTIONS, mode: "off" };
      touchAll(h.sync, document);

      assert.deepStrictEqual((await h.sync.sync(document)).inserted, []);
      assert.deepStrictEqual((await h.sync.applyAll(document)).inserted, [
        "sec:intro",
      ]);
    });

    test("labels a figure after the file it includes", async () => {
      const h = await harness({
        "main.tex": doc(
          String.raw`\begin{figure}`,
          String.raw`  \includegraphics[width=\textwidth]{figures/test-architecture.pdf}`,
          String.raw`  \caption{An overview of the system}`,
          String.raw`\end{figure}`,
          "",
        ),
      });
      const document = await h.open("main.tex");

      const result = await h.sync.applyAll(document);
      assert.deepStrictEqual(result.inserted, ["fig:test-architecture"]);
      // The label lands under the caption (LaTeX numbers a float there) and
      // keeps the caption's indentation.
      assert.strictEqual(
        document.getText(),
        doc(
          String.raw`\begin{figure}`,
          String.raw`  \includegraphics[width=\textwidth]{figures/test-architecture.pdf}`,
          String.raw`  \caption{An overview of the system}`,
          String.raw`  \label{fig:test-architecture}`,
          String.raw`\end{figure}`,
          "",
        ),
      );
    });
  });

  suite("malformed and hostile input", () => {
    test("an emptied \\label{} is filled in place, not duplicated", async () => {
      // The exact regression: clearing a generated label's name and pressing
      // Apply used to leave BOTH a regenerated label and the empty one.
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{Introduction}`,
          String.raw`\label{}`,
          "",
        ),
      });
      const document = await h.open("main.tex");

      const result = await h.sync.applyAll(document);
      assert.deepStrictEqual(result.inserted, ["sec:introduction"]);
      assert.strictEqual(
        document.getText(),
        doc(
          String.raw`\section{Introduction}`,
          String.raw`\label{sec:introduction}`,
          "",
        ),
      );
      // Exactly one label in the file.
      assert.strictEqual(document.getText().match(/\\label/g)?.length, 1);
    });

    test("applying twice in a row is a no-op the second time", async () => {
      const h = await harness({
        "main.tex": doc(String.raw`\section{Intro}`, ""),
      });
      const document = await h.open("main.tex");

      await h.sync.applyAll(document);
      const afterFirst = document.getText();
      const second = await h.sync.applyAll(document);

      assert.deepStrictEqual([second.inserted, second.renamed], [[], []]);
      assert.strictEqual(document.getText(), afterFirst, "idempotent");
    });

    test("a CRLF document keeps its line endings", async () => {
      const h = await harness({ "main.tex": "\\section{Intro}\r\nbody\r\n" });
      const document = await h.open("main.tex");

      await h.sync.applyAll(document);
      assert.strictEqual(
        document.getText(),
        "\\section{Intro}\r\n\\label{sec:intro}\r\nbody\r\n",
      );
      assert.ok(
        !/[^\r]\n/.test(document.getText()),
        "no lone LF was introduced",
      );
    });

    test("a heading with no sluggable text still gets a usable label", async () => {
      const h = await harness({
        "main.tex": doc(String.raw`\section{$\star$}`, ""),
      });
      const document = await h.open("main.tex");

      assert.deepStrictEqual((await h.sync.applyAll(document)).inserted, [
        "sec:untitled",
      ]);
    });

    test("unterminated commands are skipped rather than corrupting the file", async () => {
      const source = doc(
        String.raw`\section{unterminated`,
        String.raw`\label{also-unterminated`,
        String.raw`\begin{figure}`,
        "",
      );
      const h = await harness({ "main.tex": source });
      const document = await h.open("main.tex");

      const result = await h.sync.applyAll(document);
      assert.deepStrictEqual(result.inserted, []);
      assert.strictEqual(document.getText(), source, "file untouched");
    });

    test("an empty file and a comment-only file produce nothing", async () => {
      for (const [name, source] of [
        ["empty.tex", ""],
        ["comments.tex", doc("% \\section{Hidden}", "% \\label{}", "")],
      ] as const) {
        const h = await harness({ [name]: source });
        const document = await h.open(name);
        assert.deepStrictEqual(
          (await h.sync.applyAll(document)).inserted,
          [],
          name,
        );
        assert.strictEqual(document.getText(), source, name);
      }
    });

    test("a hand-written label is never renamed, however stale", async () => {
      const source = doc(
        String.raw`\section{Completely Different Now}`,
        String.raw`\label{my-own}`,
        "",
      );
      const h = await harness({ "main.tex": source });
      const document = await h.open("main.tex");

      const result = await h.sync.applyAll(document);
      assert.deepStrictEqual([result.inserted, result.renamed], [[], []]);
      assert.strictEqual(document.getText(), source);
    });

    test("a duplicated generated label pauses its rename instead of repointing half the refs", async () => {
      const source = doc(
        String.raw`\section{New Title}`,
        String.raw`\label{sec:old}`,
        String.raw`\label{sec:old}`,
        String.raw`See \ref{sec:old}.`,
        "",
      );
      const h = await harness({ "main.tex": source });
      h.store.adopt("sec:old", {
        relPath: "main.tex",
        command: "section",
        headingText: "Old",
      });
      const document = await h.open("main.tex");

      assert.deepStrictEqual((await h.sync.applyAll(document)).renamed, []);
      assert.strictEqual(document.getText(), source);
    });

    test("two identically titled headings get distinct labels in one pass", async () => {
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{Intro}`,
          String.raw`\section{Intro}`,
          "",
        ),
      });
      const document = await h.open("main.tex");

      assert.deepStrictEqual((await h.sync.applyAll(document)).inserted, [
        "sec:intro",
        "sec:intro-2",
      ]);
      assert.strictEqual(
        document.getText(),
        doc(
          String.raw`\section{Intro}`,
          String.raw`\label{sec:intro}`,
          String.raw`\section{Intro}`,
          String.raw`\label{sec:intro-2}`,
          "",
        ),
      );
    });

    test("a file with no trailing newline is handled", async () => {
      // With no newline to infer from, VS Code falls back to the platform
      // default EOL, so the assertion follows the document rather than
      // hard-coding one.
      const h = await harness({ "main.tex": String.raw`\section{Intro}` });
      const document = await h.open("main.tex");

      await h.sync.applyAll(document);
      const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
      assert.strictEqual(
        document.getText(),
        `\\section{Intro}${eol}\\label{sec:intro}`,
      );
    });
  });

  suite("manual mode", () => {
    const MANUAL: LabelSyncOptions = { ...OPTIONS, mode: "manual" };

    test("writes nothing automatically, but reports what is pending", async () => {
      const h = await harness({
        "main.tex": doc(String.raw`\section{Intro}`, ""),
      });
      const document = await h.open("main.tex");
      h.options.current = MANUAL;
      touchAll(h.sync, document);

      const before = document.getText();
      assert.deepStrictEqual(
        (await h.sync.sync(document)).inserted,
        [],
        "no automatic write",
      );
      assert.strictEqual(document.getText(), before, "document untouched");

      const pending = h.sync.plan(document, true);
      assert.deepStrictEqual(
        pending.insertions.map((i) => i.name),
        ["sec:intro"],
      );
      assert.strictEqual(
        document.getText(),
        before,
        "planning does not write either",
      );
    });

    test("applyAll then writes exactly what was previewed", async () => {
      const h = await harness({
        "main.tex": doc(String.raw`\section{Intro}`, ""),
      });
      const document = await h.open("main.tex");
      h.options.current = MANUAL;

      const previewed = h.sync
        .plan(document, true)
        .insertions.map((i) => i.name);
      const result = await h.sync.applyAll(document);
      assert.deepStrictEqual(result.inserted, previewed);
      assert.strictEqual(
        document.getText(),
        doc(String.raw`\section{Intro}`, String.raw`\label{sec:intro}`, ""),
      );
    });

    test("a pending rename is previewed with its reference count", async () => {
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{New Title}`,
          String.raw`\label{sec:old}`,
          String.raw`See \ref{sec:old}.`,
          "",
        ),
      });
      h.store.adopt("sec:old", {
        relPath: "main.tex",
        command: "section",
        headingText: "Old",
      });
      const document = await h.open("main.tex");
      h.options.current = MANUAL;

      const plan = h.sync.plan(document, true);
      assert.deepStrictEqual(
        plan.renames.map((r) => [r.from, r.to, r.references.length]),
        [["sec:old", "sec:new-title", 1]],
      );
      const { summary, detail } = describePlan(plan, "chapters/main.tex");
      assert.ok(summary.includes("rename 1 label"));
      assert.ok(
        summary.includes("chapters/main.tex"),
        "the dialog names the file being changed",
      );
      assert.ok(detail.includes("sec:old"));
      assert.ok(detail.includes("sec:new-title"));
    });

    test("nothing is pending once everything is in sync", async () => {
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{Intro}`,
          String.raw`\label{sec:intro}`,
          "",
        ),
      });
      h.store.adopt("sec:intro", {
        relPath: "main.tex",
        command: "section",
        headingText: "Intro",
      });
      const document = await h.open("main.tex");
      h.options.current = MANUAL;

      assert.strictEqual(isEmptyPlan(h.sync.plan(document, true)), true);
    });
  });

  suite("renaming", () => {
    test("renames the label and every reference across the workspace", async () => {
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{New Title}`,
          String.raw`\label{sec:old}`,
          String.raw`See \ref{sec:old}.`,
          "",
        ),
        "other.tex": doc(
          String.raw`Also \cref{sec:old} and \autoref{sec:old}.`,
          "",
        ),
      });
      h.store.adopt("sec:old", {
        relPath: "main.tex",
        command: "section",
        headingText: "Old",
      });
      const document = await h.open("main.tex");

      const result = await h.sync.sync(document);
      assert.deepStrictEqual(
        result.renamed.map((r) => [r.from, r.to, r.references, r.files]),
        [["sec:old", "sec:new-title", 3, 2]],
      );

      assert.strictEqual(
        document.getText(),
        doc(
          String.raw`\section{New Title}`,
          String.raw`\label{sec:new-title}`,
          String.raw`See \ref{sec:new-title}.`,
          "",
        ),
      );
      assert.strictEqual(
        await h.text("other.tex"),
        doc(
          String.raw`Also \cref{sec:new-title} and \autoref{sec:new-title}.`,
          "",
        ),
      );
      assert.strictEqual(h.store.isManaged("sec:new-title"), true);
      assert.strictEqual(h.store.get("sec:old"), undefined);
    });

    test("the whole rename is a single undo step", async () => {
      // Applied as one WorkspaceEdit, so Ctrl+Z reverses the label and every
      // reference together — exactly like VS Code's own F2 rename. Anything
      // less would leave no way back to a consistent state.
      const before = doc(
        String.raw`\section{New}`,
        String.raw`\label{sec:old}`,
        String.raw`See \ref{sec:old}.`,
        "",
      );
      const h = await harness({ "main.tex": before });
      h.store.adopt("sec:old", {
        relPath: "main.tex",
        command: "section",
        headingText: "Old",
      });
      const document = await h.open("main.tex");
      await vscode.window.showTextDocument(document);

      await h.sync.sync(document);
      assert.ok(document.getText().includes("sec:new"), "rename applied");
      assert.ok(
        !document.getText().includes("sec:old"),
        "label and reference both moved",
      );

      // `undo` resolves before the workbench has necessarily applied it.
      await vscode.commands.executeCommand("undo");
      await waitForText(document, before);
      assert.strictEqual(
        document.getText(),
        before,
        "one undo restores the label AND the reference",
      );
    });

    test("does not touch a hand-written label", async () => {
      const source = doc(
        String.raw`\section{New Title}`,
        String.raw`\label{my-own-label}`,
        "",
      );
      const h = await harness({ "main.tex": source });
      const document = await h.open("main.tex");
      touchAll(h.sync, document);

      const result = await h.sync.sync(document);
      assert.deepStrictEqual([result.inserted, result.renamed], [[], []]);
      assert.strictEqual(document.getText(), source);
    });

    test("renames only the label when reference syncing is off", async () => {
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{New}`,
          String.raw`\label{sec:old}`,
          String.raw`See \ref{sec:old}.`,
          "",
        ),
      });
      h.store.adopt("sec:old", {
        relPath: "main.tex",
        command: "section",
        headingText: "Old",
      });
      h.options.current = { ...OPTIONS, syncReferences: false };
      const document = await h.open("main.tex");

      await h.sync.sync(document);
      assert.strictEqual(
        document.getText(),
        doc(
          String.raw`\section{New}`,
          String.raw`\label{sec:new}`,
          String.raw`See \ref{sec:old}.`,
          "",
        ),
        "the stale reference is left for the diagnostic to report",
      );
    });
  });

  suite("undo detection", () => {
    test("an undone rename releases the label instead of fighting the user", async () => {
      // Without this the feature loops: the undo is itself a document change,
      // which triggers a pass, which re-plans the identical rename.
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{New Title}`,
          String.raw`\label{sec:old}`,
          "",
        ),
      });
      h.store.adopt("sec:old", {
        relPath: "main.tex",
        command: "section",
        headingText: "Old",
      });
      const document = await h.open("main.tex");

      const first = await h.sync.sync(document);
      assert.deepStrictEqual(
        first.renamed.map((r) => r.to),
        ["sec:new-title"],
      );

      // Simulate the user undoing: the label goes back to its old name while
      // the heading keeps the new text, so the same rename is proposed again.
      const edit = new vscode.WorkspaceEdit();
      const offset = document.getText().indexOf("sec:new-title");
      edit.replace(
        document.uri,
        new vscode.Range(
          document.positionAt(offset),
          document.positionAt(offset + "sec:new-title".length),
        ),
        "sec:old",
      );
      assert.ok(await vscode.workspace.applyEdit(edit));
      h.store.rename("sec:new-title", "sec:old", "New Title");

      const second = await h.sync.sync(document);
      assert.deepStrictEqual(
        second.renamed,
        [],
        "the rename must not be re-applied",
      );
      assert.deepStrictEqual(second.released, ["sec:old"]);
      assert.strictEqual(h.store.isReleased("sec:old"), true);
      assert.ok(
        document.getText().includes("sec:old"),
        "the user's version stands",
      );

      // And it stays released on every later pass.
      assert.deepStrictEqual((await h.sync.sync(document)).renamed, []);
    });

    test("retitling a heading back to its old wording is NOT treated as an undo", async () => {
      // That produces the reversed pair, which is a different rename.
      const h = await harness({
        "main.tex": doc(
          String.raw`\section{Beta}`,
          String.raw`\label{sec:alpha}`,
          "",
        ),
      });
      h.store.adopt("sec:alpha", {
        relPath: "main.tex",
        command: "section",
        headingText: "Alpha",
      });
      const document = await h.open("main.tex");

      assert.deepStrictEqual(
        (await h.sync.sync(document)).renamed.map((r) => r.to),
        ["sec:beta"],
      );

      // The user edits the heading text back to "Alpha".
      const edit = new vscode.WorkspaceEdit();
      const offset = document.getText().indexOf("Beta");
      edit.replace(
        document.uri,
        new vscode.Range(
          document.positionAt(offset),
          document.positionAt(offset + 4),
        ),
        "Alpha",
      );
      assert.ok(await vscode.workspace.applyEdit(edit));

      const second = await h.sync.sync(document);
      assert.deepStrictEqual(
        second.renamed.map((r) => [r.from, r.to]),
        [["sec:beta", "sec:alpha"]],
      );
      assert.deepStrictEqual(second.released, []);
    });
  });

  suite("describeResult", () => {
    test("summarises insertions, renames and releases", () => {
      assert.strictEqual(
        describeResult({ inserted: [], renamed: [], released: [] }),
        undefined,
      );
      assert.strictEqual(
        describeResult({ inserted: ["sec:a"], renamed: [], released: [] }),
        "Wrote \\label{sec:a}",
      );
      assert.strictEqual(
        describeResult({ inserted: ["a", "b"], renamed: [], released: [] }),
        "Wrote 2 labels",
      );
      assert.ok(
        describeResult({
          inserted: [],
          renamed: [{ from: "sec:a", to: "sec:b", references: 7, files: 3 }],
          released: [],
        })?.includes("7 references in 3 files"),
      );
      assert.ok(
        describeResult({
          inserted: [],
          renamed: [],
          released: ["sec:a"],
        })?.includes("rename undone"),
      );
    });
  });
});
