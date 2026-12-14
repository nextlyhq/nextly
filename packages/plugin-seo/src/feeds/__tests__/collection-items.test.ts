/**
 * A feed's items from a collection: each page's guid is the site's origin,
 * the collection and the entry's id, not a permalink, unless the feed asks
 * for addresses as guids, when it is the page's canonical address, marked a
 * permalink. The listing and the public reading are stood in for, so the
 * guid is all that is looked at.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { readingKey } from "../../outputs/ai-outputs";
import type { ListedPage } from "../../outputs/listing";
import { feedItemsOf } from "../items";
import { checkedFeeds } from "../options";

const SITE = "https://acme.example";

const listing = vi.hoisted(() => ({ pages: [] as ListedPage[] }));

// The listing: the pages the sitemap lists, here one post.
vi.mock("../../outputs/listing", () => ({
  listPages: async () => ({ pages: listing.pages, problems: [] }),
}));

// The public reading: every page readable, each head naming the page.
vi.mock("../../outputs/ai-outputs", async original => {
  const actual = await original<typeof import("../../outputs/ai-outputs")>();
  return {
    ...actual,
    publicDocuments: async (pages: readonly ListedPage[]) =>
      new Map(
        pages.map(page => [
          actual.readingKey(page),
          { id: page.holder.id, publishedAt: "2026-11-20T09:00:00.000Z" },
        ])
      ),
    publicHeads: async (_ctx: unknown, pages: readonly ListedPage[]) =>
      new Map(pages.map((page, at) => [at, { name: `Post ${page.path}` }])),
  };
});

const ctx = {
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
  publicAddresses: { defaultLanguage: async () => "en" },
} as unknown as PluginContext;

/** The items a feed of posts holds, its guids as `guid` asks. */
async function postsFeed(guid?: "link" | "stable") {
  const [feed] = checkedFeeds({
    blog: {
      path: "/blog/feed.xml",
      sources: ["posts"],
      ...(guid === undefined ? {} : { guid }),
    },
  });
  if (feed === undefined) throw new Error("no feed");
  return feedItemsOf(ctx, feed, {
    origin: SITE,
    readRules: async () => ({}) as never,
  });
}

beforeEach(() => {
  listing.pages = [
    {
      holder: { collection: "posts", id: "42" },
      path: "/blog/hello",
      language: "en",
      loc: `${SITE}/blog/hello`,
      images: [],
    },
  ];
});

describe("a feed's items from a collection", () => {
  it("is read through the stand-ins, one item for the one page", async () => {
    // The reading key the stand-ins share with the code under test.
    expect(readingKey(listing.pages[0] as ListedPage)).toBe("posts|42|en");
    const items = await postsFeed();
    expect(items.map(item => item.link)).toEqual([`${SITE}/blog/hello`]);
  });

  it("know a page by the origin, the collection and its id, not a permalink, by default and when set to stable", async () => {
    for (const guid of [undefined, "stable"] as const) {
      const [item] = await postsFeed(guid);
      expect(item?.guid).toBe(`${SITE}#posts:42`);
      expect(item).not.toHaveProperty("permaLink");
    }
  });

  it("know a page by its canonical address, as a permalink, where the feed asks for addresses", async () => {
    const [item] = await postsFeed("link");
    expect(item).toMatchObject({
      link: `${SITE}/blog/hello`,
      guid: `${SITE}/blog/hello`,
      permaLink: true,
    });
  });
});
