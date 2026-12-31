import * as vscode from "vscode";
import type { CitationNode } from "./model/types.js";
import type { CitationIndex } from "./model/citationIndex.js";
import type { GlossaryIndex } from "./model/glossaryIndex.js";

// Command IDs are defined once here and reused by the view providers, the
// manager, and the package.json contributions, so they never drift out of sync.

export const REFRESH_COMMAND = "latex-project-manager.refresh";

// Citations
export const GO_TO_USAGE_COMMAND = "latex-project-manager.goToUsage";
export const GO_TO_BIB_DEFINITION_COMMAND =
  "latex-project-manager.goToBibDefinition";
export const COPY_CITATION_KEY_COMMAND =
  "latex-project-manager.copyCitationKey";

// Glossary
export const GO_TO_GLOSSARY_DEFINITION_COMMAND =
  "latex-project-manager.goToGlossaryDefinition";
export const COPY_GLOSSARY_KEY_COMMAND =
  "latex-project-manager.copyGlossaryKey";

// Labels
export const GENERATE_LABELS_COMMAND = "latex-project-manager.generateLabels";
export const APPLY_LABELS_COMMAND = "latex-project-manager.applyLabels";
export const RESUME_LABEL_SYNC_COMMAND =
  "latex-project-manager.resumeLabelSync";

/** Open a file and select the given range, scrolling it into view. */
export async function openLocation(
  filePath: string,
  line: number,
  character: number,
  endCharacter: number,
): Promise<void> {
  const selection = new vscode.Range(
    new vscode.Position(line, character),
    new vscode.Position(line, endCharacter),
  );
  await vscode.window.showTextDocument(vscode.Uri.file(filePath), {
    selection,
    viewColumn: vscode.ViewColumn.Active,
    preserveFocus: false,
  });
}

// ---- Citations ------------------------------------------------------------
//
// Handlers take a CitationNode: the webview posts these node-shaped payloads
// when a row is clicked or a row action is invoked, so one handler serves every
// row type.

/** Jump to a citation occurrence in its `.tex` file. */
export async function goToUsage(node: CitationNode): Promise<void> {
  if (node?.kind !== "citation") {
    return;
  }
  const { filePath, line, character, endCharacter } = node.citation;
  await openLocation(filePath, line, character, endCharacter);
}

/** Jump to where a key is defined in its `.bib` file. */
export async function goToBibDefinition(
  node: CitationNode,
  index: CitationIndex,
): Promise<void> {
  const key = citationKeyOf(node);
  if (!key) {
    return;
  }
  const entry = index.getEntry(key);
  if (!entry) {
    void vscode.window.showWarningMessage(`No .bib entry found for "${key}".`);
    return;
  }
  await openLocation(
    entry.filePath,
    entry.line,
    entry.character,
    entry.endCharacter,
  );
}

/** Copy a node's citation key to the clipboard. */
export async function copyCitationKey(node: CitationNode): Promise<void> {
  const key = citationKeyOf(node);
  if (!key) {
    return;
  }
  await vscode.env.clipboard.writeText(key);
  vscode.window.setStatusBarMessage(`Copied citation key "${key}"`, 3000);
}

/** The citation key a node refers to, if it refers to one at all. */
export function citationKeyOf(node: CitationNode): string | undefined {
  switch (node?.kind) {
    case "entry":
    case "undefinedKey":
      return node.key;
    case "citation":
      return node.citation.key;
    default:
      return undefined;
  }
}

// ---- Glossary -------------------------------------------------------------

/** Jump to where a glossary entry is declared. */
export async function goToGlossaryDefinition(
  key: string,
  index: GlossaryIndex,
): Promise<void> {
  if (!key) {
    return;
  }
  const entry = index.getEntry(key);
  if (!entry) {
    void vscode.window.showWarningMessage(
      `No glossary entry found for "${key}".`,
    );
    return;
  }
  await openLocation(
    entry.filePath,
    entry.line,
    entry.character,
    entry.endCharacter,
  );
}

/** Copy a glossary entry key to the clipboard. */
export async function copyGlossaryKey(key: string): Promise<void> {
  if (!key) {
    return;
  }
  await vscode.env.clipboard.writeText(key);
  vscode.window.setStatusBarMessage(`Copied glossary key "${key}"`, 3000);
}
