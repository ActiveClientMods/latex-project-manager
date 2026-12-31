import * as assert from "assert";
import { GlossaryIndex } from "../model/glossaryIndex.js";
import {
  parseGlossaryDefinitions,
  parseGlossaryUsages,
} from "../parsers/glossaryParser.js";
import {
  buildGlossaryViewModel,
  DEFAULT_GLOSSARY_STATE,
  type GlossaryViewState,
} from "../model/glossaryViewModel.js";

const GLOSSARY = "/ws/glossary.tex";
const MAIN = "/ws/main.tex";
const OTHER = "/ws/other.tex";

const doc = (...lines: string[]): string => lines.join("\n");

const DEFINITIONS = doc(
  String.raw`\newacronym{api}{API}{Application Programming Interface}`,
  String.raw`\newglossaryentry{matrix}{name={matrix}, description={An array}}`,
  String.raw`\newglossaryentry{unused}{name={unused}, description={Never mentioned}}`,
);

/** Build an index from file texts, running both parsers over each. */
function indexOf(files: Record<string, string>): GlossaryIndex {
  const index = new GlossaryIndex();
  for (const [path, text] of Object.entries(files)) {
    index.updateDefinitions(path, parseGlossaryDefinitions(text, path));
    index.updateUsages(path, parseGlossaryUsages(text, path));
  }
  return index;
}

function state(overrides: Partial<GlossaryViewState> = {}): GlossaryViewState {
  return { ...DEFAULT_GLOSSARY_STATE, ...overrides };
}

suite("GlossaryIndex", () => {
  test("entries surface with a zero count until used", () => {
    const index = indexOf({ [GLOSSARY]: DEFINITIONS });
    assert.strictEqual(index.hasGlossary(), true);
    assert.deepStrictEqual(
      index.getEntriesWithCounts().map((e) => [e.entry.key, e.count]),
      [
        ["api", 0],
        ["matrix", 0],
        ["unused", 0],
      ],
    );
  });

  test("counts usages within and across files", () => {
    const index = indexOf({
      [GLOSSARY]: DEFINITIONS,
      [MAIN]: String.raw`\gls{api} and \glspl{api}`,
      [OTHER]: String.raw`\acrlong{api}`,
    });
    assert.strictEqual(index.getCount("api"), 3);
  });

  suite("delta merge", () => {
    test("re-updating a file replaces its slice rather than adding to it", () => {
      const index = indexOf({
        [GLOSSARY]: DEFINITIONS,
        [MAIN]: String.raw`\gls{api}\gls{api}`,
      });
      assert.strictEqual(index.getCount("api"), 2);
      index.updateUsages(
        MAIN,
        parseGlossaryUsages(String.raw`\gls{api}`, MAIN),
      );
      assert.strictEqual(index.getCount("api"), 1);
    });

    test("editing one file leaves another file's usages of the same key alone", () => {
      const index = indexOf({
        [GLOSSARY]: DEFINITIONS,
        [MAIN]: String.raw`\gls{api}`,
        [OTHER]: String.raw`\gls{api}`,
      });
      index.updateUsages(MAIN, []);
      assert.strictEqual(index.getCount("api"), 1);
    });

    test("removeFile drops both the declarations and the usages it contributed", () => {
      const index = indexOf({
        [GLOSSARY]: DEFINITIONS,
        [MAIN]: String.raw`\gls{api}`,
      });
      index.removeFile(GLOSSARY);
      assert.strictEqual(index.hasGlossary(), false);
      // The usage survives, and is now undefined.
      assert.deepStrictEqual(index.getUndefinedKeys(), ["api"]);
      index.removeFile(MAIN);
      assert.strictEqual(index.getCount("api"), 0);
    });
  });

  test("a glossary file that also uses entries is handled in one pass", () => {
    // Declarations and usages routinely share a file, unlike .bib and .tex.
    const index = indexOf({
      [GLOSSARY]: doc(DEFINITIONS, String.raw`See also \gls{api}.`),
    });
    assert.strictEqual(index.getCount("api"), 1);
    assert.strictEqual(index.getEntry("api")?.short, "API");
  });

  test("usages are ordered by file, then line, then column", () => {
    const index = indexOf({
      [GLOSSARY]: DEFINITIONS,
      [OTHER]: String.raw`\gls{api}`,
      [MAIN]: doc(String.raw`\gls{api} \gls{api}`, String.raw`\gls{api}`),
    });
    assert.deepStrictEqual(
      index.getUsages("api").map((u) => [u.filePath, u.line, u.character]),
      [
        [MAIN, 0, 5],
        [MAIN, 0, 15],
        [MAIN, 1, 5],
        [OTHER, 0, 5],
      ],
    );
  });

  test("used-but-undeclared keys are reported, sorted", () => {
    const index = indexOf({
      [GLOSSARY]: DEFINITIONS,
      [MAIN]: String.raw`\gls{zeta}\gls{api}\gls{alpha}`,
    });
    assert.deepStrictEqual(index.getUndefinedKeys(), ["alpha", "zeta"]);
  });

  test("a key toggles defined/undefined as its declaration appears and disappears", () => {
    const index = indexOf({ [MAIN]: String.raw`\gls{api}` });
    assert.deepStrictEqual(index.getUndefinedKeys(), ["api"]);
    index.updateDefinitions(
      GLOSSARY,
      parseGlossaryDefinitions(DEFINITIONS, GLOSSARY),
    );
    assert.deepStrictEqual(index.getUndefinedKeys(), []);
  });

  test("stats report totals, the used/unused split, and undefined keys", () => {
    const index = indexOf({
      [GLOSSARY]: DEFINITIONS,
      [MAIN]: doc(
        String.raw`\gls{api}\glspl{api}`,
        String.raw`\glspl{matrix}`,
        String.raw`\gls{ghost}`,
      ),
    });
    assert.deepStrictEqual(index.getStats(), {
      totalEntries: 3,
      usedEntries: 2,
      unusedEntries: 1,
      totalUsages: 4,
      undefinedKeys: 1,
    });
  });

  test("an empty index reports all zeroes and no glossary", () => {
    const index = new GlossaryIndex();
    assert.strictEqual(index.hasGlossary(), false);
    assert.deepStrictEqual(index.getStats(), {
      totalEntries: 0,
      usedEntries: 0,
      unusedEntries: 0,
      totalUsages: 0,
      undefinedKeys: 0,
    });
  });
});

