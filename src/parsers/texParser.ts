import type { Citation } from "../model/types.js";
import {
  buildLineIndex,
  getLineText,
  offsetToPosition,
  type LineIndex,
} from "../util/position.js";
import { blankComments, nextGroup, splitCommaList } from "./latexScanner.js";

// `.tex` citation parser.
//
// A regex locates each `\...cite...` command; the argument list after it is then
// walked with the shared scanner in `latexScanner.ts`. A single regex cannot do
// this correctly because biblatex's *multicite* commands take a REPEATING
// sequence of optional arguments and key groups:
//
//   \cites[S.~12-22]{key1}[S.~1]{key2}
//   \cites[S.~12-22]{key1}{key2}
//   \cites(pre)(post)[a][b]{key1}[c]{key2}
//
// Repetition is applied only to the known multicite commands. For ordinary
// commands exactly one key group is consumed, so `\cite{a}{b}` does not
// mistake the following brace group for citation keys.

const CITE_COMMAND = /\\([A-Za-z]*cite[A-Za-z]*)/gi;

/** biblatex commands that accept a repeating `[opt]...{keys}` sequence. */
const MULTICITE_COMMANDS = new Set([
  "cites",
  "parencites",
  "textcites",
  "smartcites",
  "autocites",
  "footcites",
  "footcitetexts",
  "supercites",
  "fullcites",
  "notecites",
  "pnotecites",
  "fnotecites",
  "volcites",
  "avolcites",
]);

/** Commands that contain "cite" but take no citation keys. */
const NON_CITING_COMMANDS = new Set(["citestyle", "citereset", "citeresetall"]);

/**
 * Parse all citations in a `.tex` file's text.
 *
 * @param text     Raw file contents.
 * @param filePath Absolute path, stamped onto each returned citation.
 */
export function parseTex(text: string, filePath: string): Citation[] {
  // Blank out comments first so `% \cite{ignored}` is not counted, while
  // keeping every offset identical (comments are replaced space-for-space).
  const clean = blankComments(text);
  const lineIndex = buildLineIndex(text);
  const citations: Citation[] = [];

  CITE_COMMAND.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CITE_COMMAND.exec(clean)) !== null) {
    const command = match[1];
    if (NON_CITING_COMMANDS.has(command.toLowerCase())) {
      continue;
    }
    const multi = MULTICITE_COMMANDS.has(command.toLowerCase());
    let pos = match.index + match[0].length;

    let consumedAny = false;
    for (;;) {
      // Only multicite commands may lead with (multiprenote)(multipostnote),
      // and only before their first key group.
      const group = nextGroup(clean, pos, {
        parens: multi && !consumedAny ? 2 : 0,
      });
      if (!group) {
        break;
      }
      collectKeys(clean, group, command, filePath, lineIndex, citations);
      pos = group.after;
      consumedAny = true;
      if (!multi) {
        break;
      }
    }

    // Resume scanning past everything we consumed.
    if (consumedAny) {
      CITE_COMMAND.lastIndex = pos;
    }
  }

  return citations;
}

/** Split a `{a, b, c}` group into one Citation per key, each with its own column. */
function collectKeys(
  text: string,
  group: { start: number; end: number },
  command: string,
  filePath: string,
  lineIndex: LineIndex,
  out: Citation[],
): void {
  for (const item of splitCommaList(text, group.start, group.end)) {
    // `\nocite{*}` means "everything"; it is not a real key.
    if (item.value === "*") {
      continue;
    }
    const position = offsetToPosition(lineIndex, item.offset);
    out.push({
      key: item.value,
      command,
      filePath,
      line: position.line,
      character: position.character,
      endCharacter: position.character + item.value.length,
      lineText: getLineText(lineIndex, position.line),
    });
  }
}
