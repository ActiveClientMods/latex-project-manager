import * as assert from "assert";
import { parseLabels } from "../parsers/labelParser.js";
import { LabelIndex } from "../model/labelIndex.js";
import {
  DEFAULT_PLAN_OPTIONS,
  type LabelPlanOptions,
} from "../features/labels/labelPlanner.js";
import {
  LabelIssueCode,
  lintLabels,
  type LabelIssue,
  type LabelStrictness,
} from "../features/labels/labelLint.js";

// One suite per strictness level, because the levels are the contract: a
// project sets one and needs to know exactly what it has signed up for.

const MAIN = "/ws/main.tex";
const doc = (...lines: string[]): string => lines.join("\n");

const DEFAULT_REQUIRED = new Set([
  "part",
  "chapter",
  "section",
  "subsection",
  "figure",
  "table",
]);

function lint(
  text: string,
  strictness: LabelStrictness,
  overrides: {
    options?: Partial<LabelPlanOptions>;
    requireLabelOn?: Set<string>;
    released?: Set<string>;
  } = {},
): LabelIssue[] {
  const index = new LabelIndex();
  index.updateFile(MAIN, parseLabels(text, MAIN));
  return lintLabels({
    filePath: MAIN,
    slice: index.getFile(MAIN),
    strictness,
    options: { ...DEFAULT_PLAN_OPTIONS, ...overrides.options },
    requireLabelOn: overrides.requireLabelOn ?? DEFAULT_REQUIRED,
    isReleased: (name) => overrides.released?.has(name) ?? false,
  });
}

const codes = (issues: LabelIssue[]): string[] =>
  issues.map((issue) => issue.code as string);

