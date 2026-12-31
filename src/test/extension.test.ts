import * as assert from "assert";
import * as vscode from "vscode";
import {
  APPLY_LABELS_COMMAND,
  COPY_CITATION_KEY_COMMAND,
  COPY_GLOSSARY_KEY_COMMAND,
  GENERATE_LABELS_COMMAND,
  GO_TO_BIB_DEFINITION_COMMAND,
  GO_TO_GLOSSARY_DEFINITION_COMMAND,
  GO_TO_USAGE_COMMAND,
  REFRESH_COMMAND,
  RESUME_LABEL_SYNC_COMMAND,
} from "../commands.js";
import { EXTENSION_NAME, findExtension } from "./helpers.js";

/** The parts of `package.json` this suite asserts against. */
interface ExtensionManifest {
  readonly name: string;
  readonly contributes: {
    readonly views: {
      readonly latexProject: readonly { readonly id: string }[];
    };
    readonly configuration: {
      readonly properties: Readonly<Record<string, unknown>>;
    };
  };
}

/**
 * Smoke-test that the extension actually activates and wires up its
 * contributions inside a real VS Code instance.
 */
suite("Extension activation (integration)", () => {
  test("the extension is present and activates without error", async () => {
    const ext = findExtension();
    assert.ok(ext, "extension should be discoverable in the test host");
    await ext.activate();
    assert.strictEqual(ext.isActive, true);
  });

  test("registers every command on activation", async () => {
    await findExtension()?.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      REFRESH_COMMAND,
      GO_TO_USAGE_COMMAND,
      GO_TO_BIB_DEFINITION_COMMAND,
      COPY_CITATION_KEY_COMMAND,
      GO_TO_GLOSSARY_DEFINITION_COMMAND,
      COPY_GLOSSARY_KEY_COMMAND,
      GENERATE_LABELS_COMMAND,
      APPLY_LABELS_COMMAND,
      RESUME_LABEL_SYNC_COMMAND,
    ]) {
      assert.ok(commands.includes(id), `${id} should be registered`);
    }
  });

  test("contributes all three sidebar views and the settings that drive them", () => {
    // `packageJSON` is typed `any` by the VS Code API, so the shape is pinned
    // here — once, at the boundary — rather than letting `any` leak through
    // every property access below.
    const manifest = findExtension()?.packageJSON as
      ExtensionManifest | undefined;
    assert.ok(manifest, "extension manifest should be readable");
    assert.strictEqual(manifest.name, EXTENSION_NAME);

    const viewIds = manifest.contributes.views.latexProject.map((v) => v.id);
    assert.deepStrictEqual(viewIds, [
      "latexProject.citations",
      "latexProject.glossary",
      "latexProject.labels",
    ]);

    // Every setting the code reads must exist in the manifest, or it silently
    // falls back to the hard-coded default and the UI never shows it.
    const settings = Object.keys(manifest.contributes.configuration.properties);
    for (const key of [
      "latex-project-manager.debounceDelay",
      "latex-project-manager.citations.showOverview",
      "latex-project-manager.glossary.showOverview",
      "latex-project-manager.glossary.diagnostics",
      "latex-project-manager.labels.mode",
      "latex-project-manager.labels.autoInsert",
      "latex-project-manager.labels.syncReferences",
      "latex-project-manager.labels.includeStarred",
      "latex-project-manager.labels.maxLength",
      "latex-project-manager.labels.diagnostics",
      "latex-project-manager.labels.prefixes",
    ]) {
      assert.ok(settings.includes(key), `${key} should be contributed`);
    }
  });

  test("activating twice is safe (idempotent)", async () => {
    const ext = findExtension();
    await ext?.activate();
    await assert.doesNotReject(async () => {
      await ext?.activate();
    });
  });
});
