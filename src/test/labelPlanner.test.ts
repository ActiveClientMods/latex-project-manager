import * as assert from "assert";
import { parseLabels } from "../parsers/labelParser.js";
import { LabelIndex } from "../model/labelIndex.js";
import { ManagedLabelStore } from "../features/labels/managedLabelStore.js";
import {
  DEFAULT_PLAN_OPTIONS,
  desiredLabelName,
  planLabels,
  type LabelPlan,
  type LabelPlanOptions,
} from "../features/labels/labelPlanner.js";

// The planner is the whole decision layer for the label feature, so this suite
// carries the lifecycle cases: what happens when a heading is retitled, deleted,
// commented out, restored, duplicated, or hand-edited.

const MAIN = "/ws/main.tex";
const OTHER = "/ws/other.tex";

const doc = (...lines: string[]): string => lines.join("\n");

/** A world of one or more files, ready to plan against. */
function world(files: Record<string, string>): {
  index: LabelIndex;
  store: ManagedLabelStore;
} {
  const index = new LabelIndex();
  for (const [path, text] of Object.entries(files)) {
    index.updateFile(path, parseLabels(text, path));
  }
  return { index, store: new ManagedLabelStore() };
}

function plan(
  index: LabelIndex,
  store: ManagedLabelStore,
  filePath = MAIN,
  overrides: {
    touchedLines?: ReadonlySet<number>;
    options?: Partial<LabelPlanOptions>;
  } = {},
): LabelPlan {
  return planLabels({
    filePath,
    relPath: filePath,
    slice: index.getFile(filePath),
    definedNames: index.getDefinedNames(),
    definitionCount: (name) => index.getDefinitions(name).length,
    referencesTo: (name) => index.getReferences(name),
    store,
    touchedLines: overrides.touchedLines,
    options: { ...DEFAULT_PLAN_OPTIONS, ...overrides.options },
  });
}

/** All heading lines, so "the user touched this heading" is easy to express. */
function allLines(text: string): Set<number> {
  return new Set(text.split("\n").map((_, i) => i));
}

