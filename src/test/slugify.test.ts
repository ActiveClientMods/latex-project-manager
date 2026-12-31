import * as assert from "assert";
import {
  slugify,
  stripLatex,
  stripLabelMacro,
  uniquify,
} from "../features/labels/slugify.js";

// LaTeX source is full of backslashes, so every fixture here uses String.raw to
// keep the test text identical to what a user would actually type.

suite("features/labels/slugify", () => {
  /** Assert a table of input -> expected slug. */
  function check(cases: ReadonlyArray<readonly [string, string]>): void {
    for (const [input, expected] of cases) {
      assert.strictEqual(slugify(input), expected, JSON.stringify(input));
    }
  }

  test("lowercases and hyphenates plain heading text", () => {
    check([
      ["Introduction", "introduction"],
      ["Results and Discussion", "results-and-discussion"],
      ["  Leading and trailing  ", "leading-and-trailing"],
    ]);
  });

  test("folds German umlauts and eszett to two-letter forms", () => {
    check([
      // The example from the specification.
      ["Über den Bären", "ueber-den-baeren"],
      ["Größe und Maß", "groesse-und-mass"],
      ["ÄÖÜ äöü ß", "aeoeue-aeoeue-ss"],
    ]);
  });

  test("folds the LaTeX spellings of the same letters identically", () => {
    // `\"{U}ber` and `Über` must not produce different labels, or the same
    // heading would get a different slug depending on how it was typed.
    check([
      [String.raw`\"{U}ber den B\"{a}ren`, "ueber-den-baeren"],
      [String.raw`\"Uber den B\"aren`, "ueber-den-baeren"],
      // `{}` here only terminates `\ss`; it must not become a word break.
      [String.raw`Gr\"o\ss{}e`, "groesse"],
    ]);
  });

  test("strips remaining accents down to their ASCII base letter", () => {
    check([
      ["Café Société", "cafe-societe"],
      ["El Niño", "el-nino"],
      // The ring folds to `a`, but the umlaut still folds to `oe`.
      ["Ångström", "angstroem"],
      [String.raw`\'Etude sur \c{c}a`, "etude-sur-ca"],
    ]);
  });

  test("drops every other special character", () => {
    check([
      ["What? Why! (Really)", "what-why-really"],
      ["A/B testing: 50% faster", "a-b-testing-50-faster"],
      [String.raw`Rock \& Roll`, "rock-and-roll"],
      ["one---two--three", "one-two-three"],
      ["Fig.~1 and Fig.~2", "fig-1-and-fig-2"],
    ]);
  });

  test("unwraps formatting commands but keeps their text", () => {
    check([
      [String.raw`The \textbf{Bold} Truth`, "the-bold-truth"],
      [String.raw`\emph{Nested \textit{Deeply}} Here`, "nested-deeply-here"],
      [String.raw`Typesetting with \LaTeX`, "typesetting-with-latex"],
      // A footnote renders nothing useful in a slug.
      [String.raw`A \footnote{ignored aside} heading`, "a-heading"],
    ]);
  });

  test("keeps math content but drops its delimiters", () => {
    check([
      // Operators inside the maths are separators like any other symbol.
      ["The $O(n^2)$ Problem", "the-o-n-2-problem"],
      ["Complexity of $n$", "complexity-of-n"],
    ]);
  });

  test("never emits leading, trailing, or doubled hyphens", () => {
    check([
      ["!!! Warning !!!", "warning"],
      ["a -- b", "a-b"],
      ["-leading and trailing-", "leading-and-trailing"],
    ]);
  });

  test("returns an empty slug when nothing sluggable remains", () => {
    // The caller supplies the fallback, since a sensible one depends on the level.
    check([
      ["", ""],
      ["   ", ""],
      [String.raw`$\star$`, ""],
      ["---", ""],
    ]);
  });

  suite("length cap", () => {
    test("truncates on a word boundary rather than mid-word", () => {
      const slug = slugify(
        "The Quick Brown Fox Jumps Over The Lazy Dog Again And Again",
        { maxLength: 20 },
      );
      assert.ok(
        slug.length <= 20,
        `expected <= 20, got ${slug.length} (${slug})`,
      );
      assert.strictEqual(slug, "the-quick-brown-fox");
      assert.ok(
        !slug.endsWith("-"),
        "a truncated slug must not end with a hyphen",
      );
    });

    test("hard-cuts when the first word alone exceeds the cap", () => {
      assert.strictEqual(
        slugify("Supercalifragilisticexpialidocious", { maxLength: 10 }),
        "supercalif",
      );
    });

    test("maxLength 0 disables the cap", () => {
      assert.strictEqual(
        slugify("a".repeat(200), { maxLength: 0 }).length,
        200,
      );
    });
  });

  suite("stripLabelMacro", () => {
    test("removes a label written inside the heading braces", () => {
      // Without this, a rename would fold the old label name into the new slug
      // and every rename would compound on the last one.
      assert.strictEqual(
        slugify(String.raw`Results\label{sec:results}`),
        "results",
      );
      assert.strictEqual(
        stripLabelMacro(String.raw`A\label{x}B`).trim(),
        "A B",
      );
    });
  });

  suite("stripLatex", () => {
    test("leaves plain text untouched apart from whitespace", () => {
      assert.strictEqual(stripLatex("Plain text").trim(), "Plain text");
    });

    test("does not shred commands whose name starts with an accent letter", () => {
      // `\v` is a caron and `\u` a breve, but `\vspace` and `\uppercase` are
      // commands; a braceless accent match would leave "space" / "ppercase".
      assert.ok(
        !stripLatex(String.raw`Title \vspace{1cm} here`).includes("space"),
      );
      assert.ok(
        !stripLatex(String.raw`Title \uppercase{x}`).includes("ppercase"),
      );
    });
  });

  suite("uniquify", () => {
    test("returns the name unchanged when it is free", () => {
      assert.strictEqual(uniquify("sec:intro", new Set()), "sec:intro");
    });

    test("appends an increasing suffix until the name is free", () => {
      assert.strictEqual(
        uniquify("sec:intro", new Set(["sec:intro"])),
        "sec:intro-2",
      );
      assert.strictEqual(
        uniquify("sec:intro", new Set(["sec:intro", "sec:intro-2"])),
        "sec:intro-3",
      );
    });
  });
});
