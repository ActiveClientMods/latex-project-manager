import type {
  ManagedLabel,
  ManagedLabelState,
} from "../../model/labelTypes.js";

// Tracks every label the extension generated, so it can answer "is this label
// mine?" — nothing in the LaTeX source records that, and the alternatives are
// worse: matching by position breaks when a line is inserted above, and matching
// by text similarity guesses, with a wrong guess rewriting references silently.
//
// Records are keyed on the label name because the label travels with its target:
// cut a section, paste it elsewhere, and `\label{sec:foo}` goes too. That makes
// the name a stable identity across edits, moves and restarts.
//
// Two invariants:
//   - Only labels we created are ever touched. Anything else is the user's.
//   - Nothing is ever deleted. See ManagedLabelState in model/labelTypes.ts.

/** Serialised form kept in `workspaceState`. */
export interface ManagedLabelSnapshot {
  readonly version: 1;
  readonly labels: readonly ManagedLabel[];
}

/**
 * Cap on retained tombstones; the oldest are least likely to be re-linked.
 * Managed and released records are never pruned — one is needed for correctness,
 * the other is a standing instruction to keep hands off.
 */
const MAX_TOMBSTONES = 250;

export class ManagedLabelStore {
  private readonly labels = new Map<string, ManagedLabel>();
  /** Set by every mutation, cleared by `takeDirty`, so callers persist only on change. */
  private dirty = false;

  /** Restore from a persisted snapshot, ignoring anything malformed. */
  load(snapshot: unknown): void {
    this.labels.clear();
    if (!isSnapshot(snapshot)) {
      return;
    }
    for (const label of snapshot.labels) {
      if (isManagedLabel(label)) {
        this.labels.set(label.name, { ...label });
      }
    }
  }

  /** The snapshot to persist. */
  toSnapshot(): ManagedLabelSnapshot {
    return { version: 1, labels: [...this.labels.values()] };
  }

  /** True if anything changed since the last call; resets the flag. */
  takeDirty(): boolean {
    const wasDirty = this.dirty;
    this.dirty = false;
    return wasDirty;
  }

  // ---- Reads ------------------------------------------------------------

  get(name: string): ManagedLabel | undefined {
    return this.labels.get(name);
  }

  /** True when the extension currently syncs this label's text. */
  isManaged(name: string): boolean {
    return this.labels.get(name)?.state === "managed";
  }

  /**
   * True when the user has taken this label back. Note an *unknown* name is also
   * untouchable — it is hand-written — so callers check both.
   */
  isReleased(name: string): boolean {
    return this.labels.get(name)?.state === "released";
  }

  all(): ManagedLabel[] {
    return [...this.labels.values()];
  }

  byState(state: ManagedLabelState): ManagedLabel[] {
    return this.all().filter((label) => label.state === state);
  }

  /** Names with a tombstone — a dangling reference to one of these is recoverable. */
  tombstones(): Set<string> {
    return new Set(this.byState("orphaned").map((label) => label.name));
  }

  // ---- Transitions ------------------------------------------------------

  /** Record a label the extension just generated. */
  adopt(
    name: string,
    details: { relPath: string; command: string; headingText: string },
  ): void {
    this.labels.set(name, {
      name,
      state: "managed",
      relPath: details.relPath,
      command: details.command,
      headingText: details.headingText,
      updatedAt: Date.now(),
    });
    this.dirty = true;
  }

  /**
   * Move a record after a successful rename. An existing record at `to` is
   * overwritten: the rename just made `to` the live one.
   */
  rename(from: string, to: string, headingText: string): void {
    const existing = this.labels.get(from);
    this.labels.delete(from);
    this.labels.set(to, {
      name: to,
      state: "managed",
      relPath: existing?.relPath ?? "",
      command: existing?.command ?? "",
      headingText,
      updatedAt: Date.now(),
    });
    this.dirty = true;
  }

  /** Refresh the heading text cached for a label that is already in sync. */
  touch(name: string, details: { relPath: string; headingText: string }): void {
    const label = this.labels.get(name);
    if (!label || label.state === "released") {
      return;
    }
    if (
      label.state === "managed" &&
      label.headingText === details.headingText &&
      label.relPath === details.relPath
    ) {
      return;
    }
    label.state = "managed";
    label.relPath = details.relPath;
    label.headingText = details.headingText;
    label.updatedAt = Date.now();
    label.note = undefined;
    this.dirty = true;
  }

  /**
   * Stop syncing a label permanently — the user undid a generated rename, or
   * edited the label by hand. There is no automatic way back out of `released`;
   * only the Resume Automatic Label Sync command re-adopts it.
   */
  release(name: string, note: string): void {
    const label = this.labels.get(name);
    if (label) {
      label.state = "released";
      label.note = note;
      label.updatedAt = Date.now();
    } else {
      this.labels.set(name, {
        name,
        state: "released",
        relPath: "",
        command: "",
        headingText: "",
        updatedAt: Date.now(),
        note,
      });
    }
    this.dirty = true;
  }

  /**
   * Reconcile against the labels currently visible. Handles commenting-out,
   * deletion and restoration: since identity is the label name, a target that
   * comes back brings its name with it and flips straight back to `managed`.
   *
   * @param definedNames Every `\label{...}` name the index can currently see.
   * @param scannedFully True only after a full workspace scan. During a
   *   single-file update most labels are legitimately "not in this file", so
   *   orphaning must not run or typing in one file would tombstone the project.
   */
  reconcile(definedNames: ReadonlySet<string>, scannedFully: boolean): void {
    for (const label of this.labels.values()) {
      if (label.state === "released") {
        continue;
      }
      const visible = definedNames.has(label.name);
      if (visible && label.state === "orphaned") {
        // Uncommented, undeleted, or restored by git.
        label.state = "managed";
        label.note = undefined;
        label.updatedAt = Date.now();
        this.dirty = true;
      } else if (!visible && label.state === "managed" && scannedFully) {
        label.state = "orphaned";
        label.note =
          "The heading or float that carried this label is no longer visible in the workspace.";
        label.updatedAt = Date.now();
        this.dirty = true;
      }
    }
    this.pruneTombstones();
  }

  /** Drop the oldest tombstones once they exceed {@link MAX_TOMBSTONES}. */
  private pruneTombstones(): void {
    const tombstones = this.byState("orphaned");
    if (tombstones.length <= MAX_TOMBSTONES) {
      return;
    }
    tombstones.sort((a, b) => a.updatedAt - b.updatedAt);
    for (const label of tombstones.slice(
      0,
      tombstones.length - MAX_TOMBSTONES,
    )) {
      this.labels.delete(label.name);
    }
    this.dirty = true;
  }
}

// ---- Validation of persisted data ----------------------------------------

function isSnapshot(value: unknown): value is ManagedLabelSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as ManagedLabelSnapshot).version === 1 &&
    Array.isArray((value as ManagedLabelSnapshot).labels)
  );
}

function isManagedLabel(value: unknown): value is ManagedLabel {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const label = value as ManagedLabel;
  return (
    typeof label.name === "string" &&
    label.name.length > 0 &&
    (label.state === "managed" ||
      label.state === "orphaned" ||
      label.state === "released") &&
    typeof label.relPath === "string" &&
    typeof label.command === "string" &&
    typeof label.headingText === "string" &&
    typeof label.updatedAt === "number"
  );
}