suite("features/labels/labelPlanner", () => {
  suite("desiredLabelName", () => {
    test("uses the documented prefix for each sectioning level", () => {
      assert.strictEqual(
        desiredLabelName({ command: "part", titleText: "Background" }),
        "part:background",
      );
      assert.strictEqual(
        desiredLabelName({ command: "chapter", titleText: "Methods" }),
        "chap:methods",
      );
      assert.strictEqual(
        desiredLabelName({ command: "section", titleText: "Über den Bären" }),
        "sec:ueber-den-baeren",
      );
      assert.strictEqual(
        desiredLabelName({ command: "subsection", titleText: "Setup" }),
        "subsec:setup",
      );
      assert.strictEqual(
        desiredLabelName({ command: "subsubsection", titleText: "Detail" }),
        "subsubsec:detail",
      );
      assert.strictEqual(
        desiredLabelName({ command: "paragraph", titleText: "Aside" }),
        "par:aside",
      );
      assert.strictEqual(
        desiredLabelName({ command: "subparagraph", titleText: "Nit" }),
        "subpar:nit",
      );
    });

    test("uses fig:/tab:/lst:/alg: for float environments", () => {
      assert.strictEqual(
        desiredLabelName({ command: "figure", titleText: "A Plot" }),
        "fig:a-plot",
      );
      assert.strictEqual(
        desiredLabelName({ command: "table", titleText: "Results" }),
        "tab:results",
      );
      assert.strictEqual(
        desiredLabelName({ command: "longtable", titleText: "Results" }),
        "tab:results",
      );
      assert.strictEqual(
        desiredLabelName({ command: "xltabular", titleText: "Results" }),
        "tab:results",
      );
      assert.strictEqual(
        desiredLabelName({ command: "sidewaystable", titleText: "Results" }),
        "tab:results",
      );
      assert.strictEqual(
        desiredLabelName({ command: "wrapfigure", titleText: "A Plot" }),
        "fig:a-plot",
      );
      assert.strictEqual(
        desiredLabelName({ command: "lstlisting", titleText: "Snippet" }),
        "lst:snippet",
      );
      assert.strictEqual(
        desiredLabelName({ command: "algorithm", titleText: "Search" }),
        "alg:search",
      );
    });

    test("an included filename wins over the caption", () => {
      assert.strictEqual(
        desiredLabelName({
          command: "figure",
          titleText: "An overview of how everything fits together",
          includeName: "test-architecture",
        }),
        "fig:test-architecture",
      );
    });

    test("an included filename is still slugified", () => {
      assert.strictEqual(
        desiredLabelName({
          command: "figure",
          titleText: "",
          includeName: "Test_Architecture V2",
        }),
        "fig:test-architecture-v2",
      );
    });

    test('falls back to "untitled" rather than emitting a bare prefix', () => {
      assert.strictEqual(
        desiredLabelName({ command: "section", titleText: "$\\star$" }),
        "sec:untitled",
      );
      assert.strictEqual(
        desiredLabelName({ command: "figure", titleText: "" }),
        "fig:untitled",
      );
    });

    test("honours a configured prefix override", () => {
      const options = {
        ...DEFAULT_PLAN_OPTIONS,
        prefixes: { ...DEFAULT_PLAN_OPTIONS.prefixes, section: "S" },
      };
      assert.strictEqual(
        desiredLabelName({ command: "section", titleText: "Intro" }, options),
        "S:intro",
      );
    });
  });

  suite("generation", () => {
    test("plans a label for an unlabelled heading the user just typed", () => {
      const text = String.raw`\section{Introduction}`;
      const { index, store } = world({ [MAIN]: text });
      const result = plan(index, store, MAIN, { touchedLines: allLines(text) });

      assert.strictEqual(result.insertions.length, 1);
      assert.strictEqual(result.insertions[0].name, "sec:introduction");
      assert.strictEqual(
        result.insertions[0].text,
        "\n\\label{sec:introduction}",
      );
    });

    test("reuses the heading line's indentation", () => {
      const text = "\t" + String.raw`\section{Introduction}`;
      const { index, store } = world({ [MAIN]: text });
      const result = plan(index, store, MAIN, { touchedLines: allLines(text) });
      assert.strictEqual(
        result.insertions[0].text,
        "\n\t\\label{sec:introduction}",
      );
    });

    test("NEVER labels a heading the user has not touched", () => {
      // This is what stops merely opening a document from producing an enormous
      // unrequested diff across every heading in the file.
      const text = doc(String.raw`\section{One}`, String.raw`\section{Two}`);
      const { index, store } = world({ [MAIN]: text });

      assert.deepStrictEqual(
        plan(index, store, MAIN, { touchedLines: new Set() }).insertions,
        [],
      );
      // Touching only line 1 labels only the second heading.
      const result = plan(index, store, MAIN, { touchedLines: new Set([1]) });
      assert.deepStrictEqual(
        result.insertions.map((i) => i.name),
        ["sec:two"],
      );
    });

    test("an undefined touched-lines set means explicit bulk generation", () => {
      const text = doc(String.raw`\section{One}`, String.raw`\section{Two}`);
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store).insertions.map((i) => i.name),
        ["sec:one", "sec:two"],
      );
    });

    suite("empty \\label{} slots", () => {
      // The regression this suite exists for: an empty label used to be
      // invisible, so the heading looked unlabelled and a second label was
      // inserted ABOVE the empty one, leaving both in the file.
      test("fills the empty label in place rather than inserting a second one", () => {
        const text = doc(
          String.raw`\section{Introduction}`,
          String.raw`\label{}`,
        );
        const { index, store } = world({ [MAIN]: text });
        const result = plan(index, store, MAIN, {
          touchedLines: allLines(text),
        });

        assert.strictEqual(result.insertions.length, 1, "exactly one edit");
        const [fill] = result.insertions;
        assert.strictEqual(fill.kind, "fill");
        assert.strictEqual(fill.name, "sec:introduction");
        assert.strictEqual(
          fill.text,
          "sec:introduction",
          "writes the bare name, not a whole command",
        );
        // The replaced range is inside the existing braces.
        assert.strictEqual(
          text.slice(0, fill.offset),
          String.raw`\section{Introduction}` + "\n" + String.raw`\label{`,
        );
        assert.strictEqual(
          fill.offset,
          fill.endOffset,
          "nothing to overwrite in an empty group",
        );
      });

      test("a whitespace-only label has its spaces replaced", () => {
        const text = doc(String.raw`\section{Intro}`, String.raw`\label{   }`);
        const { index, store } = world({ [MAIN]: text });
        const [fill] = plan(index, store, MAIN, {
          touchedLines: allLines(text),
        }).insertions;
        assert.strictEqual(fill.kind, "fill");
        assert.strictEqual(text.slice(fill.offset, fill.endOffset), "   ");
        assert.strictEqual(fill.text, "sec:intro");
      });

      test("fills an empty label written inside the heading braces", () => {
        const text = String.raw`\section{Intro\label{}}`;
        const { index, store } = world({ [MAIN]: text });
        const [fill] = plan(index, store, MAIN, {
          touchedLines: allLines(text),
        }).insertions;
        // The label macro is stripped before slugging, so it does not pollute
        // the name.
        assert.strictEqual(fill.name, "sec:intro");
      });

      test("fills an empty float label with the include-derived name", () => {
        const text = doc(
          String.raw`\begin{figure}`,
          String.raw`  \includegraphics{figures/test-architecture}`,
          String.raw`  \caption{Overview}`,
          String.raw`  \label{}`,
          String.raw`\end{figure}`,
        );
        const { index, store } = world({ [MAIN]: text });
        const [fill] = plan(index, store).insertions;
        assert.deepStrictEqual(
          [fill.kind, fill.name],
          ["fill", "fig:test-architecture"],
        );
      });

      test("the filled name still avoids collisions", () => {
        const text = doc(
          String.raw`\section{Intro}`,
          String.raw`\label{}`,
          String.raw`\label{sec:intro}`,
        );
        const { index, store } = world({ [MAIN]: text });
        const [fill] = plan(index, store, MAIN, {
          touchedLines: allLines(text),
        }).insertions;
        assert.strictEqual(fill.name, "sec:intro-2");
      });

      test("an empty label defines no name, so it is not a duplicate or a target", () => {
        const { index } = world({
          [MAIN]: doc(String.raw`\label{}`, String.raw`\label{}`),
        });
        assert.deepStrictEqual(index.getDuplicateNames(), []);
        assert.strictEqual(index.getDefinedNames().has(""), false);
        assert.strictEqual(index.isDefined(""), false);
      });

      test("an untouched empty label is left alone by an automatic pass", () => {
        const text = doc(String.raw`\section{Intro}`, String.raw`\label{}`);
        const { index, store } = world({ [MAIN]: text });
        assert.deepStrictEqual(
          plan(index, store, MAIN, { touchedLines: new Set() }).insertions,
          [],
        );
      });

      test("autoInsert: false suppresses filling too", () => {
        const text = doc(String.raw`\section{Intro}`, String.raw`\label{}`);
        const { index, store } = world({ [MAIN]: text });
        assert.deepStrictEqual(
          plan(index, store, MAIN, {
            touchedLines: allLines(text),
            options: { autoInsert: false },
          }).insertions,
          [],
        );
      });
    });

    test("skips headings that already have any label", () => {
      const text = doc(
        String.raw`\section{Intro}`,
        String.raw`\label{whatever-the-user-chose}`,
      );
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store, MAIN, { touchedLines: allLines(text) }).insertions,
        [],
      );
    });

    test("skips starred headings unless explicitly enabled", () => {
      // A `\ref` to an unnumbered heading typesets as "??", so a label for one
      // is worse than no label.
      const text = String.raw`\section*{Acknowledgements}`;
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store, MAIN, { touchedLines: allLines(text) }).insertions,
        [],
      );

      const enabled = plan(index, store, MAIN, {
        touchedLines: allLines(text),
        options: { includeStarred: true },
      });
      assert.deepStrictEqual(
        enabled.insertions.map((i) => i.name),
        ["sec:acknowledgements"],
      );
    });

    test("labels a figure after the file it includes", () => {
      const text = doc(
        String.raw`\begin{figure}`,
        String.raw`  \includegraphics[width=\textwidth]{figures/test-architecture.pdf}`,
        String.raw`  \caption{An overview of the system}`,
        String.raw`\end{figure}`,
      );
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store).insertions.map((i) => i.name),
        ["fig:test-architecture"],
      );
    });

    test("labels a table after its included file, and a listing after its caption", () => {
      const text = doc(
        String.raw`\begin{table}`,
        String.raw`  \input{tables/measured-results}`,
        String.raw`  \caption{Some numbers}`,
        String.raw`\end{table}`,
        String.raw`\begin{lstlisting}`,
        String.raw`  \caption{Parser Loop}`,
        String.raw`\end{lstlisting}`,
      );
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store).insertions.map((i) => i.name),
        ["tab:measured-results", "lst:parser-loop"],
      );
    });

    test("labels a table after its short caption, not the long one", () => {
      // A table rarely includes a file, so before short captions were read it
      // was named after a whole sentence of prose.
      const text = doc(
        String.raw`\begin{table}`,
        String.raw`  \begin{tabular}{ll}a & b\end{tabular}`,
        String.raw`  \caption[Measured results]{Measured results of the second experiment run, taken over ten repetitions}`,
        String.raw`\end{table}`,
      );
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store).insertions.map((i) => i.name),
        ["tab:measured-results"],
      );
    });

    test("an included file still wins over a short caption", () => {
      const text = doc(
        String.raw`\begin{figure}`,
        String.raw`  \includegraphics{figures/test-architecture.pdf}`,
        String.raw`  \caption[The architecture]{How the parts fit together}`,
        String.raw`\end{figure}`,
      );
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store).insertions.map((i) => i.name),
        ["fig:test-architecture"],
      );
    });

    test("respects autoInsert: false", () => {
      const text = String.raw`\section{Intro}`;
      const { index, store } = world({ [MAIN]: text });
      assert.deepStrictEqual(
        plan(index, store, MAIN, {
          touchedLines: allLines(text),
          options: { autoInsert: false },
        }).insertions,
        [],
      );
    });

    suite("collisions", () => {
      test("two headings with the same title get distinct labels", () => {
        const text = doc(
          String.raw`\section{Intro}`,
          String.raw`\section{Intro}`,
        );
        const { index, store } = world({ [MAIN]: text });
        assert.deepStrictEqual(
          plan(index, store).insertions.map((i) => i.name),
          ["sec:intro", "sec:intro-2"],
        );
      });

      test("a generated slug never collides with a hand-written label", () => {
        const text = doc(
          String.raw`\section{Intro}`,
          String.raw`\begin{figure}\label{sec:intro}\end{figure}`,
        );
        const { index, store } = world({ [MAIN]: text });
        assert.deepStrictEqual(
          plan(index, store).insertions.map((i) => i.name),
          ["sec:intro-2"],
        );
      });

      test("a collision is detected across files, not just within one", () => {
        const { index, store } = world({
          [MAIN]: String.raw`\section{Intro}`,
          [OTHER]: String.raw`\label{sec:intro}`,
        });
        assert.deepStrictEqual(
          plan(index, store).insertions.map((i) => i.name),
          ["sec:intro-2"],
        );
      });
    });
  });

  suite("renaming a generated label", () => {
    /** A world where `sec:old` was generated by the extension. */
    function managedWorld(
      mainText: string,
      otherText = "",
    ): { index: LabelIndex; store: ManagedLabelStore } {
      const files: Record<string, string> = { [MAIN]: mainText };
      if (otherText) {
        files[OTHER] = otherText;
      }
      const { index, store } = world(files);
      store.adopt("sec:old", {
        relPath: MAIN,
        command: "section",
        headingText: "Old",
      });
      return { index, store };
    }

    test("renames when the heading text no longer matches the label", () => {
      const { index, store } = managedWorld(
        doc(String.raw`\section{New Title}`, String.raw`\label{sec:old}`),
      );
      const result = plan(index, store);
      assert.strictEqual(result.renames.length, 1);
      assert.deepStrictEqual(
        [result.renames[0].from, result.renames[0].to],
        ["sec:old", "sec:new-title"],
      );
    });

    test("collects every reference to the old name, across files", () => {
      const { index, store } = managedWorld(
        doc(
          String.raw`\section{New}`,
          String.raw`\label{sec:old}`,
          String.raw`See \ref{sec:old}.`,
        ),
        doc(String.raw`Also \cref{sec:old,other} and \autoref{sec:old}.`),
      );
      const [rename] = plan(index, store).renames;
      assert.strictEqual(rename.references.length, 3);
      assert.deepStrictEqual(
        [...new Set(rename.references.map((r) => r.filePath))].sort(),
        [MAIN, OTHER].sort(),
      );
      assert.deepStrictEqual(rename.references.map((r) => r.command).sort(), [
        "autoref",
        "cref",
        "ref",
      ]);
    });

    test("plans nothing when the label already matches the heading", () => {
      const { index, store } = world({
        [MAIN]: doc(String.raw`\section{Intro}`, String.raw`\label{sec:intro}`),
      });
      store.adopt("sec:intro", {
        relPath: MAIN,
        command: "section",
        headingText: "Intro",
      });
      const result = plan(index, store);
      assert.deepStrictEqual(result.renames, []);
      assert.deepStrictEqual(
        result.inSync.map((s) => s.name),
        ["sec:intro"],
      );
    });

    test("de-duplicates the new name against existing labels", () => {
      const { index, store } = managedWorld(
        doc(
          String.raw`\section{New}`,
          String.raw`\label{sec:old}`,
          String.raw`\label{sec:new}`,
        ),
      );
      assert.strictEqual(plan(index, store).renames[0].to, "sec:new-2");
    });

    test("the label's own name is not treated as a collision", () => {
      // Otherwise a heading retitled back to its original wording would be
      // renamed to `...-2` against itself.
      const { index, store } = world({
        [MAIN]: doc(String.raw`\section{Alpha}`, String.raw`\label{sec:beta}`),
      });
      store.adopt("sec:beta", {
        relPath: MAIN,
        command: "section",
        headingText: "Beta",
      });
      assert.strictEqual(plan(index, store).renames[0].to, "sec:alpha");
    });

    test("leaves a HAND-WRITTEN label alone, however stale it looks", () => {
      // The store has no record of this label, so it is not the extension's.
      const { index, store } = world({
        [MAIN]: doc(String.raw`\section{New Title}`, String.raw`\label{mine}`),
      });
      assert.deepStrictEqual(plan(index, store).renames, []);
    });

    test("leaves a RELEASED label alone permanently", () => {
      const { index, store } = world({
        [MAIN]: doc(
          String.raw`\section{New Title}`,
          String.raw`\label{sec:old}`,
        ),
      });
      store.adopt("sec:old", {
        relPath: MAIN,
        command: "section",
        headingText: "Old",
      });
      store.release("sec:old", "user undid the rename");
      assert.deepStrictEqual(plan(index, store).renames, []);
    });

    test("refuses to rename a label defined in two places", () => {
      // Rewriting references would silently repoint only some of them; the
      // duplicate-label diagnostic handles this case instead.
      const { index, store } = managedWorld(
        doc(String.raw`\section{New}`, String.raw`\label{sec:old}`),
        String.raw`\label{sec:old}`,
      );
      assert.deepStrictEqual(plan(index, store).renames, []);
    });

    test("renames regardless of which lines the user touched", () => {
      // Unlike generation, a rename fixes an inconsistency that already exists,
      // so restricting it to touched lines would leave labels permanently stale.
      const { index, store } = managedWorld(
        doc(String.raw`\section{New Title}`, String.raw`\label{sec:old}`),
      );
      assert.strictEqual(
        plan(index, store, MAIN, { touchedLines: new Set() }).renames.length,
        1,
      );
    });
  });

  suite("lifecycle: the link breaking and healing", () => {
    test("a commented-out heading orphans the record rather than deleting it", () => {
      const { index, store } = world({
        [MAIN]: doc(String.raw`\section{Intro}`, String.raw`\label{sec:intro}`),
      });
      store.adopt("sec:intro", {
        relPath: MAIN,
        command: "section",
        headingText: "Intro",
      });

      // The user comments the whole block out.
      index.updateFile(
        MAIN,
        parseLabels(
          doc(String.raw`% \section{Intro}`, String.raw`% \label{sec:intro}`),
          MAIN,
        ),
      );
      store.reconcile(index.getDefinedNames(), true);

      assert.strictEqual(store.get("sec:intro")?.state, "orphaned");
      assert.ok(
        store.tombstones().has("sec:intro"),
        "a tombstone makes the dangling ref recoverable",
      );
    });

    test("uncommenting the heading restores the linkage automatically", () => {
      const { index, store } = world({
        [MAIN]: doc(
          String.raw`% \section{Intro}`,
          String.raw`% \label{sec:intro}`,
        ),
      });
      store.adopt("sec:intro", {
        relPath: MAIN,
        command: "section",
        headingText: "Intro",
      });
      store.reconcile(index.getDefinedNames(), true);
      assert.strictEqual(store.get("sec:intro")?.state, "orphaned");

      // Uncommented again. Identity travels with the label name, so no
      // heuristic matching is needed to re-link.
      index.updateFile(
        MAIN,
        parseLabels(
          doc(String.raw`\section{Intro}`, String.raw`\label{sec:intro}`),
          MAIN,
        ),
      );
      store.reconcile(index.getDefinedNames(), true);
      assert.strictEqual(store.get("sec:intro")?.state, "managed");
    });

    test("a restored heading that was retitled while away is renamed on return", () => {
      const { index, store } = world({ [MAIN]: "" });
      store.adopt("sec:intro", {
        relPath: MAIN,
        command: "section",
        headingText: "Intro",
      });
      store.reconcile(index.getDefinedNames(), true);
      assert.strictEqual(store.get("sec:intro")?.state, "orphaned");

      index.updateFile(
        MAIN,
        parseLabels(
          doc(String.raw`\section{Overview}`, String.raw`\label{sec:intro}`),
          MAIN,
        ),
      );
      store.reconcile(index.getDefinedNames(), true);
      assert.deepStrictEqual(
        plan(index, store).renames.map((r) => [r.from, r.to]),
        [["sec:intro", "sec:overview"]],
      );
    });

    test("a single-file pass never orphans labels living in other files", () => {
      // During a keystroke most labels are legitimately "not in this file";
      // orphaning on a partial view would tombstone the entire project.
      const { index, store } = world({
        [MAIN]: String.raw`\label{sec:elsewhere}`,
      });
      store.adopt("sec:elsewhere", {
        relPath: OTHER,
        command: "section",
        headingText: "Elsewhere",
      });
      index.updateFile(MAIN, parseLabels("", MAIN));

      store.reconcile(index.getDefinedNames(), false);
      assert.strictEqual(
        store.get("sec:elsewhere")?.state,
        "managed",
        "partial scan must not orphan",
      );

      store.reconcile(index.getDefinedNames(), true);
      assert.strictEqual(
        store.get("sec:elsewhere")?.state,
        "orphaned",
        "a full scan may orphan",
      );
    });

    test("an orphaned heading leaves its references untouched — they are only reported", () => {
      const { index, store } = world({
        [MAIN]: "",
        [OTHER]: String.raw`As shown in \ref{sec:gone} and \cref{sec:gone}.`,
      });
      store.adopt("sec:gone", {
        relPath: MAIN,
        command: "section",
        headingText: "Gone",
      });
      store.reconcile(index.getDefinedNames(), true);

      // No plan touches them...
      assert.deepStrictEqual(plan(index, store, OTHER), {
        insertions: [],
        renames: [],
        inSync: [],
      });
      // ...but they are surfaced, and marked recoverable thanks to the tombstone.
      const dangling = index.getDanglingReferences(store.tombstones());
      assert.strictEqual(dangling.length, 2);
      assert.ok(dangling.every((d) => d.recoverable));
    });

    test("a dangling reference with no tombstone is reported as unrecoverable", () => {
      const { index, store } = world({
        [MAIN]: String.raw`See \ref{never-existed}.`,
      });
      const [dangling] = index.getDanglingReferences(store.tombstones());
      assert.deepStrictEqual(
        [dangling.reference.name, dangling.recoverable],
        ["never-existed", false],
      );
    });

    test("an orphaned label left behind by a deleted heading is not stripped", () => {
      // Removing the label would break every reference; the label just becomes
      // an unreferenced-but-valid anchor.
      const text = doc(
        String.raw`\label{sec:intro}`,
        "Prose that survived the heading.",
      );
      const { index, store } = world({ [MAIN]: text });
      store.adopt("sec:intro", {
        relPath: MAIN,
        command: "section",
        headingText: "Intro",
      });

      const result = plan(index, store, MAIN, { touchedLines: allLines(text) });
      assert.deepStrictEqual(result, {
        insertions: [],
        renames: [],
        inSync: [],
      });
      assert.ok(index.isDefined("sec:intro"), "the label is still there");
    });
  });
});
