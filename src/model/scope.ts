// Which files each feature reports on.
//
// The rule that shapes everything here: **scope controls what is reported and
// generated, never what is known.** Excluding a file must not remove its
// `\newacronym`, its `\label` or its `\ref` from the index, because doing so
// manufactures failures that do not exist —
//
//   - drop a declaration  -> every `\gls` to it is reported undefined
//   - drop a `\label`     -> every `\ref` to it is reported dangling
//   - drop a `\ref`       -> a rename stops rewriting it, corrupting the document
//
// so exclusion means "do not count usages here, do not generate labels here, do
// not report problems here", and nothing more. A file you want genuinely unread
// belongs in VS Code's own `files.exclude`, which `findFiles` already honours.
//
// No `vscode` import, so the glob rules are unit-testable on their own.

/** The three things a path can be in or out of scope for. */
export type ScopeFeature = "citations" | "glossary" | "labels";

export const SCOPE_FEATURES: readonly ScopeFeature[] = [
  "citations",
  "glossary",
  "labels",
];

/** A resolved include/exclude pair. */
export interface ScopeRules {
  /** Empty means "every file", which is the default and keeps setup optional. */
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

/** A per-feature override; an absent key inherits the shared rule. */
export interface ScopeOverride {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
}

export const EMPTY_SCOPE_RULES: ScopeRules = { include: [], exclude: [] };

/**
 * Translate one glob into an anchored regular expression.
 *
 * Supports `**`, `*`, `?` and `{a,b}` alternatives — the subset people actually
 * type. Two conveniences deviate from VS Code's own glob handling, both in the
 * direction of "the obvious thing works":
 *
 *   - A pattern with no `/` matches that name in any directory, so `header.tex`
 *     does not silently fail to match `content/header.tex`. Lead with `./` to
 *     mean the workspace root and nowhere else.
 *   - A pattern ending in `/` matches the directory's whole subtree.
 */
export function globToRegExp(glob: string): RegExp {
  const cleaned = glob.replace(/\\/g, "/");
  // An explicit `./` or `/` prefix is how a pattern says "from the root", which
  // is the only way to distinguish `./header.tex` from "any header.tex".
  const rooted = /^\.?\//.test(cleaned);
  const pattern = normalise(cleaned);
  const anchored = rooted || pattern.includes("/") ? pattern : `**/${pattern}`;
  const source = anchored.endsWith("/") ? `${anchored}**` : anchored;

  let out = "";
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "*") {
      if (source[i + 1] === "*") {
        // `**/` spans zero or more directories, so `**/x` also matches a bare
        // `x`. A trailing or bare `**` spans anything at all.
        if (source[i + 2] === "/") {
          out += "(?:[^/]*/)*";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      continue;
    }
    if (ch === "{") {
      const close = source.indexOf("}", i);
      if (close !== -1) {
        const options = source.slice(i + 1, close).split(",");
        out += `(?:${options.map(escapeRegExp).join("|")})`;
        i = close;
        continue;
      }
    }
    out += escapeRegExp(ch);
  }

  return new RegExp(`^${out}$`, process.platform === "win32" ? "i" : "");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Backslashes to forward slashes, and no leading `./` or `/`. */
function normalise(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

/** True when a workspace-relative path matches a glob. */
export function matchesGlob(relPath: string, glob: string): boolean {
  return globToRegExp(glob).test(normalise(relPath));
}

/** A compiled include/exclude pair. */
class CompiledRules {
  private readonly include: RegExp[];
  private readonly exclude: RegExp[];

  constructor(rules: ScopeRules) {
    this.include = rules.include.map(globToRegExp);
    this.exclude = rules.exclude.map(globToRegExp);
  }

  matches(path: string): boolean {
    // An empty include list means "everything", so a project that never
    // configures anything behaves exactly as it did before scoping existed.
    if (
      this.include.length > 0 &&
      !this.include.some((pattern) => pattern.test(path))
    ) {
      return false;
    }
    return !this.exclude.some((pattern) => pattern.test(path));
  }
}

/**
 * The resolved scope for all three features.
 *
 * Built once per settings change and consulted per file, which is why the globs
 * are compiled up front rather than on every lookup.
 */
export class Scope {
  private readonly compiled: Record<ScopeFeature, CompiledRules>;
  /** Identifies this configuration, so an unchanged settings write is a no-op. */
  readonly signature: string;

  private constructor(resolved: Record<ScopeFeature, ScopeRules>) {
    this.compiled = {
      citations: new CompiledRules(resolved.citations),
      glossary: new CompiledRules(resolved.glossary),
      labels: new CompiledRules(resolved.labels),
    };
    this.signature = SCOPE_FEATURES.map(
      (feature) =>
        `${feature}:${resolved[feature].include.join("|")}!${resolved[feature].exclude.join("|")}`,
    ).join(" ");
  }

  /**
   * Resolve shared rules against per-feature overrides.
   *
   * Override is per *key*, not per object: a feature that sets only `exclude`
   * keeps the shared `include`. That is what makes "set the paths once, adjust
   * one feature" work without restating the shared list.
   */
  static resolve(
    shared: ScopeRules,
    overrides: Partial<Record<ScopeFeature, ScopeOverride | undefined>> = {},
  ): Scope {
    const resolved = {} as Record<ScopeFeature, ScopeRules>;
    for (const feature of SCOPE_FEATURES) {
      const override = overrides[feature];
      resolved[feature] = {
        include: override?.include ?? shared.include,
        exclude: override?.exclude ?? shared.exclude,
      };
    }
    return new Scope(resolved);
  }

  /** Everything in scope for everything — the default. */
  static everything(): Scope {
    return Scope.resolve(EMPTY_SCOPE_RULES);
  }

  /** True when `relPath` is in scope for `feature`. */
  includes(feature: ScopeFeature, relPath: string): boolean {
    return this.compiled[feature].matches(normalise(relPath));
  }
}
