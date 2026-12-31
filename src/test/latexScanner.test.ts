import * as assert from "assert";
import {
  blankComments,
  matchBrace,
  nextGroup,
  parseKeyValueList,
  skipWhitespace,
  splitCommaList,
} from "../parsers/latexScanner.js";

// The primitives every parser in this extension is built on. Bugs here surface
// as subtly wrong columns or swallowed arguments in all three features at once,
// so they are pinned down directly.

suite("parsers/latexScanner", () => {
  suite("blankComments", () => {
    test("replaces a comment with spaces and preserves every offset", () => {
      // Length preservation is the whole point: positions are reported as
      // offsets into the original text.
      const src = "a % comment\nb";
      const out = blankComments(src);
      assert.strictEqual(out.length, src.length);
      assert.strictEqual(out, "a          \nb");
    });

    test("a comment ends at the newline, not at the end of the file", () => {
      assert.strictEqual(blankComments("% hide\nkeep"), "      \nkeep");
    });

    test("an escaped percent is a literal, not a comment", () => {
      assert.strictEqual(
        blankComments(String.raw`50\% agree`),
        String.raw`50\% agree`,
      );
    });

    test("a line break followed by a percent DOES start a comment", () => {
      // `\\` is a line break, so the `%` after it is unescaped. Only an ODD run
      // of backslashes escapes the character that follows.
      const src = String.raw`x\\% hidden`;
      const expected = String.raw`x\\` + " ".repeat("% hidden".length);
      assert.strictEqual(blankComments(src), expected);
      assert.strictEqual(blankComments(src).length, src.length);
    });

    test("leaves text with no comments untouched", () => {
      assert.strictEqual(blankComments("no comments here"), "no comments here");
      assert.strictEqual(blankComments(""), "");
    });
  });

  suite("matchBrace", () => {
    test("finds the matching brace through nesting", () => {
      const src = "{a{b}c}";
      assert.strictEqual(matchBrace(src, 0), 6);
      assert.strictEqual(matchBrace(src, 2), 4);
    });

    test("returns -1 when the group is never closed", () => {
      assert.strictEqual(matchBrace("{unterminated", 0), -1);
    });

    test("escaped braces are literal characters and do not affect depth", () => {
      assert.strictEqual(matchBrace(String.raw`{a\}b}`, 0), 5);
      assert.strictEqual(matchBrace(String.raw`{a\{b}`, 0), 5);
    });
  });

  suite("nextGroup", () => {
    /** Reduce a scan to `[group content, resume offset]` for compact assertions. */
    function read(
      source: string,
      options?: Parameters<typeof nextGroup>[2],
    ): [string, number] | undefined {
      const group = nextGroup(source, 0, options);
      return group
        ? [source.slice(group.start, group.end), group.after]
        : undefined;
    }

    test("finds a group directly, or across whitespace", () => {
      assert.deepStrictEqual(read("{key}"), ["key", 5]);
      assert.deepStrictEqual(read("   {key}"), ["key", 8]);
      assert.deepStrictEqual(read("\n\t{key}"), ["key", 7]);
    });

    test("skips a star and any number of optional arguments", () => {
      assert.deepStrictEqual(read("*{key}"), ["key", 6]);
      assert.deepStrictEqual(read("[a]{key}"), ["key", 8]);
      assert.deepStrictEqual(read("[a][b]{key}"), ["key", 11]);
      assert.deepStrictEqual(read("*[a]{key}"), ["key", 9]);
    });

    test("keeps nested braces inside the group", () => {
      assert.deepStrictEqual(read("{a{b}c} rest"), ["a{b}c", 7]);
    });

    test("skips parenthesised arguments only when asked", () => {
      assert.strictEqual(read("(pre)(post){key}"), undefined);
      assert.deepStrictEqual(read("(pre)(post){key}", { parens: 2 }), [
        "key",
        16,
      ]);
    });

    test("returns undefined when no group follows", () => {
      // This is what stops a bare `\cite` or `\gls` from swallowing later text.
      assert.strictEqual(nextGroup("", 0), undefined);
      assert.strictEqual(nextGroup("plain text", 0), undefined);
      assert.strictEqual(nextGroup("[unterminated", 0), undefined);
      assert.strictEqual(nextGroup("{unterminated", 0), undefined);
    });

    test("brackets can be disabled so a later argument keeps its own text", () => {
      assert.strictEqual(read("[a]{key}", { brackets: false }), undefined);
    });
  });

  test("skipWhitespace stops at the first non-space character", () => {
    assert.strictEqual(skipWhitespace("   x", 0), 3);
    assert.strictEqual(skipWhitespace("x", 0), 0);
    assert.strictEqual(skipWhitespace("   ", 0), 3);
  });

  suite("splitCommaList", () => {
    test("splits into items with their absolute offsets", () => {
      //                 0123456789
      const src = "x{a, b,c}";
      assert.deepStrictEqual(splitCommaList(src, 2, 8), [
        { value: "a", offset: 2 },
        { value: "b", offset: 5 },
        { value: "c", offset: 7 },
      ]);
    });

    test("drops empty items and trims whitespace", () => {
      assert.deepStrictEqual(
        splitCommaList("{a,,b, }", 1, 7).map((i) => i.value),
        ["a", "b"],
      );
      assert.deepStrictEqual(splitCommaList("{   }", 1, 4), []);
    });
  });

  suite("parseKeyValueList", () => {
    test("reads simple pairs, lower-casing keys", () => {
      const result = parseKeyValueList("name=matrix, Plural=matrices");
      assert.strictEqual(result.get("name"), "matrix");
      assert.strictEqual(result.get("plural"), "matrices");
    });

    test("a comma inside braces does not split an item", () => {
      // The reason a plain split on "," is not good enough.
      const result = parseKeyValueList("description={one, two}, plural={ks}");
      assert.strictEqual(result.get("description"), "one, two");
      assert.strictEqual(result.get("plural"), "ks");
    });

    test("unwraps exactly one layer of braces", () => {
      assert.strictEqual(
        parseKeyValueList("name={{Nested}}").get("name"),
        "{Nested}",
      );
      // Two sibling groups are not a single wrapper, so they survive intact.
      assert.strictEqual(
        parseKeyValueList("name={a}{b}").get("name"),
        "{a}{b}",
      );
    });

    test("an equals sign inside braces is not the separator", () => {
      assert.strictEqual(
        parseKeyValueList("description={a=b}").get("description"),
        "a=b",
      );
    });

    test("ignores items with no equals sign, and keeps the first of a duplicate", () => {
      const result = parseKeyValueList("bare, name=first, name=second");
      assert.strictEqual(result.has("bare"), false);
      assert.strictEqual(result.get("name"), "first");
    });

    test("an empty list yields an empty map", () => {
      assert.strictEqual(parseKeyValueList("").size, 0);
    });
  });
});
