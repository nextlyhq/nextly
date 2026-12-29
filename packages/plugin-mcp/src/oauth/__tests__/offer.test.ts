/**
 * What the consent page calls a collection or Single: the site's own name for
 * it, however many there are, or its slug where the site gave it none.
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { labelled } from "../sign-in/offer";

const names = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, n) => `${prefix}-${n}`);

/** A context whose site holds these, listed a part at a time as core does. */
function siteWith(collections: string[], singles: string[]) {
  return {
    services: {
      collections: {
        listCollections: async (asked: { page: number; limit: number }) => {
          const end = asked.page * asked.limit;
          return {
            data: collections.slice(end - asked.limit, end).map(slug => ({
              slug,
              labels: slug === "unnamed" ? null : { plural: `All ${slug}` },
            })),
            pagination: { hasMore: end < collections.length },
          };
        },
      },
      singles: {
        list: async (asked: { offset: number; limit: number }) => ({
          data: singles
            .slice(asked.offset, asked.offset + asked.limit)
            .map(slug => ({ slug, label: `The ${slug}` })),
          total: singles.length,
        }),
      },
    },
  } as unknown as PluginRouteContext;
}

describe("the names the consent page shows", () => {
  it("are the site's own, for every one of many", async () => {
    const ctx = siteWith(names("posts", 250), names("page", 201));
    const shown = await labelled(ctx, [
      { slug: "posts-0", kind: "collection" },
      { slug: "posts-249", kind: "collection" },
      { slug: "page-200", kind: "single" },
    ]);
    expect(shown.map(({ label }) => label)).toEqual([
      "All posts-0",
      "All posts-249",
      "The page-200",
    ]);
  });

  it("are the slug where the site has none", async () => {
    const ctx = siteWith(["unnamed"], []);
    expect(
      await labelled(ctx, [
        { slug: "unnamed", kind: "collection" },
        { slug: "just-made", kind: "collection" },
      ])
    ).toEqual([
      { slug: "unnamed", kind: "collection", label: "unnamed" },
      { slug: "just-made", kind: "collection", label: "just-made" },
    ]);
  });
});
