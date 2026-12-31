import * as vscode from "vscode";
import type { GlossaryIndex } from "../../model/glossaryIndex.js";

// Reports `\gls{key}` where no declaration for `key` exists — a hard LaTeX
// failure ("Glossary entry 'key' has not been defined").
//
// Severity is Warning rather than Error only because entries can also arrive
// through `\loadglsentries` or a generated `.glsdefs`, which this extension
// cannot see; painting a working document red would be worse than under-stating.

export const GLOSSARY_DIAGNOSTIC_SOURCE = "LaTeX glossary";
export const UNDEFINED_GLOSSARY_CODE = "undefined-glossary-entry";

/**
 * Recompute glossary diagnostics for the whole workspace.
 *
 * Rebuilt wholesale rather than per file: declaring an entry resolves every
 * `\gls` to it everywhere at once, so per-file invalidation would leave stale
 * warnings in files that were not touched.
 */
export function refreshGlossaryDiagnostics(
  collection: vscode.DiagnosticCollection,
  index: GlossaryIndex,
  enabled: boolean,
): void {
  collection.clear();
  if (!enabled) {
    return;
  }

  const byFile = new Map<string, vscode.Diagnostic[]>();

  for (const key of index.getUndefinedKeys()) {
    for (const usage of index.getUsages(key)) {
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(
          usage.line,
          usage.character,
          usage.line,
          usage.endCharacter,
        ),
        `Glossary entry "${key}" is not defined. \\${usage.command} will fail to compile with ` +
          `"Glossary entry '${key}' has not been defined". Add a \\newacronym or \\newglossaryentry for it.`,
        vscode.DiagnosticSeverity.Warning,
      );
      diagnostic.source = GLOSSARY_DIAGNOSTIC_SOURCE;
      diagnostic.code = UNDEFINED_GLOSSARY_CODE;

      const list = byFile.get(usage.filePath);
      if (list) {
        list.push(diagnostic);
      } else {
        byFile.set(usage.filePath, [diagnostic]);
      }
    }
  }

  for (const [filePath, diagnostics] of byFile) {
    collection.set(vscode.Uri.file(filePath), diagnostics);
  }
}
