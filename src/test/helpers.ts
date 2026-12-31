import * as assert from "assert";
import * as vscode from "vscode";
import type { LatexProjectApi } from "../extension.js";

// Shared helpers for the integration and end-to-end suites.

export const EXTENSION_NAME = "latex-project-manager";

/**
 * Find the extension under test.
 *
 * Located by `packageJSON.name` rather than by publisher-qualified id, because
 * the development host loads it without a publisher prefix.
 */
export function findExtension(): vscode.Extension<LatexProjectApi> | undefined {
  return vscode.extensions.all.find(
    (e) => e.packageJSON?.name === EXTENSION_NAME,
  ) as vscode.Extension<LatexProjectApi> | undefined;
}

/** Activate the extension and return its public API. */
export async function activateExtension(): Promise<LatexProjectApi> {
  const ext = findExtension();
  assert.ok(ext, "extension should be discoverable in the test host");
  return ext.activate();
}

/** Poll until `predicate` holds or the timeout elapses. */
export async function waitFor(
  predicate: () => boolean,
  message = "condition",
  timeoutMs = 10000,
  stepMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  assert.fail(`${message} not met within ${timeoutMs}ms`);
}

/** Close every editor, reverting unsaved changes so fixtures stay pristine. */
export async function closeAllEditors(): Promise<void> {
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}