suite("features/labels/labelLint", () => {
  suite("off", () => {
    test("reports nothing, however wrong the labels are", () => {
      const source = doc(
        String.raw`\section{Introduction}`,
        String.raw`\label{}`,
        String.raw`\subsection{Setup}`,
      );
      assert.deepStrictEqual(lint(source, "off"), []);
    });
  });

  suite("lenient", () => {
    test("reports an empty label and suggests the name it should have", () => {
      const [issue] = lint(
        doc(String.raw`\section{Introduction}`, String.raw`\label{}`),
        "lenient",
      );
      assert.strictEqual(issue.code, LabelIssueCode.Empty);
      assert.strictEqual(issue.suggestion, "sec:introduction");
    });

    test("an empty label gets a range wide enough to click", () => {
      // A zero-width squiggle is invisible, so the finding would be unreachable.
      const [issue] = lint(
        doc(String.raw`\section{Introduction}`, String.raw`\label{}`),
        "lenient",
      );
      assert.ok(issue.endCharacter > issue.character);
    });

    test("reports a bare prefix", () => {
      const [issue] = lint(
        doc(String.raw`\section{Introduction}`, String.raw`\label{sec:}`),
        "lenient",
      );
      assert.strictEqual(issue.code, LabelIssueCode.PrefixOnly);
      assert.strictEqual(issue.suggestion, "sec:introduction");
    });

    test("reports characters that break a label", () => {
      // `%` is absent on purpose: it comments out the closing brace, so such a
      // label never reaches the linter — the parser sees no label at all.
      for (const name of ["sec:my label", "sec:a,b", "sec:a~b", "sec:a$b"]) {
        const issues = lint(
          doc(String.raw`\section{X}`, `\\label{${name}}`),
          "lenient",
        );
        assert.deepStrictEqual(
          codes(issues),
          [LabelIssueCode.InvalidCharacters],
          name,
        );
      }
    });

    test("says nothing about a well-formed but unconventional label", () => {
      // The whole point of the level: no style opinions.
      const source = doc(
        String.raw`\section{Introduction}`,
        String.raw`\label{whatever-i-like}`,
      );
      assert.deepStrictEqual(lint(source, "lenient"), []);
    });

    test("says nothing about a heading with no label at all", () => {
      assert.deepStrictEqual(
        lint(String.raw`\section{Introduction}`, "lenient"),
        [],
      );
    });

    test("leaves labels on constructs it does not model alone", () => {
      // An equation, a theorem, an enumerate item: there is no title to check
      // against, so there is nothing to say.
      const source = doc(
        String.raw`\begin{equation}`,
        String.raw`  E = mc^2 \label{eq:einstein}`,
        String.raw`\end{equation}`,
      );
      assert.deepStrictEqual(lint(source, "strict"), []);
    });
  });

  suite("standard", () => {
    test("reports a heading with no label", () => {
      const [issue] = lint(String.raw`\section{Introduction}`, "standard");
      assert.strictEqual(issue.code, LabelIssueCode.Missing);
      assert.strictEqual(issue.suggestion, "sec:introduction");
      assert.strictEqual(issue.targetLine, 0);
    });

    test("does not demand a label on constructs left out of requireLabelOn", () => {
      assert.deepStrictEqual(
        lint(String.raw`\paragraph{An aside}`, "standard"),
        [],
      );
      assert.deepStrictEqual(
        codes(
          lint(String.raw`\paragraph{An aside}`, "standard", {
            requireLabelOn: new Set(["paragraph"]),
          }),
        ),
        [LabelIssueCode.Missing],
      );
    });

    test("does not demand a label on an unnumbered heading", () => {
      // A \ref to one typesets as "??", so requiring a label would be advice
      // that makes the document worse.
      assert.deepStrictEqual(
        lint(String.raw`\section*{Acknowledgements}`, "standard"),
        [],
      );
    });

    test("reports a prefix that does not match what it labels", () => {
      const [issue] = lint(
        doc(
          String.raw`\section{Introduction}`,
          String.raw`\label{fig:introduction}`,
        ),
        "standard",
      );
      assert.strictEqual(issue.code, LabelIssueCode.WrongPrefix);
      assert.strictEqual(issue.suggestion, "sec:introduction");
    });

    test("reports a label with no prefix at all, keeping the name", () => {
      const [issue] = lint(
        doc(String.raw`\section{Introduction}`, String.raw`\label{intro}`),
        "standard",
      );
      assert.strictEqual(issue.code, LabelIssueCode.WrongPrefix);
      assert.strictEqual(issue.suggestion, "sec:intro");
    });

    test("holds a page-breaking table to the same rules as a plain one", () => {
      // `xltabular` is numbered by \caption and referenced by \ref exactly as
      // `table` is, so a fig: prefix on one is the same mistake.
      const table = (environment: string, label: string): string =>
        doc(
          `\\begin{${environment}}{\\textwidth}{lXl}`,
          String.raw`  \caption{Measured results}\\`,
          `  \\label{${label}}`,
          `\\end{${environment}}`,
        );

      const [issue] = lint(table("xltabular", "fig:testing"), "standard");
      assert.strictEqual(issue.code, LabelIssueCode.WrongPrefix);
      assert.strictEqual(issue.suggestion, "tab:testing");
      assert.deepStrictEqual(
        lint(table("xltabular", "tab:testing"), "standard"),
        [],
      );

      // And an unlabelled one is reported once it is required.
      assert.deepStrictEqual(
        codes(
          lint(
            doc(
              String.raw`\begin{xltabular}{\textwidth}{lXl}`,
              String.raw`  \caption{Measured results}\\`,
              String.raw`\end{xltabular}`,
            ),
            "standard",
            { requireLabelOn: new Set(["xltabular"]) },
          ),
        ),
        [LabelIssueCode.Missing],
      );
    });

    test("accepts a correctly prefixed label whatever it is called", () => {
      assert.deepStrictEqual(
        lint(
          doc(
            String.raw`\section{Introduction}`,
            String.raw`\label{sec:intro}`,
          ),
          "standard",
        ),
        [],
      );
    });

    test("honours a reconfigured prefix", () => {
      const source = doc(
        String.raw`\section{Introduction}`,
        String.raw`\label{s:intro}`,
      );
      assert.deepStrictEqual(
        lint(source, "standard", { options: { prefixes: { section: "s" } } }),
        [],
      );
    });
  });

  suite("strict", () => {
    test("reports a label that is not the slug of its title", () => {
      const [issue] = lint(
        doc(String.raw`\section{Introduction}`, String.raw`\label{sec:intro}`),
        "strict",
      );
      assert.strictEqual(issue.code, LabelIssueCode.Mismatch);
      assert.strictEqual(issue.suggestion, "sec:introduction");
    });

    test("accepts the exact slug", () => {
      assert.deepStrictEqual(
        lint(
          doc(
            String.raw`\section{Introduction}`,
            String.raw`\label{sec:introduction}`,
          ),
          "strict",
        ),
        [],
      );
    });

    test("accepts a slug carrying a uniquifier suffix", () => {
      // Generation itself produces these when two headings share a title, so
      // flagging them would report the extension's own output.
      assert.deepStrictEqual(
        lint(
          doc(
            String.raw`\section{Introduction}`,
            String.raw`\label{sec:introduction-2}`,
          ),
          "strict",
        ),
        [],
      );
    });

    test("folds German the same way generation does", () => {
      assert.deepStrictEqual(
        lint(
          doc(
            String.raw`\section{Über den Bären}`,
            String.raw`\label{sec:ueber-den-baeren}`,
          ),
          "strict",
        ),
        [],
      );
    });

    test("accepts either slug source for a float", () => {
      // The filename is preferred by generation, but a caption-derived label is
      // just as descriptive and must not be reported.
      const float = (label: string): string =>
        doc(
          String.raw`\begin{figure}`,
          String.raw`  \includegraphics{figures/test-architecture.pdf}`,
          String.raw`  \caption{How the parts fit together}`,
          `  \\label{${label}}`,
          String.raw`\end{figure}`,
        );
      assert.deepStrictEqual(
        lint(float("fig:test-architecture"), "strict"),
        [],
      );
      assert.deepStrictEqual(
        lint(float("fig:how-the-parts-fit-together"), "strict"),
        [],
      );
      assert.deepStrictEqual(
        codes(lint(float("fig:something-else"), "strict")),
        [LabelIssueCode.Mismatch],
      );
    });

    test("accepts either caption form for a float", () => {
      // Generation prefers the short caption, but a label named after the long
      // one is just as descriptive and predates the preference.
      const table = (label: string): string =>
        doc(
          String.raw`\begin{table}`,
          String.raw`  \caption[Measured results]{Measured results of the second run}`,
          `  \\label{${label}}`,
          String.raw`\end{table}`,
        );
      assert.deepStrictEqual(lint(table("tab:measured-results"), "strict"), []);
      assert.deepStrictEqual(
        lint(table("tab:measured-results-of-the-second-run"), "strict"),
        [],
      );
      assert.deepStrictEqual(
        codes(lint(table("tab:something-else"), "strict")),
        [LabelIssueCode.Mismatch],
      );
    });

    test("reports once, not twice, when the prefix is wrong too", () => {
      // One rename fixes both, so two findings would be two ways of saying it.
      const issues = lint(
        doc(String.raw`\section{Introduction}`, String.raw`\label{fig:intro}`),
        "strict",
      );
      assert.deepStrictEqual(codes(issues), [LabelIssueCode.Mismatch]);
    });

    test("leaves an unnumbered heading's label alone", () => {
      // Generation refuses to touch one, so holding it to the generated name
      // would be a rule the extension does not apply to itself.
      const source = doc(
        String.raw`\section*{Acknowledgements}`,
        String.raw`\label{thanks}`,
      );
      assert.deepStrictEqual(lint(source, "strict"), []);
      assert.deepStrictEqual(
        codes(lint(source, "strict", { options: { includeStarred: true } })),
        [LabelIssueCode.Mismatch],
      );
    });

    test("a released label is exempt from the convention checks", () => {
      // "Keep as it is" has to actually keep it as it is, permanently.
      const source = doc(
        String.raw`\section{Introduction}`,
        String.raw`\label{sec:intro}`,
      );
      assert.deepStrictEqual(
        lint(source, "strict", { released: new Set(["sec:intro"]) }),
        [],
      );
    });

    test("a released label is NOT exempt from being broken", () => {
      const source = doc(
        String.raw`\section{Introduction}`,
        String.raw`\label{sec:my intro}`,
      );
      assert.deepStrictEqual(
        codes(lint(source, "strict", { released: new Set(["sec:my intro"]) })),
        [LabelIssueCode.InvalidCharacters],
      );
    });

    test("findings come back in source order", () => {
      const source = doc(
        String.raw`\section{One}`,
        String.raw`\label{sec:wrong}`,
        String.raw`\section{Two}`,
        String.raw`\section{Three}`,
        String.raw`\label{}`,
      );
      const issues = lint(source, "strict");
      const lines = issues.map((issue) => issue.line);
      assert.deepStrictEqual(
        lines,
        [...lines].sort((a, b) => a - b),
      );
      assert.deepStrictEqual(codes(issues), [
        LabelIssueCode.Mismatch,
        LabelIssueCode.Missing,
        LabelIssueCode.Empty,
      ]);
    });
  });
});
