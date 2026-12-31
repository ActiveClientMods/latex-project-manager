import * as assert from "assert";
import { parseLabels } from "../parsers/labelParser.js";

const F = "/ws/main.tex";

/** Join lines into a document, so fixtures read like real source. */
const doc = (...lines: string[]): string => lines.join("\n");

suite("parsers/labelParser", () => {
  suite("heading targets", () => {
    test("recognises every sectioning command and its nesting level", () => {
      const src = doc(
        String.raw`\part{P}`,
        String.raw`\chapter{C}`,
        String.raw`\section{S}`,
        String.raw`\subsection{SS}`,
        String.raw`\subsubsection{SSS}`,
        String.raw`\paragraph{Pa}`,
        String.raw`\subparagraph{SPa}`,
      );
      const { targets } = parseLabels(src, F);
      assert.deepStrictEqual(
        targets.map((h) => [h.command, h.level, h.titleText]),
        [
          ["part", 0, "P"],
          ["chapter", 1, "C"],
          ["section", 2, "S"],
          ["subsection", 3, "SS"],
          ["subsubsection", 4, "SSS"],
          ["paragraph", 5, "Pa"],
          ["subparagraph", 6, "SPa"],
        ],
      );
    });

    test("does not match a command that merely starts with a sectioning name", () => {
      const { targets } = parseLabels(
        String.raw`\sectionmark{Running head}\subsectionfoo{x}`,
        F,
      );
      assert.deepStrictEqual(targets, []);
    });

    test("flags starred headings and still records their title", () => {
      const { targets } = parseLabels(String.raw`\section*{Unnumbered}`, F);
      assert.deepStrictEqual(
        [targets[0].starred, targets[0].titleText],
        [true, "Unnumbered"],
      );
      assert.strictEqual(
        parseLabels(String.raw`\section{Numbered}`, F).targets[0].starred,
        false,
      );
    });

    test("reads the mandatory title, not the optional short ToC title", () => {
      const { targets } = parseLabels(
        String.raw`\section[Short]{The Real Title}`,
        F,
      );
      assert.strictEqual(targets[0].titleText, "The Real Title");
    });

    test("handles nested braces inside a title", () => {
      const { targets } = parseLabels(
        String.raw`\section{The \textbf{Bold} Truth}`,
        F,
      );
      assert.strictEqual(
        targets[0].titleText,
        String.raw`The \textbf{Bold} Truth`,
      );
    });

    test("reports the command position and the heading line preview", () => {
      const { targets } = parseLabels(
        doc("intro", String.raw`  \section{Body}`),
        F,
      );
      assert.deepStrictEqual(
        [targets[0].line, targets[0].character, targets[0].indent],
        [1, 2, "  "],
      );
      assert.strictEqual(targets[0].lineText, String.raw`\section{Body}`);
    });

    test("ignores a heading inside a comment", () => {
      const { targets } = parseLabels(
        doc(String.raw`% \section{Hidden}`, String.raw`\section{Real}`),
        F,
      );
      assert.deepStrictEqual(
        targets.map((h) => h.titleText),
        ["Real"],
      );
    });

    test("skips a heading whose title group is never closed", () => {
      assert.deepStrictEqual(
        parseLabels(String.raw`\section{unterminated`, F).targets,
        [],
      );
    });
  });

  suite("attached labels", () => {
    test("attaches a label on the following line", () => {
      const { targets } = parseLabels(
        doc(String.raw`\section{Intro}`, String.raw`\label{sec:intro}`),
        F,
      );
      assert.strictEqual(targets[0].label?.name, "sec:intro");
    });

    test("attaches a label on the same line", () => {
      const { targets } = parseLabels(
        String.raw`\section{Intro}\label{sec:intro}`,
        F,
      );
      assert.strictEqual(targets[0].label?.name, "sec:intro");
    });

    test("attaches a label written inside the heading braces", () => {
      const { targets } = parseLabels(
        String.raw`\section{Intro\label{sec:intro}}`,
        F,
      );
      assert.strictEqual(targets[0].label?.name, "sec:intro");
    });

    test("sees through a trailing comment, the common `\\section{X}%` idiom", () => {
      const { targets } = parseLabels(
        doc(String.raw`\section{Intro}% keep`, String.raw`\label{sec:intro}`),
        F,
      );
      assert.strictEqual(targets[0].label?.name, "sec:intro");
    });

    test("does NOT attach a label separated by real content", () => {
      // Claiming a distant label would let a heading rename a figure's label
      // out from under every reference to that figure.
      const { targets } = parseLabels(
        doc(
          String.raw`\section{Intro}`,
          "Some prose.",
          String.raw`\label{fig:plot}`,
        ),
        F,
      );
      assert.strictEqual(targets[0].label, undefined);
    });

    test("does not attach the *next* heading's label", () => {
      const { targets } = parseLabels(
        doc(
          String.raw`\section{One}`,
          String.raw`\section{Two}`,
          String.raw`\label{sec:two}`,
        ),
        F,
      );
      assert.strictEqual(targets[0].label, undefined);
      assert.strictEqual(targets[1].label?.name, "sec:two");
    });
  });

  suite("float targets", () => {
    /** The single float parsed from a source. */
    const float = (src: string) =>
      parseLabels(src, F).targets.find((t) => t.kind === "float");

    test("names a figure after the file it includes, not its caption", () => {
      // The filename is stable and unique; a caption is prose that gets reworded.
      const target = float(
        doc(
          String.raw`\begin{figure}`,
          String.raw`  \includegraphics[width=\textwidth]{figures/test-architecture}`,
          String.raw`  \caption{An overview of how everything fits together}`,
          String.raw`\end{figure}`,
        ),
      );
      assert.strictEqual(target?.command, "figure");
      assert.strictEqual(target?.includeName, "test-architecture");
    });

    test("strips directories and any asset extension from the include path", () => {
      const cases: ReadonlyArray<readonly [string, string]> = [
        [String.raw`\includegraphics{test-architecture}`, "test-architecture"],
        [
          String.raw`\includegraphics{figures/test-architecture.pdf}`,
          "test-architecture",
        ],
        [
          String.raw`\includegraphics{./img/deep/test-architecture.png}`,
          "test-architecture",
        ],
        [
          String.raw`\input{figures/test-architecture.tex}`,
          "test-architecture",
        ],
        [String.raw`\input{figures/test-architecture}`, "test-architecture"],
      ];
      for (const [include, expected] of cases) {
        const target = float(
          doc(
            String.raw`\begin{figure}`,
            `  ${include}`,
            String.raw`\end{figure}`,
          ),
        );
        assert.strictEqual(target?.includeName, expected, include);
      }
    });

    test("falls back to the caption when nothing is included", () => {
      const target = float(
        doc(
          String.raw`\begin{table}`,
          String.raw`  \caption{Measured Results}`,
          String.raw`\end{table}`,
        ),
      );
      assert.deepStrictEqual(
        [target?.command, target?.includeName, target?.titleText],
        ["table", undefined, "Measured Results"],
      );
    });

    test("reads both forms of \\caption[short]{long}", () => {
      const target = float(
        doc(
          String.raw`\begin{table}`,
          String.raw`  \caption[Measured results]{Measured results of the second run}`,
          String.raw`\end{table}`,
        ),
      );
      assert.deepStrictEqual(
        [target?.shortCaption, target?.titleText],
        ["Measured results", "Measured results of the second run"],
      );
    });

    test("leaves shortCaption unset when the caption has no optional argument", () => {
      const target = float(
        doc(
          String.raw`\begin{table}`,
          String.raw`  \caption{Measured Results}`,
          String.raw`\end{table}`,
        ),
      );
      assert.strictEqual(target?.shortCaption, undefined);
    });

    test("matches the closing bracket of a short caption rather than the first one", () => {
      // Both of these contain a `]` that does not end the optional argument.
      const cases: ReadonlyArray<readonly [string, string]> = [
        [
          String.raw`\caption[Values in $[0,1]$]{Long}`,
          String.raw`Values in $[0,1]$`,
        ],
        [
          String.raw`\caption[After \cite[p.~5]{x}]{Long}`,
          String.raw`After \cite[p.~5]{x}`,
        ],
      ];
      for (const [caption, expected] of cases) {
        const target = float(
          doc(
            String.raw`\begin{table}`,
            `  ${caption}`,
            String.raw`\end{table}`,
          ),
        );
        assert.deepStrictEqual(
          [target?.shortCaption, target?.titleText],
          [expected, "Long"],
          caption,
        );
      }
    });

    test("still anchors the insert point after the whole caption", () => {
      const src = doc(
        String.raw`\begin{table}`,
        String.raw`  \caption[Short]{The long form}`,
        String.raw`\end{table}`,
      );
      const target = float(src);
      assert.ok(target);
      assert.ok(
        src
          .slice(0, target.insertOffset)
          .endsWith(String.raw`\caption[Short]{The long form}`),
      );
    });

    test("recognises tables, listings and algorithms, and normalises starred forms", () => {
      for (const [environment, expected] of [
        ["figure", "figure"],
        ["figure*", "figure"],
        ["wrapfigure", "wrapfigure"],
        ["sidewaysfigure", "sidewaysfigure"],
        ["table", "table"],
        ["table*", "table"],
        ["longtable", "longtable"],
        ["xltabular", "xltabular"],
        ["wraptable", "wraptable"],
        ["sidewaystable", "sidewaystable"],
        ["lstlisting", "lstlisting"],
        ["algorithm", "algorithm"],
      ] as const) {
        const target = float(
          doc(
            `\\begin{${environment}}`,
            String.raw`\caption{X}`,
            `\\end{${environment}}`,
          ),
        );
        assert.strictEqual(target?.command, expected, environment);
      }
    });

    test("reads a page-breaking table through its mandatory arguments", () => {
      // `\begin{xltabular}{\textwidth}{lXl}` puts two groups between the
      // environment name and the body, and its caption ends a table row rather
      // than a line. Neither may hide the caption or the label.
      const target = float(
        doc(
          String.raw`\begin{xltabular}{\textwidth}{lXl}`,
          String.raw`  \caption{Measured results}\\`,
          String.raw`  \label{fig:testing}`,
          String.raw`  a & b & c \\`,
          String.raw`\end{xltabular}`,
        ),
      );
      assert.strictEqual(target?.command, "xltabular");
      assert.strictEqual(target?.titleText, "Measured results");
      assert.strictEqual(target?.label?.name, "fig:testing");
    });

    test("reads a wrapfigure through its optional and mandatory arguments", () => {
      // `[12]` is a line count, not an option list, and must not be mistaken for
      // a `label=` declaration that would mark the float as hand-labelled.
      const target = float(
        doc(
          String.raw`\begin{wrapfigure}[12]{r}{0.4\textwidth}`,
          String.raw`  \includegraphics{figures/test-architecture.pdf}`,
          String.raw`  \caption{How the parts fit together}`,
          String.raw`\end{wrapfigure}`,
        ),
      );
      assert.strictEqual(target?.command, "wrapfigure");
      assert.strictEqual(target?.includeName, "test-architecture");
    });

    test("picks up a label already inside the environment", () => {
      const target = float(
        doc(
          String.raw`\begin{figure}`,
          String.raw`  \includegraphics{figures/plot}`,
          String.raw`  \caption{A plot}`,
          String.raw`  \label{fig:plot}`,
          String.raw`\end{figure}`,
        ),
      );
      assert.strictEqual(target?.label?.name, "fig:plot");
    });

    test("anchors the insert point after the caption, so numbering is right", () => {
      // LaTeX numbers a float at its \caption; a label before it picks up the
      // number of whatever was numbered previously.
      const src = doc(
        String.raw`\begin{figure}`,
        String.raw`  \includegraphics{figures/plot}`,
        String.raw`  \caption{A plot}`,
        String.raw`\end{figure}`,
      );
      const target = float(src);
      assert.ok(target);
      assert.ok(
        src
          .slice(0, target.insertOffset)
          .endsWith(String.raw`\caption{A plot}`),
      );
      // And it lines up with the caption's own indentation.
      assert.strictEqual(target.indent, "  ");
    });

    test("anchors before \\end when the float has no caption", () => {
      const src = doc(
        String.raw`\begin{figure}`,
        String.raw`  \includegraphics{figures/plot}`,
        String.raw`\end{figure}`,
      );
      const target = float(src);
      assert.ok(target);
      assert.ok(
        src
          .slice(0, target.insertOffset)
          .endsWith(String.raw`\includegraphics{figures/plot}`),
      );
    });

    test("skips a listing that declares its label in the option list", () => {
      // `\begin{lstlisting}[label={lst:x}]` is already labelled, in a form this
      // extension cannot manage; adding a second label would be wrong.
      const target = float(
        doc(
          String.raw`\begin{lstlisting}[caption={Code}, label={lst:code}]`,
          "x = 1",
          String.raw`\end{lstlisting}`,
        ),
      );
      assert.strictEqual(target, undefined);
    });

    test("matches \\end by depth, so a nested block does not close the outer one", () => {
      // Floats cannot legally nest in LaTeX, so this is defensive: the scan
      // must not mistake an inner `\end{figure}` for the outer one's and end
      // up pairing every later `\begin` with the wrong `\end`.
      const src = doc(
        String.raw`\begin{figure}`,
        String.raw`  \begin{figure}\caption{Inner}\end{figure}`,
        String.raw`  \caption{Outer}`,
        String.raw`\end{figure}`,
      );
      const [target] = parseLabels(src, F).targets;
      assert.strictEqual(
        target.endOffset,
        src.length,
        "the outer float spans the whole block",
      );
    });

    test("keeps the insert point inside a float written on one line", () => {
      // End-of-line would land after `\end{figure}`, outside the environment.
      const src = String.raw`\begin{figure}\caption{Fig}\end{figure}`;
      const target = float(src);
      assert.ok(target);
      assert.ok(
        src.slice(0, target.insertOffset).endsWith(String.raw`\caption{Fig}`),
      );
    });

    test("ignores a commented-out float", () => {
      const targets = parseLabels(
        doc(
          String.raw`% \begin{figure}`,
          String.raw`% \caption{Hidden}`,
          String.raw`% \end{figure}`,
        ),
        F,
      ).targets;
      assert.deepStrictEqual(targets, []);
    });

    test("skips an environment that is never closed", () => {
      assert.deepStrictEqual(
        parseLabels(String.raw`\begin{figure}\caption{X}`, F).targets,
        [],
      );
    });

    test("targets are returned in source order, headings and floats interleaved", () => {
      const targets = parseLabels(
        doc(
          String.raw`\section{One}`,
          String.raw`\begin{figure}\caption{Fig}\end{figure}`,
          String.raw`\section{Two}`,
        ),
        F,
      ).targets;
      assert.deepStrictEqual(
        targets.map((t) => [t.kind, t.titleText]),
        [
          ["heading", "One"],
          ["float", "Fig"],
          ["heading", "Two"],
        ],
      );
    });
  });

  suite("label definitions", () => {
    test("records the exact range of the label name", () => {
      //        0123456789...
      const { labels } = parseLabels(String.raw`\label{sec:a}`, F);
      assert.deepStrictEqual(
        [
          labels[0].name,
          labels[0].line,
          labels[0].character,
          labels[0].endCharacter,
        ],
        ["sec:a", 0, 7, 12],
      );
    });

    test("trims surrounding whitespace and points at the first real character", () => {
      const { labels } = parseLabels(String.raw`\label{  sec:a  }`, F);
      assert.deepStrictEqual(
        [labels[0].name, labels[0].character],
        ["sec:a", 9],
      );
    });

    test("collects labels that belong to floats, not only to headings", () => {
      // These are not managed, but they still occupy a name and can be
      // referenced, so the index must know about them.
      const { labels } = parseLabels(
        doc(
          String.raw`\begin{figure}\label{fig:plot}\end{figure}`,
          String.raw`\label{eq:euler}`,
        ),
        F,
      );
      assert.deepStrictEqual(
        labels.map((l) => l.name),
        ["fig:plot", "eq:euler"],
      );
    });

    test("ignores commented labels", () => {
      const { labels } = parseLabels(String.raw`% \label{hidden}`, F);
      assert.deepStrictEqual(labels, []);
    });

    suite("empty labels", () => {
      // An empty `\label{}` is a slot the user opened but has not named. It must
      // be recorded, or the target looks unlabelled and a SECOND label gets
      // inserted above it.
      test("an empty label is recorded, with the group as its name range", () => {
        const src = String.raw`\label{}`;
        const [label] = parseLabels(src, F).labels;
        assert.strictEqual(label.name, "");
        assert.strictEqual(src.slice(label.nameStart, label.nameEnd), "");
        assert.strictEqual(label.nameStart, src.indexOf("{") + 1);
      });

      test("a whitespace-only label spans the whole group, so filling replaces the spaces", () => {
        const src = String.raw`\label{   }`;
        const [label] = parseLabels(src, F).labels;
        assert.strictEqual(label.name, "");
        assert.strictEqual(src.slice(label.nameStart, label.nameEnd), "   ");
      });

      test("a heading with an empty label is NOT treated as unlabelled", () => {
        const { targets } = parseLabels(
          doc(String.raw`\section{Introduction}`, String.raw`\label{}`),
          F,
        );
        assert.ok(
          targets[0].label,
          "the empty label is attached to the heading",
        );
        assert.strictEqual(targets[0].label?.name, "");
      });

      test("an empty label inside a float is attached too", () => {
        const { targets } = parseLabels(
          doc(
            String.raw`\begin{figure}`,
            String.raw`\caption{X}`,
            String.raw`\label{}`,
            String.raw`\end{figure}`,
          ),
          F,
        );
        assert.strictEqual(targets[0].label?.name, "");
      });
    });
  });

  suite("references", () => {
    test("recognises the plain, hyperref, cleveref and varioref families", () => {
      for (const command of [
        "ref",
        "pageref",
        "eqref",
        "autoref",
        "nameref",
        "vref",
        "cref",
        "Cref",
        "cpageref",
        "labelcref",
      ]) {
        const { references } = parseLabels(`\\${command}{sec:a}`, F);
        assert.deepStrictEqual(
          references.map((r) => [r.command, r.name]),
          [[command, "sec:a"]],
          `\\${command}`,
        );
      }
    });

    test("splits a cleveref list into one reference per name, with exact columns", () => {
      //                                 \cref{sec:a, sec:b}
      const { references } = parseLabels(String.raw`\cref{sec:a, sec:b}`, F);
      assert.deepStrictEqual(
        references.map((r) => [r.name, r.character]),
        [
          ["sec:a", 6],
          ["sec:b", 13],
        ],
      );
    });

    test("reads both endpoints of a range reference", () => {
      const { references } = parseLabels(
        String.raw`\crefrange{sec:a}{sec:z}`,
        F,
      );
      assert.deepStrictEqual(
        references.map((r) => r.name),
        ["sec:a", "sec:z"],
      );
    });

    test("reads \\hyperref from its optional argument, never its link text", () => {
      // `\hyperref[label]{text}` is the one command whose label is not in the
      // first mandatory group; rewriting that group would corrupt prose.
      const { references } = parseLabels(
        String.raw`\hyperref[sec:a]{see the intro}`,
        F,
      );
      assert.deepStrictEqual(
        references.map((r) => [r.name, r.command]),
        [["sec:a", "hyperref"]],
      );
    });

    test("skips optional arguments before the label", () => {
      const { references } = parseLabels(String.raw`\cref[options]{sec:a}`, F);
      assert.deepStrictEqual(
        references.map((r) => r.name),
        ["sec:a"],
      );
    });

    test("ignores references inside comments", () => {
      const { references } = parseLabels(
        doc(String.raw`% \ref{hidden}`, String.raw`\ref{real}`),
        F,
      );
      assert.deepStrictEqual(
        references.map((r) => r.name),
        ["real"],
      );
    });

    test("does not treat a \\label as a reference", () => {
      const { references } = parseLabels(String.raw`\label{sec:a}`, F);
      assert.deepStrictEqual(references, []);
    });
  });

  suite("insert anchor", () => {
    test("anchors at the end of the heading line", () => {
      const src = doc(String.raw`\section{Intro}`, "body");
      const { targets } = parseLabels(src, F);
      assert.strictEqual(
        src.slice(0, targets[0].insertOffset),
        String.raw`\section{Intro}`,
      );
    });

    test("anchors past the closing brace when a title spans lines", () => {
      // Anchoring on the command's line would drop the label inside the title.
      const src = doc(
        String.raw`\section{A very`,
        String.raw`long title}`,
        "body",
      );
      const { targets } = parseLabels(src, F);
      assert.strictEqual(
        src.slice(0, targets[0].insertOffset),
        doc(String.raw`\section{A very`, String.raw`long title}`),
      );
    });

    test("anchors after a trailing comment so the comment keeps its line", () => {
      const src = doc(String.raw`\section{Intro}% note`, "body");
      const { targets } = parseLabels(src, F);
      assert.strictEqual(
        src.slice(0, targets[0].insertOffset),
        String.raw`\section{Intro}% note`,
      );
    });
  });

  test("empty input yields nothing at all", () => {
    assert.deepStrictEqual(parseLabels("", F), {
      targets: [],
      labels: [],
      references: [],
    });
  });
});
