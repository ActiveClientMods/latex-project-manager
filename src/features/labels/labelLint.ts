import type { LabelDefinition, LabelTarget } from "../../model/labelTypes.js";
import type { LabelFileSlice } from "../../model/labelIndex.js";
import {
  desiredLabelName,
  slugSource,
  type LabelPlanOptions,
} from "./labelPlanner.js";

// Label *quality* checks, as opposed to the link-integrity checks in
// labelDiagnostics.ts. Those answer "is this broken?"; these answer "does this
// follow the convention?", which is a matter of taste — hence a strictness dial
// rather than a boolean.
//
// The levels are cumulative and chosen so that each one is defensible on its
// own terms:
//
//   lenient  — only things that are objectively wrong: a label with no name, a
//              bare prefix, characters LaTeX will choke on. Nothing here is a
//              style opinion, so it is safe to leave on in any project.
//   standard — adds convention: a numbered heading or float should carry a
//              label, and its prefix should match what it is labelling. Both are
//              checkable without guessing at wording.
//   strict   — adds the 1:1 rule: the slug must be the one this extension would
//              have generated from the title. Right for a document started under
//              it, punitive for one adopted halfway through — which is why it is
//              not the default, and why every finding carries a quick fix.
//
// No `vscode` import: every rule is unit-testable on its own.

/** How much of a convention a project wants enforced. */
export type LabelStrictness = "off" | "lenient" | "standard" | "strict";

const LEVEL: Readonly<Record<LabelStrictness, number>> = {
  off: 0,
  lenient: 1,
  standard: 2,
  strict: 3,
};

/** Codes so a category can be filtered or suppressed in the Problems panel. */
export const enum LabelIssueCode {
  Empty = "empty-label",
  PrefixOnly = "prefix-only-label",
  InvalidCharacters = "invalid-label-characters",
  Missing = "missing-label",
  WrongPrefix = "wrong-label-prefix",
  Mismatch = "label-title-mismatch",
}

/** One finding, positioned for a diagnostic and carrying its own fix. */
export interface LabelIssue {
  readonly code: LabelIssueCode;
  readonly message: string;
  readonly filePath: string;
  readonly line: number;
  readonly character: number;
  readonly endCharacter: number;
  /** The name the label should have; drives the rename / insert quick fix. */
  readonly suggestion?: string;
  /** The offending label's current name, when it has one. */
  readonly labelName?: string;
  /** 0-based line of the heading or float, for an insert fix. */
  readonly targetLine?: number;
}

/** Everything a lint pass needs about one file. */
export interface LabelLintContext {
  readonly filePath: string;
  readonly slice: LabelFileSlice;
  readonly strictness: LabelStrictness;
  readonly options: LabelPlanOptions;
  /**
   * Which commands and environments must carry a label at `standard` and above.
   *
   * `\paragraph` and `\subsubsection` are absent by default: they are numbered
   * but almost never referenced, and demanding a label on each would bury the
   * findings that matter.
   */
  readonly requireLabelOn: ReadonlySet<string>;
  /**
   * True when the user has explicitly taken a label back from the extension.
   *
   * This is the suppression mechanism, and it reuses the lifecycle state that
   * already means "I overruled you, leave it alone" rather than inventing a
   * second one. Released labels are exempt from the convention checks, never
   * from the objectively-broken ones.
   */
  readonly isReleased: (name: string) => boolean;
}

