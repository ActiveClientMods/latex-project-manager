import * as assert from "assert";
import { EMPTY_SCOPE_RULES, Scope, matchesGlob } from "../model/scope.js";

suite("model/scope", () => {
  suite("glob matching", () => {
    test("a bare name matches that file in any directory", () => {
      // The convenience that makes `header.tex` do what people expect.
      for (const path of [
        "header.tex",
        "content/header.tex",
        "a/b/c/header.tex",
      ]) {
        assert.strictEqual(matchesGlob(path, "header.tex"), true, path);
      }
      assert.strictEqual(matchesGlob("content/other.tex", "header.tex"), false);
    });

    test("a rooted pattern matches only at that path", () => {
      assert.strictEqual(matchesGlob("header.tex", "./header.tex"), true);
      assert.strictEqual(
        matchesGlob("content/header.tex", "./header.tex"),
        false,
      );
    });

    test("* stops at a directory separator, ** does not", () => {
      assert.strictEqual(
        matchesGlob("content/intro.tex", "content/*.tex"),
        true,
      );
      assert.strictEqual(
        matchesGlob("content/deep/intro.tex", "content/*.tex"),
        false,
      );
      assert.strictEqual(
        matchesGlob("content/deep/intro.tex", "content/**/*.tex"),
        true,
      );
    });

    test("**/ also matches zero directories", () => {
      assert.strictEqual(
        matchesGlob("content/intro.tex", "content/**/*.tex"),
        true,
      );
    });

    test("a trailing slash matches the whole subtree", () => {
      assert.strictEqual(
        matchesGlob("preamble/styles/acronyms.tex", "preamble/"),
        true,
      );
      assert.strictEqual(matchesGlob("preamble.tex", "preamble/"), false);
    });

    test("supports ? and {a,b} alternatives", () => {
      assert.strictEqual(matchesGlob("chap1.tex", "chap?.tex"), true);
      assert.strictEqual(matchesGlob("chap12.tex", "chap?.tex"), false);
      assert.strictEqual(matchesGlob("notes.md", "**/*.{tex,md}"), true);
      assert.strictEqual(matchesGlob("notes.rst", "**/*.{tex,md}"), false);
    });

    test("backslash separators are normalised", () => {
      assert.strictEqual(
        matchesGlob(String.raw`content\header.tex`, "content/header.tex"),
        true,
      );
    });

    test("regex metacharacters in a pattern are literal", () => {
      assert.strictEqual(matchesGlob("a+b.tex", "a+b.tex"), true);
      assert.strictEqual(matchesGlob("aab.tex", "a+b.tex"), false);
    });
  });

  suite("resolution", () => {
    const path = "content/header.tex";

    test("the default scope includes everything", () => {
      const scope = Scope.everything();
      assert.strictEqual(scope.includes("citations", path), true);
      assert.strictEqual(scope.includes("glossary", path), true);
      assert.strictEqual(scope.includes("labels", path), true);
    });

    test("an empty include list means every file, not no file", () => {
      const scope = Scope.resolve({ include: [], exclude: ["other.tex"] });
      assert.strictEqual(scope.includes("glossary", path), true);
    });

    test("exclude is applied after include", () => {
      const scope = Scope.resolve({
        include: ["content/**"],
        exclude: ["**/header.tex"],
      });
      assert.strictEqual(scope.includes("glossary", "content/intro.tex"), true);
      assert.strictEqual(scope.includes("glossary", path), false);
    });

    test("a shared rule applies to all three features at once", () => {
      const scope = Scope.resolve({ include: [], exclude: ["header.tex"] });
      for (const feature of ["citations", "glossary", "labels"] as const) {
        assert.strictEqual(scope.includes(feature, path), false, feature);
      }
    });

    test("an override replaces only the key it sets", () => {
      // The point of per-key overriding: the glossary narrows its exclusions
      // without having to restate the shared include list.
      const scope = Scope.resolve(
        { include: ["content/**"], exclude: ["**/header.tex"] },
        { glossary: { exclude: [] } },
      );
      assert.strictEqual(scope.includes("citations", path), false);
      assert.strictEqual(scope.includes("glossary", path), true);
      // The shared include is still in force for the glossary.
      assert.strictEqual(
        scope.includes("glossary", "appendix/extra.tex"),
        false,
      );
    });

    test("an override for one feature leaves the others alone", () => {
      const scope = Scope.resolve(EMPTY_SCOPE_RULES, {
        labels: { exclude: ["**/*.tex"] },
      });
      assert.strictEqual(scope.includes("labels", path), false);
      assert.strictEqual(scope.includes("citations", path), true);
    });

    test("the signature distinguishes configurations", () => {
      const a = Scope.resolve({ include: [], exclude: ["x.tex"] });
      const b = Scope.resolve({ include: [], exclude: ["y.tex"] });
      assert.notStrictEqual(a.signature, b.signature);
      assert.strictEqual(
        a.signature,
        Scope.resolve({ include: [], exclude: ["x.tex"] }).signature,
      );
    });
  });
});