suite("glossaryViewModel", () => {
  function model(overrides: Partial<GlossaryViewState> = {}) {
    const index = indexOf({
      [GLOSSARY]: DEFINITIONS,
      [MAIN]: doc(
        String.raw`\gls{api}\gls{api}`,
        String.raw`\glspl{matrix}`,
        String.raw`\gls{ghost}`,
      ),
    });
    return buildGlossaryViewModel(index, state(overrides));
  }

  test("lists every entry most-used first by default, with the undefined section", () => {
    const m = model();
    assert.deepStrictEqual(
      m.entries.map((e) => [e.key, e.count]),
      [
        ["api", 2],
        ["matrix", 1],
        ["unused", 0],
      ],
    );
    assert.deepStrictEqual(
      m.undefinedKeys.map((u) => u.key),
      ["ghost"],
    );
    assert.strictEqual(m.filtering, false);
  });

  test("search matches key, name, short, long and description", () => {
    assert.deepStrictEqual(
      model({ query: "programming" }).entries.map((e) => e.key),
      ["api"],
    );
    assert.deepStrictEqual(
      model({ query: "an array" }).entries.map((e) => e.key),
      ["matrix"],
    );
    assert.deepStrictEqual(
      model({ query: "API", matchCase: true }).entries.map((e) => e.key),
      ["api"],
    );
  });

  test("an invalid regex flags regexError and matches nothing instead of throwing", () => {
    const m = model({ query: "(unclosed", useRegex: true });
    assert.strictEqual(m.regexError, true);
    assert.deepStrictEqual(m.entries, []);
  });

  suite("filters", () => {
    const keys = (filter: GlossaryViewState["filter"]) =>
      model({ filter }).entries.map((e) => e.key);

    test("used / unused", () => {
      assert.deepStrictEqual(keys("used"), ["api", "matrix"]);
      assert.deepStrictEqual(keys("unused"), ["unused"]);
    });

    test("acronyms vs glossary entries", () => {
      assert.deepStrictEqual(keys("acronyms"), ["api"]);
      assert.deepStrictEqual(keys("entries"), ["matrix", "unused"]);
    });

    test("undefined only hides every declared entry", () => {
      const m = model({ filter: "undefined" });
      assert.deepStrictEqual(m.entries, []);
      assert.deepStrictEqual(
        m.undefinedKeys.map((u) => u.key),
        ["ghost"],
      );
    });
  });

  suite("sorts", () => {
    const keys = (sort: GlossaryViewState["sort"]) =>
      model({ sort }).entries.map((e) => e.key);

    test("by count, key, and kind", () => {
      assert.deepStrictEqual(keys("count-desc"), ["api", "matrix", "unused"]);
      assert.deepStrictEqual(keys("count-asc"), ["unused", "matrix", "api"]);
      assert.deepStrictEqual(keys("key-asc"), ["api", "matrix", "unused"]);
      assert.deepStrictEqual(keys("key-desc"), ["unused", "matrix", "api"]);
      // Acronyms sort before plain entries.
      assert.deepStrictEqual(keys("kind-asc"), ["api", "matrix", "unused"]);
    });

    test("by display name, which is the short form for an acronym", () => {
      assert.deepStrictEqual(keys("name-asc"), ["api", "matrix", "unused"]);
      assert.deepStrictEqual(keys("name-desc"), ["unused", "matrix", "api"]);
    });
  });

  test("rows carry their usages and the declaration location", () => {
    const [api, matrix] = model().entries;
    assert.strictEqual(api.usages.length, 2);
    assert.strictEqual(matrix.filePath, GLOSSARY);
    // Unused entries carry no usages, so the view can skip the expander.
    assert.deepStrictEqual(model().entries[2].usages, []);
  });
});
