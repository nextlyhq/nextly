/**
 * A completed move retires the record of a copy from the main column it dropped
 * (`forgetCopiesMoved`): each moved column is named by its main table, which the desired schema
 * maps to its entity, and only that entity's record of that column is forgotten.
 */
import { describe, expect, it } from "vitest";

import type { MetaEntry } from "../../meta/services/meta-service";

import { forgetCopiesMoved } from "./field-joins-translation";
import {
  readI18nSeededFromMain,
  recordI18nSeededFromMain,
  type TransitionStateStore,
} from "./transition-state";

/** In-memory `nextly_meta`. */
function memoryStore(): TransitionStateStore & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  return {
    rows,
    getEntry<T>(key: string): Promise<MetaEntry<T>> {
      return Promise.resolve(
        rows.has(key)
          ? { present: true, value: rows.get(key) as T }
          : { present: false }
      );
    },
    set(key: string, value: unknown): Promise<void> {
      rows.set(key, value);
      return Promise.resolve();
    },
    insertIfAbsent(key: string, value: unknown): Promise<void> {
      if (!rows.has(key)) rows.set(key, value);
      return Promise.resolve();
    },
    compareAndSet(): Promise<boolean> {
      return Promise.resolve(false);
    },
    delete(key: string): Promise<void> {
      rows.delete(key);
      return Promise.resolve();
    },
  };
}

describe("forgetCopiesMoved", () => {
  it("forgets each moved column's copy for the entity whose table it left, and nothing else", async () => {
    const store = memoryStore();
    await recordI18nSeededFromMain(store, "collection", "posts", [
      "subtitle",
      "kicker",
    ]);
    await recordI18nSeededFromMain(store, "fieldGroup", "parts", ["subtitle"]);

    await forgetCopiesMoved(
      store,
      {
        collections: { posts: { slug: "posts", tableName: "dc_posts" } },
        singles: {},
        components: { parts: { slug: "parts", tableName: "fg_parts" } },
      },
      [{ tableName: "dc_posts", columnName: "subtitle" }]
    );

    expect(await readI18nSeededFromMain(store, "collection", "posts")).toEqual([
      "kicker",
    ]);
    // Another entity's record of a column with the same name is its own.
    expect(await readI18nSeededFromMain(store, "fieldGroup", "parts")).toEqual([
      "subtitle",
    ]);
  });
});
