import * as vscode from "vscode";
import type { LabelIndex } from "../../model/labelIndex.js";
import type { ManagedLabelStore } from "./managedLabelStore.js";
import {
  lintLabels,
  LabelIssueCode,
  type LabelIssue,
  type LabelLintContext,
} from "./labelLint.js";
import { slugSource } from "./labelPlanner.js";

// Quick fixes for the naming findings.
//
// These are what make `strict` usable on a document that predates the setting.
// Without them the level is a wall of warnings a user can only silence; with
// them each finding is one keystroke from either being fixed or being declared
// intentional — and "intentional" reuses the `released` lifecycle state, so the
// answer is remembered rather than re-asked on the next parse.

export const FIX_LABEL_NAME_COMMAND = "latex-project-manager.fixLabelName";
export const INSERT_LABEL_COMMAND = "latex-project-manager.insertLabel";
export const IGNORE_LABEL_COMMAND = "latex-project-manager.ignoreLabel";

/** Arguments for {@link FIX_LABEL_NAME_COMMAND}. */
export interface FixLabelNameArgs {
  readonly uri: string;
  readonly from: string;
  readonly to: string;
}

/** Arguments for {@link INSERT_LABEL_COMMAND}. */
export interface InsertLabelArgs {
  readonly uri: string;
  /** 0-based line of the heading or float, re-resolved at apply time. */
  readonly targetLine: number;
  readonly name: string;
}

/** Arguments for {@link IGNORE_LABEL_COMMAND}. */
export interface IgnoreLabelArgs {
  readonly name: string;
}

/** How the provider recomputes the findings for one file. */
export type LintContextFor = (
  filePath: string,
) => Omit<LabelLintContext, "filePath" | "slice"> | undefined;

/**
 * Offers a fix for each naming finding under the cursor.
 *
 * The lint is re-run for the requested file rather than read off the
 * diagnostics, because a `vscode.Diagnostic` carries nothing but its range,
 * message and code across to a provider — the suggested name would not survive.
 */
export class LabelCodeActionProvider implements vscode.CodeActionProvider {
  static readonly metadata: vscode.CodeActionProviderMetadata = {
    providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
  };

  constructor(
    private readonly index: LabelIndex,
    private readonly lintContextFor: LintContextFor,
  ) {}

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
  ): vscode.CodeAction[] {
    const filePath = document.uri.fsPath;
    const settings = this.lintContextFor(filePath);
    if (!settings) {
      return [];
    }

    const actions: vscode.CodeAction[] = [];
    for (const issue of lintLabels({
      ...settings,
      filePath,
      slice: this.index.getFile(filePath),
    })) {
      if (issue.line < range.start.line || issue.line > range.end.line) {
        continue;
      }
      actions.push(...this.actionsFor(document, issue));
    }
    return actions;
  }

  private actionsFor(
    document: vscode.TextDocument,
    issue: LabelIssue,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    if (issue.suggestion) {
      actions.push(
        issue.code === LabelIssueCode.Missing || issue.labelName === ""
          ? this.writeAction(document, issue, issue.suggestion)
          : this.renameAction(
              document,
              issue.labelName ?? "",
              issue.suggestion,
            ),
      );
    }

    // A label with a name can be declared intentional. A missing one cannot —
    // there is no name to remember the decision against — so the way to opt out
    // there is the scope settings or a lower strictness.
    if (issue.labelName) {
      actions.push(
        command(
          `Keep \\label{${issue.labelName}} as it is`,
          IGNORE_LABEL_COMMAND,
          [{ name: issue.labelName } satisfies IgnoreLabelArgs],
          'Stops this label being reported or auto-renamed. Reversible with "Resume Automatic Label Sync".',
        ),
      );
    }

    return actions;
  }

  /** Rename an existing, named label plus every reference to it. */
  private renameAction(
    document: vscode.TextDocument,
    from: string,
    to: string,
  ): vscode.CodeAction {
    const references = this.index.getReferences(from).length;
    return command(
      references > 0
        ? `Rename to \\label{${to}} and update ${references} reference${references === 1 ? "" : "s"}`
        : `Rename to \\label{${to}}`,
      FIX_LABEL_NAME_COMMAND,
      [{ uri: document.uri.toString(), from, to } satisfies FixLabelNameArgs],
      "Applies as a single undoable edit across every file.",
      true,
    );
  }

  /** Fill an empty `\label{}`, or insert one a target is missing. */
  private writeAction(
    document: vscode.TextDocument,
    issue: LabelIssue,
    name: string,
  ): vscode.CodeAction {
    return command(
      issue.code === LabelIssueCode.Missing
        ? `Insert \\label{${name}}`
        : `Name this label \\label{${name}}`,
      INSERT_LABEL_COMMAND,
      [
        {
          uri: document.uri.toString(),
          targetLine: issue.targetLine ?? issue.line,
          name,
        } satisfies InsertLabelArgs,
      ],
      undefined,
      true,
    );
  }
}

function command(
  title: string,
  commandId: string,
  args: unknown[],
  tooltip?: string,
  preferred = false,
): vscode.CodeAction {
  const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
  action.command = { command: commandId, title, arguments: args, tooltip };
  action.isPreferred = preferred;
  return action;
}

/**
 * Write a label for the target on `targetLine`.
 *
 * The target is looked up by line at apply time rather than by the offset the
 * finding recorded: a diagnostic can sit in the Problems panel across many
 * edits, and applying a stale offset would splice text into the middle of a
 * sentence.
 */
export async function applyInsertLabel(
  index: LabelIndex,
  store: ManagedLabelStore,
  args: InsertLabelArgs,
): Promise<boolean> {
  const uri = vscode.Uri.parse(args.uri);
  const document = await vscode.workspace.openTextDocument(uri);
  const target = index
    .getTargets(uri.fsPath)
    .find((candidate) => candidate.line === args.targetLine);
  if (!target || index.isDefined(args.name)) {
    return false;
  }

  const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const edit = new vscode.WorkspaceEdit();
  if (target.label) {
    // An empty `\label{}` the user already typed: name it in place, so a second
    // label is not inserted above the one that is already there.
    edit.replace(
      uri,
      new vscode.Range(
        document.positionAt(target.label.nameStart),
        document.positionAt(target.label.nameEnd),
      ),
      args.name,
    );
  } else {
    edit.insert(
      uri,
      document.positionAt(target.insertOffset),
      `${eol}${target.indent}\\label{${args.name}}`,
    );
  }

  if (!(await vscode.workspace.applyEdit(edit))) {
    return false;
  }
  store.adopt(args.name, {
    relPath: vscode.workspace.asRelativePath(uri.fsPath),
    command: target.command,
    headingText: slugSource(target),
  });
  return true;
}
