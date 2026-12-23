/**
 * The items a feed's code sources give: an item whose dates are not dates is
 * left out, or kept without the date that is not one, and never takes the
 * rest of the feed down with it.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { feedItemsOf } from "../items";
import { checkedFeeds, type FeedItem } from "../options";

const SITE = "https://acme.example";

/** A context with what a feed of code sources alone reads: the default language, and a logger. */
function contextOf() {
  const warn = vi.fn();
  const ctx = {
    logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    publicAddresses: { defaultLanguage: async () => "en" },
  } as unknown as PluginContext;
  return { ctx, warn };
}

/** The items a feed made from `items` alone holds, its guids as `guid` asks. */
async function itemsOf(
  ctx: PluginContext,
  items: FeedItem[],
  guid?: "link" | "stable"
) {
  const [feed] = checkedFeeds({
    changes: {
      path: "/changelog/feed.xml",
      sources: [() => items],
      ...(guid === undefined ? {} : { guid }),
    },
  });
  if (feed === undefined) throw new Error("no feed");
  return feedItemsOf(ctx, feed, {
    origin: SITE,
    readRules: async () => ({}) as never,
  });
}

describe("a feed's code sources", () => {
  it("leaves out an item published at a date that is not one, and keeps the rest", async () => {
    const { ctx, warn } = contextOf();
    const items = await itemsOf(ctx, [
      {
        id: "release:broken",
        title: "Broken",
        url: "/changelog#broken",
        published: new Date("not a date"),
      },
      {
        id: "release:1.0.0",
        title: "Version 1.0",
        url: "/changelog#1.0.0",
        published: new Date("2026-11-20T12:00:00Z"),
      },
    ]);
    expect(items.map(item => item.guid)).toEqual([`${SITE}#release:1.0.0`]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("left out"),
      expect.objectContaining({ id: "release:broken" })
    );
  });

  it("keeps an item whose change date is not one, without that date", async () => {
    const { ctx } = contextOf();
    const [item] = await itemsOf(ctx, [
      {
        id: "release:1.1.0",
        title: "Version 1.1",
        url: "/changelog#1.1.0",
        published: "2026-11-21T12:00:00Z",
        updated: new Date(Number.NaN),
      },
    ]);
    expect(item?.published?.toISOString()).toBe("2026-11-21T12:00:00.000Z");
    expect(item).not.toHaveProperty("updated");
  });
  it("gives an item's picture as a whole address with its type, and none it cannot name the type of", async () => {
    const { ctx } = contextOf();
    const items = await itemsOf(ctx, [
      {
        id: "release:1.2.0",
        title: "Version 1.2",
        url: "/changelog#1.2.0",
        published: "2026-11-22T12:00:00Z",
        image: "/uploads/release.WEBP?download=1",
      },
      {
        id: "release:1.3.0",
        title: "Version 1.3",
        url: "/changelog#1.3.0",
        published: "2026-11-23T12:00:00Z",
        // No file type to read, so no enclosure claims one.
        image: "https://cdn.example/picture",
      },
      {
        id: "release:1.4.0",
        title: "Version 1.4",
        url: "/changelog#1.4.0",
        published: "2026-11-24T12:00:00Z",
        // An ending that names a property every object inherits, never a type.
        image: "/uploads/odd.constructor",
      },
    ]);
    expect(items.map(item => item.image)).toEqual([
      undefined,
      undefined,
      {
        url: `${SITE}/uploads/release.WEBP?download=1`,
        type: "image/webp",
      },
    ]);
  });

  it("gives each item its address as a permalink guid where the feed asks for it, and its stable id where it does not", async () => {
    const releases: FeedItem[] = [
      {
        id: "release:2.0.0",
        title: "Version 2.0",
        url: "/changelog/2.0.0",
        published: "2026-11-25T12:00:00Z",
      },
    ];
    const { ctx } = contextOf();
    const [byLink] = await itemsOf(ctx, releases, "link");
    expect(byLink).toMatchObject({
      link: `${SITE}/changelog/2.0.0`,
      guid: `${SITE}/changelog/2.0.0`,
      permaLink: true,
    });
    // Unset and set to "stable" alike: the origin and the item's own id,
    // never marked a permalink.
    for (const guid of [undefined, "stable"] as const) {
      const [stable] = await itemsOf(ctx, releases, guid);
      expect(stable?.guid).toBe(`${SITE}#release:2.0.0`);
      expect(stable).not.toHaveProperty("permaLink");
    }
  });
});
