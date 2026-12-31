/**
 * Reading a site's counts: published documents counted per table as the
 * lifecycle says, and a count the database refuses failing the reading
 * rather than reading as none, so an existing site's milestone record takes
 * the safe side.
 */
import { describe, expect, it, vi } from "vitest";

import { milestonesAlreadyPassed } from "../milestones";
import { readSiteCounts } from "../site-facts";

const registries = vi.hoisted(() => ({
  collections: [] as { tableName: string; status: boolean }[],
  singles: [] as { tableName: string; status: boolean }[],
}));

vi.mock("../../../di/container", () => ({
  container: {
    get: (name: string) =>
      name === "collectionRegistryService"
        ? { getAllCollections: async () => registries.collections }
        : { getAllSingles: async () => registries.singles },
  },
}));

/** An adapter whose counts are given per table, or fail for one. */
function adapter(counts: Record<string, number>, failing?: string) {
  return {
    count: vi.fn(async (table: string, options?: { where?: unknown }) => {
      if (table === failing) throw new Error(`relation "${table}" is gone`);
      return (counts[table] ?? 0) + (options?.where ? 0 : 100);
    }),
  };
}

describe("the site's counts", () => {
  it("counts published entries where there is a lifecycle, every entry where not, and a published Single once", async () => {
    registries.collections = [
      { tableName: "posts", status: true },
      { tableName: "notes", status: false },
    ];
    registries.singles = [
      { tableName: "single_banner", status: true },
      { tableName: "single_footer", status: false },
    ];
    const db = adapter({ posts: 3, notes: 2, single_banner: 1 });
    expect(await readSiteCounts(db)).toEqual({
      collections: 2,
      singles: 2,
      // 3 published posts, the 102 notes counted whole, the banner.
      publishedDocuments: 106,
    });
    // A Single without the lifecycle is never counted.
    expect(db.count).not.toHaveBeenCalledWith(
      "single_footer",
      expect.anything()
    );
  });

  it("fails the reading when a table cannot be counted, rather than reading none", async () => {
    registries.collections = [{ tableName: "posts", status: true }];
    registries.singles = [];
    await expect(readSiteCounts(adapter({}, "posts"))).rejects.toThrow(/posts/);
  });

  it("so an existing site whose counts fail takes every milestone as passed", async () => {
    registries.collections = [{ tableName: "posts", status: true }];
    registries.singles = [];
    expect(
      await milestonesAlreadyPassed(
        async () => true,
        () => readSiteCounts(adapter({}, "posts"))
      )
    ).toEqual([
      "admin_first_opened",
      "first_collection_created",
      "first_page_published",
    ]);
  });
});
