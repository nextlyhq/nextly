/**
 * What the consent page calls a collection or Single: the site's own name for
 * it, however many there are, or its slug where the site gave it none; and that
 * nobody is told their role can't write drafts where that couldn't be read.
 */
import type {
  PluginRouteCaller,
  PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { labelled, offerTo } from "../sign-in/offer";

vi.mock(import("@nextlyhq/plugin-sdk"), async original => ({
  ...(await original()),
  readableContent: async () => ({
    entities: [{ slug: "posts", kind: "collection" as const }],
    complete: true,
  }),
}));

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

describe("whether drafts may be allowed", () => {
  const askedBy = (can: PluginRouteCaller["can"]) =>
    ({
      user: { id: "ada" },
      caller: { can },
      logger: { warn: vi.fn() },
    }) as unknown as PluginRouteContext;

  it("is the person's own role's to say, once it has been read", async () => {
    expect(
      await offerTo(
        askedBy(async () => false),
        "draft"
      )
    ).toMatchObject({
      levels: ["read"],
      draftsWithheld: "role",
    });
    expect(
      await offerTo(
        askedBy(async () => true),
        "draft"
      )
    ).toMatchObject({
      levels: ["read", "draft"],
      draftsWithheld: null,
    });
  });

  it("is never said to be their role's no where it couldn't be read", async () => {
    // As core answers: a no, unless it is asked to say that it couldn't read.
    const unread = askedBy(async (_action, _resource, options) => {
      if (options?.orThrow !== true) return false;
      throw new Error("the database went away");
    });
    await expect(offerTo(unread, "draft")).rejects.toMatchObject({
      code: "MCP_SIGN_IN_TRY_AGAIN",
    });
    // Not asked where the site keeps drafts back itself.
    expect(await offerTo(unread, "read")).toMatchObject({
      draftsWithheld: "site",
    });
  });
});