/** Characters that break a label name, in LaTeX or in this extension's own scans. */
const INVALID_LABEL_CHARACTER = /[\s%#\\{}~$^&,]/;

/** A `-2`, `-3`, … suffix added to keep a generated slug unique. */
const UNIQUIFIER = /-\d+$/;

/**
 * Check one file's labels.
 *
 * @returns Findings in source order, at most one per label or target — a label
 *          that is both wrongly prefixed and wrongly worded reports once, since
 *          a single rename fixes both.
 */
export function lintLabels(context: LabelLintContext): LabelIssue[] {
  const level = LEVEL[context.strictness] ?? 0;
  if (level === 0) {
    return [];
  }

  const issues: LabelIssue[] = [];
  const targetOf = new Map<LabelDefinition, LabelTarget>();
  for (const target of context.slice.targets) {
    if (target.label) {
      targetOf.set(target.label, target);
    }
  }

  // ---- lenient: labels that are broken on their own terms ----------------
  for (const label of context.slice.labels) {
    const target = targetOf.get(label);
    const suggestion = target
      ? desiredLabelName(target, context.options)
      : undefined;

    if (label.name === "") {
      issues.push({
        code: LabelIssueCode.Empty,
        message: suggestion
          ? `\\label{} has no name. LaTeX will warn, and every \\ref to it typesets as "??". Expected \\label{${suggestion}}.`
          : '\\label{} has no name. LaTeX will warn, and every \\ref to it typesets as "??".',
        ...positionOf(label, context.filePath),
        suggestion,
        labelName: "",
        targetLine: target?.line,
      });
      continue;
    }

    if (isPrefixOnly(label.name)) {
      issues.push({
        code: LabelIssueCode.PrefixOnly,
        message: suggestion
          ? `\\label{${label.name}} is a bare prefix with no name after the colon. Expected \\label{${suggestion}}.`
          : `\\label{${label.name}} is a bare prefix with no name after the colon.`,
        ...positionOf(label, context.filePath),
        suggestion,
        labelName: label.name,
        targetLine: target?.line,
      });
      continue;
    }

    if (INVALID_LABEL_CHARACTER.test(label.name)) {
      issues.push({
        code: LabelIssueCode.InvalidCharacters,
        message:
          `\\label{${label.name}} contains a character that does not belong in a label ` +
          "(whitespace, or one of % # \\ { } ~ $ ^ & ,). A comma in particular splits the name when " +
          "cleveref reads \\cref{a,b}.",
        ...positionOf(label, context.filePath),
        suggestion,
        labelName: label.name,
        targetLine: target?.line,
      });
      continue;
    }

    if (level < LEVEL.standard || context.isReleased(label.name)) {
      continue;
    }

    // ---- standard / strict: convention -----------------------------------
    if (!target || !suggestion) {
      // A label on something this parser does not model — an `equation`, a
      // theorem, an enumerate item. There is no title to compare it against, so
      // there is nothing to say about it.
      continue;
    }

    // Generation refuses to touch an unnumbered heading, so insisting its label
    // carry the generated name would hold it to a rule we do not apply ourselves.
    if (
      target.kind === "heading" &&
      target.starred &&
      !context.options.includeStarred
    ) {
      continue;
    }

    const issue =
      level >= LEVEL.strict
        ? mismatchIssue(label, target, context)
        : prefixIssue(label, target, suggestion, context);
    if (issue) {
      issues.push(issue);
    }
  }

  // ---- standard: targets carrying no label at all ------------------------
  if (level >= LEVEL.standard) {
    for (const target of context.slice.targets) {
      if (target.label || !context.requireLabelOn.has(target.command)) {
        continue;
      }
      // An unnumbered heading typesets its \ref as "??", so demanding a label on
      // one only makes sense if the user has opted into labelling them.
      if (
        target.kind === "heading" &&
        target.starred &&
        !context.options.includeStarred
      ) {
        continue;
      }
      const suggestion = desiredLabelName(target, context.options);
      issues.push({
        code: LabelIssueCode.Missing,
        message: `\\${target.command} has no \\label, so nothing can \\ref it. Expected \\label{${suggestion}}.`,
        filePath: context.filePath,
        line: target.line,
        character: target.character,
        endCharacter: target.character + target.command.length + 1,
        suggestion,
        targetLine: target.line,
      });
    }
  }

  return issues.sort((a, b) => a.line - b.line || a.character - b.character);
}

/** `sec:` — a prefix with nothing after it. Also catches a bare `:`. */
function isPrefixOnly(name: string): boolean {
  return name.endsWith(":") || name.startsWith(":");
}

/** At `standard`: only the prefix has to agree with what is being labelled. */
function prefixIssue(
  label: LabelDefinition,
  target: LabelTarget,
  suggestion: string,
  context: LabelLintContext,
): LabelIssue | undefined {
  const expected = suggestion.slice(0, suggestion.indexOf(":"));
  const actual = label.name.includes(":")
    ? label.name.slice(0, label.name.indexOf(":"))
    : undefined;
  if (actual === expected) {
    return undefined;
  }

  return {
    code: LabelIssueCode.WrongPrefix,
    message:
      actual === undefined
        ? `\\label{${label.name}} has no prefix. A \\${target.command} is labelled "${expected}:".`
        : `\\label{${label.name}} is prefixed "${actual}:" but labels a \\${target.command}, which uses "${expected}:".`,
    ...positionOf(label, context.filePath),
    suggestion: `${expected}:${label.name.includes(":") ? label.name.slice(label.name.indexOf(":") + 1) : label.name}`,
    labelName: label.name,
    targetLine: target.line,
  };
}

/** At `strict`: the whole name has to be the one generation would produce. */
function mismatchIssue(
  label: LabelDefinition,
  target: LabelTarget,
  context: LabelLintContext,
): LabelIssue | undefined {
  if (
    acceptedNames(target, context.options).has(
      label.name.replace(UNIQUIFIER, ""),
    )
  ) {
    return undefined;
  }

  const suggestion = desiredLabelName(target, context.options);
  return {
    code: LabelIssueCode.Mismatch,
    message:
      `\\label{${label.name}} does not match its \\${target.command}. ` +
      `Expected \\label{${suggestion}}, derived from "${shorten(slugSource(target))}".`,
    ...positionOf(label, context.filePath),
    suggestion,
    labelName: label.name,
    targetLine: target.line,
  };
}

/**
 * Every name a target may legitimately carry under `strict`.
 *
 * A float has up to three defensible slug sources — the file it includes, its
 * short caption and its long one — and generation only prefers the first
 * available. Insisting on that preference would flag a perfectly descriptive
 * label drawn from one of the others, so every one of them is accepted.
 */
function acceptedNames(
  target: LabelTarget,
  options: LabelPlanOptions,
): Set<string> {
  const names = new Set<string>();
  // Drop one source at a time, so each fallback in `slugSource` gets its turn.
  const fallbacks: Partial<LabelTarget>[] = [
    {},
    { includeName: undefined },
    { includeName: undefined, shortCaption: undefined },
  ];
  for (const fallback of fallbacks) {
    names.add(desiredLabelName({ ...target, ...fallback }, options));
  }
  return names;
}

function positionOf(
  label: LabelDefinition,
  filePath: string,
): { filePath: string; line: number; character: number; endCharacter: number } {
  return {
    filePath,
    line: label.line,
    character: label.character,
    // An empty `\label{}` has a zero-width name range, which VS Code renders as
    // an invisible squiggle; widen it by one so the finding is clickable.
    endCharacter: Math.max(label.endCharacter, label.character + 1),
  };
}

function shorten(text: string, max = 50): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
