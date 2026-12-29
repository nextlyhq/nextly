/**
 * The clean-up's pass: answers unused for 90 days removed a batch at a time
 * until none is left or the deadline comes, and always at least one batch.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

const removals = vi.hoisted(() => ({
  /** How many each call removes, in turn; 0 once they run out. */
  batches: [] as number[],
  before: [] as Date[],
}));

vi.mock("./store", () => ({
  removeUnused: (_db: unknown, before: Date, limit: number) => {
    removals.before.push(before);
    return Promise.resolve(Math.min(removals.batches.shift() ?? 0, limit));
  },
}));

import { CACHE_KEEP_DAYS, cleanupPass, unusedBefore } from "./cleanup";

const db = {} as PluginContext["db"];
const NOW = new Date("2026-12-18T00:00:00.000Z");

beforeEach(() => {
  removals.batches.length = 0;
  removals.before.length = 0;
});

describe("the cache's clean-up pass", () => {
  it("removes what was last used more than 90 days before now", () => {
    expect(CACHE_KEEP_DAYS).toBe(90);
    expect(unusedBefore(NOW).toISOString()).toBe("2026-09-19T00:00:00.000Z");
  });

  it("removes batches until a batch comes back short, and is done", async () => {
    removals.batches.push(500, 500, 12);
    const left = await cleanupPass(
      db,
      NOW,
      new Date(NOW.getTime() + 60_000),
      () => NOW.getTime()
    );
    expect(left).toBe("done");
    expect(removals.before).toHaveLength(3);
    expect(
      removals.before.every(at => at.getTime() === unusedBefore(NOW).getTime())
    ).toBe(true);
  });

  it("stops at the deadline with more left, having removed one batch however late it started", async () => {
    removals.batches.push(500, 500, 500);
    const deadline = new Date(NOW.getTime() - 1);
    const left = await cleanupPass(db, NOW, deadline, () => NOW.getTime());
    expect(left).toBe("more");
    expect(removals.before).toHaveLength(1);
  });
});
