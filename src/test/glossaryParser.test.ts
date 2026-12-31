import * as assert from "assert";
import {
  detectGlossaryWrapperCommands,
  isValidGlossaryKey,
  parseGlossaryDefinitions,
  parseGlossaryUsages,
} from "../parsers/glossaryParser.js";

const F = "/ws/glossary.tex";
const doc = (...lines: string[]): string => lines.join("\n");

suite("parsers/glossaryParser", () => {
  suite("declarations", () => {
    test("reads \\newacronym positional arguments", () => {
      const [entry] = parseGlossaryDefinitions(
        String.raw`\newacronym{api}{API}{Application Programming Interface}`,
        F,
      );
      assert.deepStrictEqual(
        [entry.key, entry.kind, entry.short, entry.long, entry.name],
        ["api", "acronym", "API", "Application Programming Interface", "API"],
      );
    });

    test("reads an option list without letting it shift the positional arguments", () => {
      const [entry] = parseGlossaryDefinitions(
        String.raw`\newacronym[type={abbrev}]{os}{OS}{Operating System}`,
        F,
      );
      assert.deepStrictEqual(
        [entry.key, entry.type, entry.short, entry.long],
        ["os", "abbrev", "OS", "Operating System"],
      );
    });

    test("reads a \\newglossaryentry key-value list", () => {
      const [entry] = parseGlossaryDefinitions(
        doc(
          String.raw`\newglossaryentry{matrix}{`,
          "  name={matrix},",
          "  plural={matrices},",
          "  description={An array}",
          "}",
        ),
        F,
      );
      assert.deepStrictEqual(
        [entry.key, entry.kind, entry.name, entry.description],
        ["matrix", "entry", "matrix", "An array"],
      );
    });

    test("a comma inside a braced value does not split the key-value list", () => {
      // The reason the list is parsed with a brace-depth scan rather than split.
      const [entry] = parseGlossaryDefinitions(
        String.raw`\newglossaryentry{k}{name={k}, description={one, two and three}, plural={ks}}`,
        F,
      );
      assert.strictEqual(entry.description, "one, two and three");
    });

    test("reads \\longnewglossaryentry's separate description argument", () => {
      const [entry] = parseGlossaryDefinitions(
        String.raw`\longnewglossaryentry{k}{name={K}}{A long description.}`,
        F,
      );
      assert.deepStrictEqual(
        [entry.name, entry.description],
        ["K", "A long description."],
      );
    });

    test("supports \\newabbreviation and \\provideglossaryentry", () => {
      const entries = parseGlossaryDefinitions(
        doc(
          String.raw`\newabbreviation{html}{HTML}{HyperText Markup Language}`,
          String.raw`\provideglossaryentry{p}{name={P}}`,
        ),
        F,
      );
      assert.deepStrictEqual(
        entries.map((e) => [e.key, e.kind]),
        [
          ["html", "abbreviation"],
          ["p", "entry"],
        ],
      );
    });

    test("records the exact position of the key", () => {
      //                                            \newacronym{api}{API}{Long}
      const [entry] = parseGlossaryDefinitions(
        doc("% header", String.raw`\newacronym{api}{API}{Long}`),
        F,
      );
      assert.deepStrictEqual(
        [entry.line, entry.character, entry.endCharacter, entry.filePath],
        [1, 12, 15, F],
      );
    });

    test("ignores declarations inside comments", () => {
      const entries = parseGlossaryDefinitions(
        doc(
          String.raw`% \newacronym{hidden}{H}{Hidden}`,
          String.raw`\newacronym{real}{R}{Real}`,
        ),
        F,
      );
      assert.deepStrictEqual(
        entries.map((e) => e.key),
        ["real"],
      );
    });

    test("skips a declaration with an empty or missing key", () => {
      assert.deepStrictEqual(
        parseGlossaryDefinitions(String.raw`\newacronym{}{A}{B}`, F),
        [],
      );
      assert.deepStrictEqual(
        parseGlossaryDefinitions(String.raw`\newacronym`, F),
        [],
      );
    });

    test("does not mistake a usage command for a declaration", () => {
      assert.deepStrictEqual(
        parseGlossaryDefinitions(String.raw`\gls{api}\glsadd{api}`, F),
        [],
      );
    });
  });

  suite("usages", () => {
    test("recognises the core, acronym, shortcut and glossaries-extra commands", () => {
      const commands = [
        "gls",
        "Gls",
        "GLS",
        "glspl",
        "Glspl",
        "glstext",
        "glsdisp",
        "acrshort",
        "acrshortpl",
        "acrlong",
        "acrlongpl",
        "acrfull",
        "acrfullpl",
        "ac",
        "acp",
        "acs",
        "acl",
        "glsxtrshort",
        "glsxtrlong",
        "glsadd",
      ];
      for (const command of commands) {
        const [usage] = parseGlossaryUsages(`\\${command}{api}`, F);
        assert.deepStrictEqual(
          [usage?.command, usage?.key],
          [command, "api"],
          `\\${command}`,
        );
      }
    });

    test("handles the starred and optional-argument variants", () => {
      for (const source of [
        String.raw`\gls*{api}`,
        String.raw`\gls[format=textbf]{api}`,
        String.raw`\gls*[format=textbf]{api}`,
        String.raw`\gls{api}[s]`,
      ]) {
        assert.deepStrictEqual(
          parseGlossaryUsages(source, F).map((u) => u.key),
          ["api"],
          source,
        );
      }
    });

    test("takes the key from \\glslink, never its link text", () => {
      const usages = parseGlossaryUsages(
        String.raw`\glslink{api}{the interface}`,
        F,
      );
      assert.deepStrictEqual(
        usages.map((u) => u.key),
        ["api"],
      );
    });

    test("records the exact key position and a line preview", () => {
      const [usage] = parseGlossaryUsages(
        doc("intro", String.raw`We use \gls{api} here.`),
        F,
      );
      assert.deepStrictEqual(
        [usage.line, usage.character, usage.endCharacter, usage.lineText],
        [1, 12, 15, String.raw`We use \gls{api} here.`],
      );
    });

    test("does not count configuration commands as usages", () => {
      // `\glsaddall` in particular must not be read as `\glsadd` + "all".
      const source = doc(
        String.raw`\makeglossaries`,
        String.raw`\printglossaries`,
        String.raw`\printglossary[type=main]`,
        String.raw`\glsaddall`,
        String.raw`\glsresetall`,
        String.raw`\setacronymstyle{long-short}`,
        String.raw`\loadglsentries{glossary}`,
      );
      assert.deepStrictEqual(parseGlossaryUsages(source, F), []);
    });

    test("ignores usages inside comments", () => {
      const usages = parseGlossaryUsages(
        doc(String.raw`% \gls{hidden}`, String.raw`\gls{real}`),
        F,
      );
      assert.deepStrictEqual(
        usages.map((u) => u.key),
        ["real"],
      );
    });

    test("produces nothing for empty groups or a bare command", () => {
      for (const source of [
        "",
        String.raw`\gls{}`,
        String.raw`\gls`,
        "plain prose",
      ]) {
        assert.deepStrictEqual(
          parseGlossaryUsages(source, F),
          [],
          JSON.stringify(source),
        );
      }
    });
  });

  suite("key validity", () => {
    test("accepts the kinds of key people actually write", () => {
      for (const key of ["api", "psd3", "my-entry", "my_entry", "Ab.c", "ä"]) {
        assert.strictEqual(isValidGlossaryKey(key), true, key);
      }
    });

    test("rejects parameter tokens and control characters", () => {
      for (const key of [
        "",
        "#1",
        "##1",
        "a#b",
        String.raw`\gls`,
        "a{b}",
        "50%",
        "a$b",
        "a&b",
        "a^b",
        "a~b",
      ]) {
        assert.strictEqual(isValidGlossaryKey(key), false, JSON.stringify(key));
      }
    });

    test("a glossary command inside a macro body yields no usage", () => {
      // The reported bug: this preamble hook made `##1` a phantom glossary entry,
      // listed in the Glossary view and reported undefined in the Problems panel.
      const source = doc(
        String.raw`\renewcommand*{\Genplacrfullformat}[2]{%`,
        String.raw`    \hypertarget{acrofirst:##1}{\emph{\Glsentrylongpl{##1}##2}}%`,
        String.raw`    \space(\hyperlink{\glolinkprefix ##1}{\glsentryshortpl{##1}})%`,
        String.raw`}%`,
      );
      assert.deepStrictEqual(parseGlossaryUsages(source, F), []);
    });

    test("a declaration with a parameter-token key is skipped", () => {
      assert.deepStrictEqual(
        parseGlossaryDefinitions(
          String.raw`\newcommand{\a}[3]{\newacronym{#1}{#2}{#3}}`,
          F,
        ),
        [],
      );
    });

    test("recognises the capitalised plural entry-field commands", () => {
      for (const command of [
        "Glsentryshortpl",
        "Glsentrylongpl",
        "glsunset",
        "glsreset",
      ]) {
        const [usage] = parseGlossaryUsages(`\\${command}{api}`, F);
        assert.deepStrictEqual(
          [usage?.command, usage?.key],
          [command, "api"],
          `\\${command}`,
        );
      }
    });
  });

  suite("wrapper commands", () => {
    const ACROFIRST = doc(
      String.raw`\newcommand{\acrofirst}[2]{%`,
      String.raw`    \hypertarget{acrofirst:#1}{\emph{#2}}%`,
      String.raw`    \space(\hyperlink{\glolinkprefix #1}{\glsentryshort{#1}})\glsunset{#1}%`,
      String.raw`}`,
    );

    test("detects a macro that hands its argument to a glossary command", () => {
      assert.deepStrictEqual(detectGlossaryWrapperCommands(ACROFIRST), [
        { command: "acrofirst", keyArgument: 1 },
      ]);
    });

    test("a detected wrapper makes its key count as used", () => {
      const specs = detectGlossaryWrapperCommands(ACROFIRST);
      const usages = parseGlossaryUsages(
        String.raw`Die \acrofirst{psd3}{dritten EU-Zahlungsdiensterichtlinie} regelt das.`,
        F,
        specs,
      );
      assert.deepStrictEqual(
        usages.map((u) => [u.command, u.key]),
        [["acrofirst", "psd3"]],
      );
    });

    test("finds the key in a later argument", () => {
      const specs = detectGlossaryWrapperCommands(
        String.raw`\newcommand{\myterm}[2]{\emph{#1} (\gls{#2})}`,
      );
      assert.deepStrictEqual(specs, [{ command: "myterm", keyArgument: 2 }]);
      assert.deepStrictEqual(
        parseGlossaryUsages(
          String.raw`\myterm{the interface}{api}`,
          F,
          specs,
        ).map((u) => u.key),
        ["api"],
      );
    });

    test("ignores a nested definition, whose ## belongs to the inner macro", () => {
      // `\Genplacrfullformat` is called by `glossaries` itself, never by the
      // author, so registering it as a wrapper would add a command nobody writes.
      const source = doc(
        String.raw`\renewcommand*{\Genplacrfullformat}[2]{%`,
        String.raw`    \emph{\Glsentrylongpl{##1}##2} (\glsentryshortpl{##1})%`,
        String.raw`}`,
      );
      assert.deepStrictEqual(detectGlossaryWrapperCommands(source), []);
    });

    test("ignores macros that do not touch a glossary command", () => {
      const source = doc(
        String.raw`\newcommand{\highlight}[1]{\textbf{#1}}`,
        String.raw`\newcommand{\projectname}{Atlas}`,
      );
      assert.deepStrictEqual(detectGlossaryWrapperCommands(source), []);
    });

    test("reads the xparse definition commands", () => {
      assert.deepStrictEqual(
        detectGlossaryWrapperCommands(
          String.raw`\NewDocumentCommand{\term}{mm}{\gls{#1}: #2}`,
        ),
        [{ command: "term", keyArgument: 1 }],
      );
    });

    test("handles the braceless and starred definition forms", () => {
      assert.deepStrictEqual(
        detectGlossaryWrapperCommands(
          String.raw`\newcommand\shortof[1]{\acrshort{#1}}`,
        ),
        [{ command: "shortof", keyArgument: 1 }],
      );
      assert.deepStrictEqual(
        detectGlossaryWrapperCommands(
          String.raw`\DeclareRobustCommand*{\longof}[1]{\acrlong{#1}}`,
        ),
        [{ command: "longof", keyArgument: 1 }],
      );
    });

    test("a wrapper cannot redefine a built-in command", () => {
      const usages = parseGlossaryUsages(String.raw`\gls{api}`, F, [
        { command: "gls", keyArgument: 2 },
      ]);
      assert.deepStrictEqual(
        usages.map((u) => u.key),
        ["api"],
      );
    });

    test("ignores a commented-out definition", () => {
      assert.deepStrictEqual(
        detectGlossaryWrapperCommands(
          String.raw`% \newcommand{\acrofirst}[2]{\glsentryshort{#1}}`,
        ),
        [],
      );
    });
  });
});
