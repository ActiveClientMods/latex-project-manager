import * as assert from "assert";
import { ManagedLabelStore } from "../features/labels/managedLabelStore.js";

suite("features/labels/managedLabelStore", () => {
  const details = {
    relPath: "main.tex",
    command: "section",
    headingText: "Intro",
  };

  test("adopting records a managed label", () => {
    const store = new ManagedLabelStore();
    store.adopt("sec:intro", details);
    assert.strictEqual(store.isManaged("sec:intro"), true);
    assert.strictEqual(store.get("sec:intro")?.headingText, "Intro");
  });

  test("an unknown label is neither managed nor released", () => {
    // A hand-written label falls in this gap and is left alone for that reason.
    const store = new ManagedLabelStore();
    assert.strictEqual(store.isManaged("mine"), false);
    assert.strictEqual(store.isReleased("mine"), false);
    assert.strictEqual(store.get("mine"), undefined);
  });

  test("renaming moves the record to the new name", () => {
    const store = new ManagedLabelStore();
    store.adopt("sec:old", details);
    store.rename("sec:old", "sec:new", "New");
    assert.strictEqual(store.get("sec:old"), undefined);
    assert.deepStrictEqual(
      [
        store.get("sec:new")?.state,
        store.get("sec:new")?.headingText,
        store.get("sec:new")?.relPath,
      ],
      ["managed", "New", "main.tex"],
    );
  });

  test("releasing is permanent and survives reconcile", () => {
    // The one-way door: an undo is a clear instruction to stop, and reconcile
    // must never quietly re-adopt the label on the next pass.
    const store = new ManagedLabelStore();
    store.adopt("sec:intro", details);
    store.release("sec:intro", "rename undone");
    assert.strictEqual(store.isReleased("sec:intro"), true);

    store.reconcile(new Set(["sec:intro"]), true);
    assert.strictEqual(store.get("sec:intro")?.state, "released");
    store.reconcile(new Set(), true);
    assert.strictEqual(store.get("sec:intro")?.state, "released");
  });

  test("releasing a label the store never saw still blocks it", () => {
    const store = new ManagedLabelStore();
    store.release("sec:foreign", "hand edited");
    assert.strictEqual(store.isReleased("sec:foreign"), true);
  });

  suite("reconcile", () => {
    test("orphans a managed label that a full scan cannot find", () => {
      const store = new ManagedLabelStore();
      store.adopt("sec:intro", details);
      store.reconcile(new Set(), true);
      assert.strictEqual(store.get("sec:intro")?.state, "orphaned");
      assert.ok(store.get("sec:intro")?.note, "the tombstone explains itself");
    });

    test("a partial scan never orphans", () => {
      const store = new ManagedLabelStore();
      store.adopt("sec:intro", details);
      store.reconcile(new Set(), false);
      assert.strictEqual(store.get("sec:intro")?.state, "managed");
    });

    test("restores an orphan the moment its label reappears", () => {
      const store = new ManagedLabelStore();
      store.adopt("sec:intro", details);
      store.reconcile(new Set(), true);
      store.reconcile(new Set(["sec:intro"]), true);
      assert.strictEqual(store.get("sec:intro")?.state, "managed");
      assert.strictEqual(store.get("sec:intro")?.note, undefined);
    });

    test("a tombstone retains the heading text needed for a helpful diagnostic", () => {
      const store = new ManagedLabelStore();
      store.adopt("sec:intro", details);
      store.reconcile(new Set(), true);
      assert.deepStrictEqual(
        [store.get("sec:intro")?.headingText, store.get("sec:intro")?.command],
        ["Intro", "section"],
      );
    });

    test("prunes only the oldest tombstones, never managed or released records", () => {
      const store = new ManagedLabelStore();
      store.adopt("keep:managed", details);
      store.adopt("keep:released", details);
      store.release("keep:released", "undone");
      for (let i = 0; i < 300; i++) {
        store.adopt(`tomb:${i}`, details);
      }
      store.reconcile(new Set(["keep:managed"]), true);

      assert.strictEqual(store.isManaged("keep:managed"), true);
      assert.strictEqual(store.isReleased("keep:released"), true);
      assert.ok(
        store.byState("orphaned").length <= 250,
        "tombstones are capped",
      );
      assert.ok(store.byState("orphaned").length > 0, "but not wiped");
    });
  });

  suite("persistence", () => {
    test("round-trips through a snapshot", () => {
      const store = new ManagedLabelStore();
      store.adopt("sec:intro", details);
      store.release("sec:other", "undone");

      const restored = new ManagedLabelStore();
      restored.load(JSON.parse(JSON.stringify(store.toSnapshot())));
      assert.strictEqual(restored.isManaged("sec:intro"), true);
      assert.strictEqual(restored.isReleased("sec:other"), true);
    });

    test("ignores malformed or foreign-version snapshots without throwing", () => {
      const store = new ManagedLabelStore();
      for (const bad of [
        undefined,
        null,
        "nope",
        42,
        {},
        { version: 9, labels: [] },
        { version: 1, labels: "x" },
      ]) {
        assert.doesNotThrow(() => store.load(bad));
        assert.deepStrictEqual(store.all(), []);
      }
    });

    test("drops individual malformed entries but keeps the valid ones", () => {
      const store = new ManagedLabelStore();
      store.load({
        version: 1,
        labels: [
          {
            name: "ok",
            state: "managed",
            relPath: "a.tex",
            command: "section",
            headingText: "A",
            updatedAt: 1,
          },
          {
            name: "",
            state: "managed",
            relPath: "",
            command: "",
            headingText: "",
            updatedAt: 1,
          },
          {
            name: "bad-state",
            state: "nonsense",
            relPath: "",
            command: "",
            headingText: "",
            updatedAt: 1,
          },
          null,
        ],
      });
      assert.deepStrictEqual(
        store.all().map((l) => l.name),
        ["ok"],
      );
    });
  });

  test("the dirty flag reports and then clears", () => {
    const store = new ManagedLabelStore();
    assert.strictEqual(store.takeDirty(), false);
    store.adopt("sec:intro", details);
    assert.strictEqual(store.takeDirty(), true);
    assert.strictEqual(store.takeDirty(), false, "reading the flag clears it");
  });

  test("touch refreshes cached heading text without churning the dirty flag", () => {
    const store = new ManagedLabelStore();
    store.adopt("sec:intro", details);
    store.takeDirty();

    store.touch("sec:intro", { relPath: "main.tex", headingText: "Intro" });
    assert.strictEqual(
      store.takeDirty(),
      false,
      "an unchanged touch is not a write",
    );

    store.touch("sec:intro", {
      relPath: "main.tex",
      headingText: "Introduction",
    });
    assert.strictEqual(store.get("sec:intro")?.headingText, "Introduction");
    assert.strictEqual(store.takeDirty(), true);
  });

  test("touch never resurrects a released label", () => {
    const store = new ManagedLabelStore();
    store.adopt("sec:intro", details);
    store.release("sec:intro", "undone");
    store.touch("sec:intro", { relPath: "main.tex", headingText: "Anything" });
    assert.strictEqual(store.get("sec:intro")?.state, "released");
  });
});
