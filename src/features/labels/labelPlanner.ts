import type {
  LabelDefinition,
  LabelReference,
  LabelTarget,
} from "../../model/labelTypes.js";
import { DEFAULT_LABEL_PREFIXES } from "../../model/labelTypes.js";
import type { LabelFileSlice } from "../../model/labelIndex.js";
import type { ManagedLabelStore } from "./managedLabelStore.js";
import { slugify, uniquify } from "./slugify.js";

// Decides what the synchronizer should do to one file. Pure: reads a parsed
// slice plus the managed-label store, returns a plan, touches no document.

/** Settings that shape a plan. */
export interface LabelPlanOptions {
  /** `command -> prefix`, e.g. `{ section: 'sec', figure: 'fig' }`. */
  readonly prefixes: Readonly<Record<string, string>>;
  /** Slug length cap, excluding the prefix. `0` disables it. */
  readonly maxLength: number;
  /** Also label unnumbered `\section*{...}` headings. */
  readonly includeStarred: boolean;
  /** Insert labels for targets that have none. */
  readonly autoInsert: boolean;
}

export const DEFAULT_PLAN_OPTIONS: LabelPlanOptions = {
  prefixes: DEFAULT_LABEL_PREFIXES,
  maxLength: 60,
  includeStarred: false,
  autoInsert: true,
};

/**
 * A `\label{...}` to be written.
 *
 * `insert` adds a whole new command; `fill` names an empty `\label{}` the user
 * already typed. Both are expressed as a replacement of `[offset, endOffset)` —
 * equal for an insert — so the synchronizer has one edit path for both.
 */
export interface LabelInsertion {
  readonly kind: "insert" | "fill";
  readonly target: LabelTarget;
  /** The full label name, prefix included. */
  readonly name: string;
  /** Absolute offset where the replaced range starts. */
  readonly offset: number;
  /** Absolute offset where it ends; equal to `offset` for an insert. */
  readonly endOffset: number;
  /** The exact text to write. Newlines are rewritten to the document's EOL. */
  readonly text: string;
}

/** A generated label whose target text no longer matches it. */
export interface LabelRename {
  readonly from: string;
  readonly to: string;
  /** Sectioning command or float environment the label belongs to. */
  readonly command: string;
  /** 0-based line of the target, for display. */
  readonly line: number;
  /** The `\label{...}` holding the old name. */
  readonly definition: LabelDefinition;
  /** Every reference to the old name, workspace-wide. */
  readonly references: readonly LabelReference[];
  /** The target text the new name was derived from. */
  readonly headingText: string;
}

/** Everything to apply for one file, plus the labels already correct. */
export interface LabelPlan {
  readonly insertions: readonly LabelInsertion[];
  readonly renames: readonly LabelRename[];
  /** Managed labels found in sync; the store refreshes its cached text. */
  readonly inSync: readonly { name: string; headingText: string }[];
}

export const EMPTY_PLAN: LabelPlan = {
  insertions: [],
  renames: [],
  inSync: [],
};

/** True when a plan would change nothing. */
export function isEmptyPlan(plan: LabelPlan): boolean {
  return plan.insertions.length === 0 && plan.renames.length === 0;
}

/** What the planner needs to know about the world outside this file. */
export interface LabelPlanContext {
  readonly filePath: string;
  /** Workspace-relative path, stored on adopted records. */
  readonly relPath: string;
  readonly slice: LabelFileSlice;
  /** Every label name defined anywhere in the workspace. */
  readonly definedNames: ReadonlySet<string>;
  /** How many places define a name; >1 makes a rename ambiguous. */
  readonly definitionCount: (name: string) => number;
  /** Every reference to a name, workspace-wide. */
  readonly referencesTo: (name: string) => readonly LabelReference[];
  readonly store: ManagedLabelStore;
  /**
   * Lines touched by the edit that triggered this pass. `undefined` means
   * "consider every target", used only by explicit, user-invoked passes.
   */
  readonly touchedLines?: ReadonlySet<number>;
  readonly options: LabelPlanOptions;
}

/**
 * Work out what to insert and what to rename for one file.
 *
 * A target is in exactly one of three situations:
 *
 *  1. No label, or an empty `\label{}` — a candidate for generation, but only if
 *     the user just touched it (see `shouldInsert`).
 *  2. A label we generated — the only case we may rewrite. Recompute the slug
 *     and, if it differs, plan a rename plus every reference to the old name.
 *  3. Any other label — hand-written or released. Never touched, but its name
 *     still counts as taken so a generated slug cannot collide with it.
 */
