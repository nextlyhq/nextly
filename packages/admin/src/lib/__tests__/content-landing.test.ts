/**
 * Where a click on Content lands (`contentLanding`): the person's last list
 * while they may still read it, else the first collection or Single the
 * panel draws, else the page saying there is no content they can open.
 */
import { describe, expect, it } from "vitest";

import type { ContentMenuGroup } from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

import { contentLanding } from "../sidebar-landing";

function collection(name: string, removedFromCode = false): ApiCollection {
  return {
    id: `id-${name}`,
    name,
    label: name,
    ...(removedFromCode ? { removedFromCode: true } : {}),
  } as unknown as ApiCollection;
}

function single(slug: string): ApiSingle {
  return { id: `id-${slug}`, slug, label: slug } as unknown as ApiSingle;
}

/** A site with a Blog group (pages, then posts) and a Site group (homepage), in that order. */
const GROUPS: ContentMenuGroup[] = [
  {
    kind: "group",
    key: "blog",
    name: "Blog",
    items: [
      { kind: "collection", slug: "pages" },
      { kind: "collection", slug: "posts" },
    ],
  },
  {
    kind: "group",
    key: "site",
    name: "Site",
    items: [{ kind: "single", slug: "homepage" }],
  },
];

const EVERYTHING = {
  collections: [collection("posts"), collection("pages")],
  singles: [single("homepage")],
};

const BOTH = { collections: true, singles: true };

/** The landing for `lastList` on the site above, everything readable unless given. */
const land = (
  lastList: string | null,
  overrides: Partial<Parameters<typeof contentLanding>[0]> = {}
) =>
  contentLanding({
    lastList,
    groups: GROUPS,
    lists: EVERYTHING,
    available: BOTH,
    reviewsOffered: false,
    ...overrides,
  });

describe("where a click on Content lands", () => {
  it("opens the list the person last opened from the panel", () => {
    expect(land("collection:posts")).toEqual({
      kind: "open",
      href: "/admin/collections/posts",
    });
  });

  it("opens the Single the person last opened", () => {
    expect(land("single:homepage")).toEqual({
      kind: "open",
      href: "/admin/singles/homepage",
    });
  });

  it("opens Waiting for my review when it was last, while reviews can wait for them", () => {
    expect(land("view:waiting", { reviewsOffered: true })).toEqual({
      kind: "open",
      href: "/admin/content/waiting",
    });
  });

  it("falls back to the panel's first item when the last list's grant was removed", () => {
    // Posts was theirs; the role no longer reads it, so the lists leave it out.
    const withoutPosts = { ...EVERYTHING, collections: [collection("pages")] };
    expect(land("collection:posts", { lists: withoutPosts })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
    // The control: with the grant, the same kept list opens.
    expect(land("collection:posts")).toEqual({
      kind: "open",
      href: "/admin/collections/posts",
    });
  });

  it("falls back to the first item when the last list's type is gone", () => {
    expect(land("collection:events")).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
  });

  it("falls back to the first item for a View the panel does not offer", () => {
    expect(land("view:waiting", { reviewsOffered: false })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
    expect(land("view:drafts", { reviewsOffered: true })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
  });

  it("opens the first collection or Single in the server's heading order when none is kept", () => {
    // Pages comes first under Blog, not Posts: the server's order, not the name's.
    expect(land(null)).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
    // A reader of the Site group alone lands on its first item.
    expect(
      land(null, {
        lists: { collections: [], singles: [single("homepage")] },
      })
    ).toEqual({ kind: "open", href: "/admin/singles/homepage" });
  });

  it("never lands on a View when none is kept, even where reviews wait", () => {
    expect(land(null, { reviewsOffered: true })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
  });

  it("skips a collection removed from code for the first item, and still opens one kept", () => {
    const pagesRemoved = {
      ...EVERYTHING,
      collections: [collection("posts"), collection("pages", true)],
    };
    expect(land(null, { lists: pagesRemoved })).toEqual({
      kind: "open",
      href: "/admin/collections/posts",
    });
    // Still readable, under the panel's Removed heading, so a kept one opens.
    expect(land("collection:pages", { lists: pagesRemoved })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
  });

  it("has nothing to open for a reader of no collection and no Single", () => {
    expect(
      land("collection:posts", { lists: { collections: [], singles: [] } })
    ).toEqual({ kind: "nothing-to-open" });
    // A kind the reader may not read counts as none, whatever its list holds.
    expect(
      land(null, { available: { collections: false, singles: false } })
    ).toEqual({ kind: "nothing-to-open" });
  });

  it("has nothing to open on a site with no content types", () => {
    expect(
      land(null, { groups: [], lists: { collections: [], singles: [] } })
    ).toEqual({ kind: "nothing-to-open" });
  });
});
