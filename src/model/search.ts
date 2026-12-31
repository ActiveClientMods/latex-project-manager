// The search matcher shared by the Citations and Glossary views.
//
// Both views offer the same three toggles as VS Code's own Search panel — Match
// Case, Match Whole Word, Use Regular Expression — and users reasonably expect
// them to behave identically in both places. Compiling the query once, here,
// is what guarantees that: there is only one implementation of "what does this
// query match", so the two views cannot drift.
//
// No `vscode` import, so the semantics are unit-testable on their own.

/** The subset of a view's state that affects matching. */
export interface SearchState {
  readonly query: string;
  readonly matchCase: boolean;
  readonly matchWholeWord: boolean;
  readonly useRegex: boolean;
}

/**
 * A compiled query.
 *
 * `active` is false for an empty query (everything matches); `error` is true when
 * Regex mode is on but the pattern is invalid, in which case `matches` rejects
 * everything rather than throwing — a half-typed `(` must never break the view.
 */
export interface CompiledQuery {
  readonly active: boolean;
  readonly error: boolean;
  matches(text: string): boolean;
}

const MATCH_ALL: CompiledQuery = {
  active: false,
  error: false,
  matches: () => true,
};
const MATCH_NONE: CompiledQuery = {
  active: true,
  error: true,
  matches: () => false,
};

/** Escape a string for literal use inside a RegExp. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compile the query and its toggles into a predicate over a single text field.
 *
 * Whole-word and regex modes need a RegExp; plain substring search uses
 * `String.includes` so the common case stays fast and cannot throw.
 */
export function compileQuery(state: SearchState): CompiledQuery {
  const { query } = state;
  if (query.length === 0) {
    return MATCH_ALL;
  }

  if (!state.useRegex && !state.matchWholeWord) {
    if (state.matchCase) {
      return {
        active: true,
        error: false,
        matches: (text) => text.includes(query),
      };
    }
    const needle = query.toLowerCase();
    return {
      active: true,
      error: false,
      matches: (text) => text.toLowerCase().includes(needle),
    };
  }

  const body = state.useRegex ? query : escapeRegExp(query);
  const pattern = state.matchWholeWord ? `\\b(?:${body})\\b` : body;
  try {
    const re = new RegExp(pattern, state.matchCase ? "u" : "iu");
    return { active: true, error: false, matches: (text) => re.test(text) };
  } catch {
    return MATCH_NONE;
  }
}