export function planLabels(context: LabelPlanContext): LabelPlan {
  const { slice, options, store } = context;

  const insertions: LabelInsertion[] = [];
  const renames: LabelRename[] = [];
  const inSync: { name: string; headingText: string }[] = [];
  // Names claimed during this pass, so two new targets in one edit cannot be
  // given the same slug.
  const claimed = new Set<string>();

  for (const target of slice.targets) {
    // A starred heading is unnumbered, so `\ref` to it renders as "??" — a
    // generated label there would be actively misleading. Floats are never
    // starred in this sense.
    if (
      target.kind === "heading" &&
      target.starred &&
      !options.includeStarred
    ) {
      continue;
    }

    const desiredBase = desiredLabelName(target, options);

    // No label at all, or an empty `\label{}` waiting to be named. Filling the
    // empty one in place is what stops a second label being inserted above it.
    if (!target.label || target.label.name === "") {
      if (!shouldInsert(target, context)) {
        continue;
      }
      const name = uniquify(desiredBase, union(context.definedNames, claimed));
      claimed.add(name);
      insertions.push(
        target.label
          ? {
              kind: "fill",
              target,
              name,
              offset: target.label.nameStart,
              endOffset: target.label.nameEnd,
              text: name,
            }
          : {
              kind: "insert",
              target,
              name,
              offset: target.insertOffset,
              endOffset: target.insertOffset,
              text: `\n${target.indent}\\label{${name}}`,
            },
      );
      continue;
    }

    const current = target.label.name;
    const record = store.get(current);

    if (!record || record.state === "released") {
      continue; // not ours, or handed back to the user
    }

    if (current === desiredBase) {
      inSync.push({ name: current, headingText: slugSource(target) });
      continue;
    }

    // A name defined in two places cannot be renamed unambiguously — rewriting
    // references would silently repoint only some of them. The duplicate-label
    // diagnostic covers this instead.
    if (context.definitionCount(current) > 1) {
      continue;
    }

    const taken = union(context.definedNames, claimed);
    taken.delete(current); // its own name is not a collision
    const to = uniquify(desiredBase, taken);
    claimed.add(to);
    renames.push({
      from: current,
      to,
      command: target.command,
      line: target.line,
      definition: target.label,
      references: context.referencesTo(current),
      headingText: slugSource(target),
    });
  }

  return { insertions, renames, inSync };
}

/**
 * Whether a label may be generated for an unlabelled target.
 *
 * Automatic passes carry the lines the user's edit touched, and a target
 * qualifies only if it sits on one of them. That keeps generation tied to "the
 * user is working on this right now" and stops a file watcher, a branch switch,
 * or simply opening a document from mass-inserting labels.
 */
function shouldInsert(target: LabelTarget, context: LabelPlanContext): boolean {
  if (!context.options.autoInsert) {
    return false;
  }
  const { touchedLines } = context;
  if (!touchedLines) {
    return true; // explicit, user-invoked pass
  }
  const lastLine = target.line + countNewlines(target.titleText);
  for (let line = target.line; line <= lastLine; line++) {
    if (touchedLines.has(line)) {
      return true;
    }
  }
  return false;
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      count++;
    }
  }
  return count;
}

/**
 * The text a target's slug is derived from, best source first.
 *
 *  1. The file a float includes. Stable, unique, and already the name the author
 *     uses for that asset.
 *  2. A `\caption[short]{long}`'s short form. Written specifically to stand in
 *     for the long one in the List of Figures, so it is a title by construction.
 *  3. The long caption, or a heading's title.
 *
 * The step from 3 to 2 matters most for tables, which rarely include a file and
 * so used to be named after whatever their caption said in full — a sentence
 * that slugifies into `tab:measured-results-of-the-second-experiment-run-with`
 * and changes every time the wording is polished.
 */
export function slugSource(
  target: Pick<LabelTarget, "titleText" | "shortCaption" | "includeName">,
): string {
  return target.includeName ?? target.shortCaption ?? target.titleText;
}

/**
 * The label a target should have: `<prefix>:<slug>`.
 *
 * Falls back to `untitled` for something with nothing sluggable in it, so the
 * result is never a bare prefix.
 */
export function desiredLabelName(
  target: Pick<
    LabelTarget,
    "command" | "titleText" | "shortCaption" | "includeName"
  >,
  options: LabelPlanOptions = DEFAULT_PLAN_OPTIONS,
): string {
  const prefix =
    options.prefixes[target.command] ??
    DEFAULT_LABEL_PREFIXES[target.command] ??
    "sec";
  const slug = slugify(slugSource(target), { maxLength: options.maxLength });
  return `${prefix}:${slug || "untitled"}`;
}

function union(a: ReadonlySet<string>, b: ReadonlySet<string>): Set<string> {
  const merged = new Set(a);
  for (const value of b) {
    merged.add(value);
  }
  return merged;
}
