import type {
  DanglingReference,
  LabelDefinition,
  LabelReference,
  LabelTarget,
} from "./labelTypes.js";

// In-memory index of every labellable target, `\label` and `\ref` in the
// workspace. Mirrors CitationIndex: state is per file, so one keystroke
// re-parses one document and replaces one slice.

/** A file's parsed contribution to the index. */
export interface LabelFileSlice {
  readonly targets: readonly LabelTarget[];
  readonly labels: readonly LabelDefinition[];
  readonly references: readonly LabelReference[];
}

const EMPTY_SLICE: LabelFileSlice = { targets: [], labels: [], references: [] };

export class LabelIndex {
  private readonly byFile = new Map<string, LabelFileSlice>();

  /** Definitions keyed by label name; a name may be defined more than once. */
  private definitionsByName = new Map<string, LabelDefinition[]>();
  /** References keyed by label name. */
  private referencesByName = new Map<string, LabelReference[]>();

  // ---- Mutation ---------------------------------------------------------

  /** Replace one file's slice and rebuild the by-name views. */
  updateFile(filePath: string, slice: LabelFileSlice): void {
    this.byFile.set(filePath, slice);
    this.rebuild();
  }

  /** Drop a file entirely (deleted, or no longer matched by the glob). */
  removeFile(filePath: string): void {
    if (this.byFile.delete(filePath)) {
      this.rebuild();
    }
  }

  /**
   * Rebuild the name-keyed views from the per-file slices.
   *
   * Full rebuild rather than a diff: a rename has to consult every file's
   * references anyway, and there are far fewer labels than citations. The
   * per-file map is what keeps *re-parsing* incremental, which is the real cost.
   */
  private rebuild(): void {
    this.definitionsByName = new Map();
    this.referencesByName = new Map();
    for (const slice of this.byFile.values()) {
      for (const label of slice.labels) {
        // An unnamed `\label{}` is tracked on its target but defines no name,
        // so it must not enter the name maps as `''`.
        if (label.name) {
          push(this.definitionsByName, label.name, label);
        }
      }
      for (const reference of slice.references) {
        push(this.referencesByName, reference.name, reference);
      }
    }
  }

  // ---- Reads ------------------------------------------------------------

  /** The slice parsed for a file, or an empty slice if it is not indexed. */
  getFile(filePath: string): LabelFileSlice {
    return this.byFile.get(filePath) ?? EMPTY_SLICE;
  }

  /** Every indexed file path. */
  getFilePaths(): string[] {
    return [...this.byFile.keys()];
  }

  /** Every label name currently defined anywhere in the workspace. */
  getDefinedNames(): Set<string> {
    return new Set(this.definitionsByName.keys());
  }

  /** All definitions of a name; more than one means a duplicate-label clash. */
  getDefinitions(name: string): readonly LabelDefinition[] {
    return this.definitionsByName.get(name) ?? [];
  }

  /** All references to a name, across every file. */
  getReferences(name: string): readonly LabelReference[] {
    return this.referencesByName.get(name) ?? [];
  }

  /** True when at least one `\label{name}` exists. */
  isDefined(name: string): boolean {
    return this.definitionsByName.has(name);
  }

  /** Label names defined more than once — LaTeX warns and picks one arbitrarily. */
  getDuplicateNames(): string[] {
    const duplicates: string[] = [];
    for (const [name, definitions] of this.definitionsByName) {
      if (definitions.length > 1) {
        duplicates.push(name);
      }
    }
    return duplicates.sort((a, b) => a.localeCompare(b));
  }

  /**
   * References whose target no label defines.
   *
   * `knownTombstones` marks a dangling reference as *recoverable*: we have a
   * record of that label, so it is most likely commented out or in a deleted
   * file rather than gone for good. The diagnostic message is built from that
   * distinction.
   */
  getDanglingReferences(
    knownTombstones: ReadonlySet<string> = new Set(),
  ): DanglingReference[] {
    const dangling: DanglingReference[] = [];
    for (const [name, references] of this.referencesByName) {
      if (this.definitionsByName.has(name)) {
        continue;
      }
      for (const reference of references) {
        dangling.push({ reference, recoverable: knownTombstones.has(name) });
      }
    }
    return dangling;
  }

  /** Labels that no reference names — harmless, but often dead weight. */
  getUnreferencedNames(): string[] {
    const unreferenced: string[] = [];
    for (const name of this.definitionsByName.keys()) {
      if (!this.referencesByName.has(name)) {
        unreferenced.push(name);
      }
    }
    return unreferenced.sort((a, b) => a.localeCompare(b));
  }

  /** Labellable targets in a file, in source order. */
  getTargets(filePath: string): readonly LabelTarget[] {
    return this.getFile(filePath).targets;
  }
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}
