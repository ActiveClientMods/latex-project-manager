import type {
  GlossaryEntry,
  GlossaryEntryWithCount,
  GlossaryStats,
  GlossaryUsage,
} from "./glossaryTypes.js";

// In-memory glossary cache, structured like CitationIndex: state is keyed per
// file so one edit replaces one slice instead of rescanning the workspace.
//
// The one structural difference is that declarations and usages can share a file
// (a glossary is normally `content/glossary.tex`, itself a `.tex` file), so both
// are stored per path and `removeFile` has to drop both.

export class GlossaryIndex {
  private readonly entriesByFile = new Map<string, GlossaryEntry[]>();
  private entriesByKey = new Map<string, GlossaryEntry>();

  private readonly usagesByKey = new Map<
    string,
    Map<string, GlossaryUsage[]>
  >();
  private readonly keysByFile = new Map<string, Set<string>>();

  // ---- Declarations -----------------------------------------------------

  /** Replace the entries a file declares and rebuild the merged view. */
  updateDefinitions(filePath: string, entries: GlossaryEntry[]): void {
    if (entries.length === 0 && !this.entriesByFile.has(filePath)) {
      return;
    }
    this.entriesByFile.set(filePath, entries);
    this.rebuildEntriesByKey();
  }

  // Declarations are few, so a full merge on change is cheaper than tracking
  // which file contributed a key that several files might declare.
  private rebuildEntriesByKey(): void {
    this.entriesByKey = new Map();
    for (const entries of this.entriesByFile.values()) {
      for (const entry of entries) {
        // First declaration wins, matching the citation index.
        if (!this.entriesByKey.has(entry.key)) {
          this.entriesByKey.set(entry.key, entry);
        }
      }
    }
  }

  // ---- Usages -----------------------------------------------------------

  /** Merge one file's usages into the index as a delta. */
  updateUsages(filePath: string, usages: GlossaryUsage[]): void {
    const grouped = new Map<string, GlossaryUsage[]>();
    for (const usage of usages) {
      const list = grouped.get(usage.key);
      if (list) {
        list.push(usage);
      } else {
        grouped.set(usage.key, [usage]);
      }
    }

    // Detach this file from keys it no longer uses.
    const oldKeys = this.keysByFile.get(filePath);
    if (oldKeys) {
      for (const key of oldKeys) {
        if (!grouped.has(key)) {
          this.detachFileFromKey(key, filePath);
        }
      }
    }

    for (const [key, list] of grouped) {
      let byFile = this.usagesByKey.get(key);
      if (!byFile) {
        byFile = new Map();
        this.usagesByKey.set(key, byFile);
      }
      byFile.set(filePath, list);
    }

    this.keysByFile.set(filePath, new Set(grouped.keys()));
  }

  /** Remove a file's declarations and usages entirely. */
  removeFile(filePath: string): void {
    let changed = this.entriesByFile.delete(filePath);
    const keys = this.keysByFile.get(filePath);
    if (keys) {
      for (const key of keys) {
        this.detachFileFromKey(key, filePath);
      }
      this.keysByFile.delete(filePath);
      changed = true;
    }
    if (changed) {
      this.rebuildEntriesByKey();
    }
  }

  private detachFileFromKey(key: string, filePath: string): void {
    const byFile = this.usagesByKey.get(key);
    if (!byFile) {
      return;
    }
    byFile.delete(filePath);
    if (byFile.size === 0) {
      this.usagesByKey.delete(key);
    }
  }

  // ---- Reads ------------------------------------------------------------

  /** All declared entries with live usage counts, most-used first. */
  getEntriesWithCounts(): GlossaryEntryWithCount[] {
    const result: GlossaryEntryWithCount[] = [];
    for (const entry of this.entriesByKey.values()) {
      result.push({ entry, count: this.getCount(entry.key) });
    }
    result.sort(
      (a, b) => b.count - a.count || a.entry.key.localeCompare(b.entry.key),
    );
    return result;
  }

  getEntry(key: string): GlossaryEntry | undefined {
    return this.entriesByKey.get(key);
  }

  /** Total usages of a key across all files. */
  getCount(key: string): number {
    const byFile = this.usagesByKey.get(key);
    if (!byFile) {
      return 0;
    }
    let total = 0;
    for (const list of byFile.values()) {
      total += list.length;
    }
    return total;
  }

  /** Every usage of a key, ordered by file then position. */
  getUsages(key: string): GlossaryUsage[] {
    const byFile = this.usagesByKey.get(key);
    if (!byFile) {
      return [];
    }
    const all: GlossaryUsage[] = [];
    for (const list of byFile.values()) {
      all.push(...list);
    }
    all.sort(
      (a, b) =>
        a.filePath.localeCompare(b.filePath) ||
        a.line - b.line ||
        a.character - b.character,
    );
    return all;
  }

  /** Keys used somewhere but declared nowhere — a LaTeX compile error. */
  getUndefinedKeys(): string[] {
    const undefinedKeys: string[] = [];
    for (const key of this.usagesByKey.keys()) {
      if (!this.entriesByKey.has(key)) {
        undefinedKeys.push(key);
      }
    }
    return undefinedKeys.sort((a, b) => a.localeCompare(b));
  }

  /** Aggregate figures for the Overview node and the view header. */
  getStats(): GlossaryStats {
    let usedEntries = 0;
    for (const key of this.entriesByKey.keys()) {
      if (this.getCount(key) > 0) {
        usedEntries++;
      }
    }
    let totalUsages = 0;
    for (const byFile of this.usagesByKey.values()) {
      for (const list of byFile.values()) {
        totalUsages += list.length;
      }
    }
    const totalEntries = this.entriesByKey.size;
    return {
      totalEntries,
      usedEntries,
      unusedEntries: totalEntries - usedEntries,
      totalUsages,
      undefinedKeys: this.getUndefinedKeys().length,
    };
  }

  /** True once at least one glossary entry has been indexed. */
  hasGlossary(): boolean {
    return this.entriesByKey.size > 0;
  }
}
