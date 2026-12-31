import * as assert from "assert";
import * as vscode from "vscode";
import type { LatexProjectApi } from "../extension.js";
import { activateExtension, closeAllEditors, waitFor } from "./helpers.js";

/**
 * End-to-end test of the whole LatexProjectManager pipeline against a real
 * workspace (src/test/fixtures, opened via .vscode-test.mjs `workspaceFolder`):
 *
 *   findFiles -> three parsers over one read -> three indexes
 *             -> debounced live edits -> delta merge
 *
 * Edits are applied in-memory only (never saved), so the committed fixture
 * files on disk are left untouched.
 */
suite("LatexProjectManager end-to-end (real workspace)", () => {
  let api: LatexProjectApi;
  let mainTex: vscode.Uri;

  suiteSetup(async () => {
    api = await activateExtension();
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "fixtures workspace folder should be open");
    mainTex = vscode.Uri.joinPath(folder.uri, "main.tex");
  });

  suiteTeardown(closeAllEditors);

  test("the initial scan indexes .bib entries and counts citations from .tex", async () => {
    // main.tex cites knuth1984 via \textcite, \cite and \cites (3 total) and
    // lamport1994 via \parencite and \cites (2 total); its \cite{unused2000}
    // is inside a comment and must NOT be counted.
    await waitFor(
      () =>
        api.citations.getCount("knuth1984") === 3 &&
        api.citations.getCount("lamport1994") === 2,
      "initial citation scan",
    );

    assert.strictEqual(
      api.citations.getCount("unused2000"),
      0,
      "commented citation must be ignored",
    );
    assert.deepStrictEqual(
      api.citations.getUndefinedKeys(),
      [],
      "every cited key is declared",
    );

    const keys = api.citations.getEntriesWithCounts().map((e) => e.entry.key);
    assert.ok(
      keys.includes("unused2000"),
      "declared-but-unused entry should still appear",
    );

    assert.deepStrictEqual(api.citations.getStats(), {
      totalSources: 3,
      usedSources: 2,
      unusedSources: 1,
      totalCitations: 5,
      undefinedKeys: 0,
    });
  });

  test("the same scan populates the glossary index from the same files", async () => {
    // This is the payoff of one manager: glossary.tex and main.tex were read
    // once each, and fed the citation, glossary and label indexes together.
    await waitFor(() => api.glossary.hasGlossary(), "initial glossary scan");

    const stats = api.glossary.getStats();
    assert.strictEqual(stats.totalEntries, 3, "api, matrix, algorithm");
    assert.strictEqual(
      api.glossary.getCount("api"),
      3,
      "\\gls, \\glspl and \\acrlong",
    );
    assert.strictEqual(api.glossary.getCount("matrix"), 1);
    assert.strictEqual(
      api.glossary.getCount("algorithm"),
      0,
      "declared but never used",
    );
    assert.deepStrictEqual(api.glossary.getUndefinedKeys(), []);

    assert.strictEqual(api.glossary.getEntry("api")?.short, "API");
    assert.strictEqual(
      api.glossary.getEntry("api")?.long,
      "Application Programming Interface",
    );
  });

  test("the same scan populates the label index with headings and floats", async () => {
    await waitFor(
      () => api.labels.isDefined("sec:introduction"),
      "initial label scan",
    );
    assert.strictEqual(
      api.labels.getReferences("sec:introduction").length,
      1,
      "one \\cref",
    );
    assert.deepStrictEqual(api.labels.getDanglingReferences().length, 0);
    assert.deepStrictEqual(api.labels.getDuplicateNames(), []);

    const targets = api.labels.getTargets(mainTex.fsPath);
    assert.deepStrictEqual(
      targets.map((t) => [t.kind, t.command, t.label?.name]),
      [
        ["heading", "section", "sec:introduction"],
        ["float", "figure", "fig:test-architecture"],
      ],
    );
    // The figure's label came from the file it includes, not from its caption.
    assert.strictEqual(targets[1].includeName, "test-architecture");
  });

  test("live (unsaved) edits flow through debounce into every index as a delta", async () => {
    const doc = await vscode.workspace.openTextDocument(mainTex);
    await vscode.window.showTextDocument(doc);

    // Use the previously-unused bib key, cite a brand-new undeclared key, use
    // an undeclared glossary key, and add a dangling reference — in memory only.
    const edit = new vscode.WorkspaceEdit();
    edit.insert(
      mainTex,
      new vscode.Position(0, 0),
      "\\cite{unused2000}\\cite{brandNewKey}\\gls{ghostTerm}\\ref{sec:nowhere}\n",
    );
    assert.ok(await vscode.workspace.applyEdit(edit), "edit should apply");

    await waitFor(
      () =>
        api.citations.getCount("unused2000") === 1 &&
        api.citations.getUndefinedKeys().includes("brandNewKey") &&
        api.glossary.getUndefinedKeys().includes("ghostTerm") &&
        api.labels.getReferences("sec:nowhere").length === 1,
      "delta merge into all three indexes",
    );

    // The originally-counted citations are unchanged by the single-file delta.
    assert.strictEqual(api.citations.getCount("knuth1984"), 3);
    assert.strictEqual(api.citations.getCount("lamport1994"), 2);
    // As is the glossary declaration file, which was not edited.
    assert.strictEqual(api.glossary.getCount("api"), 3);

    const stats = api.citations.getStats();
    assert.deepStrictEqual(
      [stats.usedSources, stats.unusedSources, stats.undefinedKeys],
      [3, 0, 1],
    );

    // The new reference points at nothing, and has no tombstone behind it.
    const dangling = api.labels.getDanglingReferences(
      api.labelStore.tombstones(),
    );
    assert.deepStrictEqual(
      dangling.map((d) => [d.reference.name, d.recoverable]),
      [["sec:nowhere", false]],
    );
  });
});
