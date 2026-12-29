/**
 * Where a click on Content lands (`contentLanding`): the person's last list
 * while they may still read it, else the first collection or Single the
 * panel draws, else the page saying there is no content they can open.
 */
import { describe, expect, it } from "vitest";

import type { ContentMenuGroup } from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

import {
  contentAddressFrom,
  contentLeaving,
  singleOnPath,
} from "../content-address";
import {
  contentLanding,
  everydayContentKeys,
  headingRuns,
  singleLeftFrom,
} from "../sidebar-landing";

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
    expect(land("view:scheduled", { scheduledOffered: false })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
    expect(land("view:archive", { reviewsOffered: true })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
  });

  it("opens Recently edited or Drafts when either was last, for every reader", () => {
    expect(land("view:recent")).toEqual({
      kind: "open",
      href: "/admin/content/recent",
    });
    expect(land("view:drafts")).toEqual({
      kind: "open",
      href: "/admin/content/drafts",
    });
  });

  it("opens Scheduled when it was last, for a reader of releases", () => {
    expect(land("view:scheduled", { scheduledOffered: true })).toEqual({
      kind: "open",
      href: "/admin/content/scheduled",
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

  it("opens the oldest pin the panel draws under Pinned, above every heading", () => {
    // Posts pinned: Pinned, drawn first, holds it.
    expect(
      land(null, { pinned: [{ kind: "collection", slug: "posts" }] })
    ).toEqual({ kind: "open", href: "/admin/collections/posts" });
    // A Single of the last heading, pinned before a collection of the first:
    // Pinned lists it first, whatever its heading. Fails against lifting a
    // pin only within its own heading's run: Pages would open.
    expect(
      land(null, {
        pinned: [
          { kind: "single", slug: "homepage" },
          { kind: "collection", slug: "pages" },
        ],
      })
    ).toEqual({ kind: "open", href: "/admin/singles/homepage" });
    // A pin of something the panel does not list is not drawn: the first
    // heading's first row opens.
    expect(
      land(null, { pinned: [{ kind: "collection", slug: "archive" }] })
    ).toEqual({ kind: "open", href: "/admin/collections/pages" });
  });

  it("opens a collection removed from code, then a plugin's item, before saying there is nothing", () => {
    const onlyRemoved = {
      collections: [collection("archive", true)],
      singles: [],
    };
    expect(land(null, { groups: [], lists: onlyRemoved })).toEqual({
      kind: "open",
      href: "/admin/collections/archive",
    });
    expect(
      land(null, {
        groups: [],
        lists: { collections: [], singles: [] },
        pluginItemHrefs: ["/admin/plugins/shop/orders"],
      })
    ).toEqual({ kind: "open", href: "/admin/plugins/shop/orders" });
  });
});

describe("a screen that belongs to another menu", () => {
  /** Every address but those of the named collections opens inside Content. */
  const elsewhere =
    (...slugs: string[]) =>
    (href: string) =>
      !slugs.some(slug => href === `/admin/collections/${slug}`);

  it("passes over the panel's first item for the next one that stays in Content", () => {
    expect(land(null, { staysInContent: elsewhere("pages") })).toEqual({
      kind: "open",
      href: "/admin/collections/posts",
    });
    // Both collections: the Single after them.
    expect(land(null, { staysInContent: elsewhere("pages", "posts") })).toEqual(
      { kind: "open", href: "/admin/singles/homepage" }
    );
  });

  it("passes over a kept last list, however it came to be kept", () => {
    expect(
      land("collection:posts", { staysInContent: elsewhere("posts") })
    ).toEqual({ kind: "open", href: "/admin/collections/pages" });
  });

  it("passes over a pinned row, a collection removed from code and a plugin's item", () => {
    expect(
      land(null, {
        pinned: [{ kind: "collection", slug: "posts" }],
        staysInContent: elsewhere("posts"),
      })
    ).toEqual({ kind: "open", href: "/admin/collections/pages" });
    expect(
      land(null, {
        groups: [],
        lists: { collections: [collection("archive", true)], singles: [] },
        pluginItemHrefs: ["/admin/settings", "/admin/plugins/shop/orders"],
        staysInContent: href =>
          href !== "/admin/collections/archive" && href !== "/admin/settings",
      })
    ).toEqual({ kind: "open", href: "/admin/plugins/shop/orders" });
  });

  it("asks the reader to choose where everything opens in another menu", () => {
    const onlyPages = {
      lists: { collections: [collection("pages")], singles: [] },
      staysInContent: elsewhere("pages"),
    };
    expect(land(null, onlyPages)).toEqual({ kind: "choose" });
    expect(land("collection:pages", onlyPages)).toEqual({ kind: "choose" });
    // The control: with nothing listed at all, there is nothing to choose.
    expect(
      land(null, { ...onlyPages, lists: { collections: [], singles: [] } })
    ).toEqual({ kind: "nothing-to-open" });
  });
});

describe("Content's first item is the row the panel draws first", () => {
  // Pages, then the Homepage, then Posts: three runs, as the panel draws them,
  // each its own kind's list.
  const mixed: ContentMenuGroup[] = [
    {
      kind: "group",
      key: "site",
      name: "Site",
      items: [
        { kind: "collection", slug: "pages" },
        { kind: "single", slug: "homepage" },
        { kind: "collection", slug: "posts" },
      ],
    },
  ];
  it("splits a heading into the panel's runs, wherever the kind changes", () => {
    const held = everydayContentKeys(EVERYTHING, BOTH);
    expect(
      headingRuns(mixed[0] as ContentMenuGroup, held).map(run => [
        run.kind,
        run.items.map(item => item.slug),
      ])
    ).toEqual([
      ["collection", ["pages"]],
      ["single", ["homepage"]],
      ["collection", ["posts"]],
    ]);
  });

  it("opens the first row of the first run once Pinned has nothing to open", () => {
    expect(land(null, { groups: mixed })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
    // Pages pinned: drawn under Pinned and not again under Site, so with it
    // passed over the Homepage, the next run's row, opens.
    expect(
      land(null, {
        groups: mixed,
        pinned: [{ kind: "collection", slug: "pages" }],
        staysInContent: href => href !== "/admin/collections/pages",
      })
    ).toEqual({ kind: "open", href: "/admin/singles/homepage" });
  });
});

describe("a Single that opens in a view of its own", () => {
  // As the panel's link for it does: a Homepage opens in the Page Builder.
  const opensIn = (slug: string) =>
    slug === "homepage"
      ? "/admin/singles/homepage/builder?field=layout"
      : `/admin/singles/${slug}`;

  it("opens there when it is the kept list", () => {
    expect(land("single:homepage", { singleHref: opensIn })).toEqual({
      kind: "open",
      href: "/admin/singles/homepage/builder?field=layout",
    });
  });

  it("opens there when it is the panel's first item", () => {
    expect(
      land(null, { groups: [...GROUPS].reverse(), singleHref: opensIn })
    ).toEqual({
      kind: "open",
      href: "/admin/singles/homepage/builder?field=layout",
    });
  });
});

describe("where Content lands for a person leaving a Single by its back link", () => {
  it("never lands on the Single being left when it is the kept list", () => {
    expect(land("single:homepage", { leaving: "homepage" })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
  });

  it("never lands on the Single being left when it is the panel's first item", () => {
    const homepageFirst = [...GROUPS].reverse();
    expect(land(null, { groups: homepageFirst, leaving: "homepage" })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
    // The control: without leaving, the first item is the Single.
    expect(land(null, { groups: homepageFirst })).toEqual({
      kind: "open",
      href: "/admin/singles/homepage",
    });
  });

  it("lands on the dashboard when the Single being left is all the reader may open", () => {
    expect(
      land("single:homepage", {
        leaving: "homepage",
        lists: { collections: [], singles: [single("homepage")] },
      })
    ).toEqual({ kind: "open", href: "/admin" });
  });

  it("keeps the panel's runs when the Single being left sits between two", () => {
    // The panel draws Pages, then Homepage, then Posts, each its own run.
    const between: ContentMenuGroup[] = [
      {
        kind: "group",
        key: "site",
        name: "Site",
        items: [
          { kind: "collection", slug: "pages" },
          { kind: "single", slug: "homepage" },
          { kind: "collection", slug: "posts" },
        ],
      },
    ];
    expect(land(null, { groups: between, leaving: "homepage" })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
    // The Single being left is passed over under Pinned as well.
    expect(
      land(null, {
        groups: between,
        pinned: [
          { kind: "single", slug: "homepage" },
          { kind: "collection", slug: "posts" },
        ],
        leaving: "homepage",
      })
    ).toEqual({ kind: "open", href: "/admin/collections/posts" });
    // A run holding only the Single being left is passed over for the next.
    const homepageAlone: ContentMenuGroup[] = [
      {
        kind: "group",
        key: "site",
        name: "Site",
        items: [
          { kind: "single", slug: "homepage" },
          { kind: "collection", slug: "pages" },
          { kind: "collection", slug: "posts" },
        ],
      },
    ];
    expect(land(null, { groups: homepageAlone, leaving: "homepage" })).toEqual({
      kind: "open",
      href: "/admin/collections/pages",
    });
  });

  it("passes over a plugin's link to the Single being left, its form or its own views", () => {
    const onlyHomepage = {
      lists: { collections: [], singles: [single("homepage")] },
      leaving: "homepage",
    };
    // Fails against opening the first plugin link as it is: Back to content
    // would reopen the Homepage by another address.
    expect(
      land(null, {
        ...onlyHomepage,
        pluginItemHrefs: [
          "/admin/singles/homepage",
          "/admin/singles/homepage/builder?field=layout",
          "/admin/plugins/shop/orders",
        ],
      })
    ).toEqual({ kind: "open", href: "/admin/plugins/shop/orders" });
    // Only the Single's own addresses: the way out is the dashboard.
    expect(
      land(null, {
        ...onlyHomepage,
        pluginItemHrefs: ["/admin/singles/homepage"],
      })
    ).toEqual({ kind: "open", href: "/admin" });
  });

  it("passes over a plugin's link to the Single being left written without the admin prefix", () => {
    // Every forward adds the prefix, so "/singles/homepage" opens the
    // Homepage as "/admin/singles/homepage" does. Fails against comparing the
    // link as written: Back to content would reopen the Single being left.
    expect(
      land(null, {
        lists: { collections: [], singles: [single("homepage")] },
        leaving: "homepage",
        pluginItemHrefs: [
          "/singles/homepage",
          "singles/homepage/builder",
          "/plugins/shop/orders",
        ],
      })
    ).toEqual({ kind: "open", href: "/plugins/shop/orders" });
  });

  it("still opens a kept list that is not the Single being left", () => {
    expect(land("collection:posts", { leaving: "homepage" })).toEqual({
      kind: "open",
      href: "/admin/collections/posts",
    });
  });
});

describe("Content's address from a page", () => {
  it("names the Single a page is open on, in its form or one of its own views", () => {
    expect(singleOnPath("/admin/singles/homepage")).toBe("homepage");
    expect(singleOnPath("/admin/singles/homepage/builder")).toBe("homepage");
    expect(singleOnPath("/admin/singles/site_settings-2/")).toBe(
      "site_settings-2"
    );
    expect(contentAddressFrom("/admin/singles/homepage/builder")).toBe(
      "/admin/content?leaving=homepage"
    );
  });

  it("is Content's own off a Single's page", () => {
    // The controls: Singles' old address, a list, a deeper path and Content.
    for (const path of [
      "/admin/singles",
      "/admin/collections/posts",
      "/admin/singles/homepage/builder/extra",
      "/admin/content",
    ]) {
      expect(singleOnPath(path), path).toBeNull();
      expect(contentAddressFrom(path), path).toBe("/admin/content");
    }
  });

  it("spells the Single left as Content's address reads it back", () => {
    const address = new URL(contentLeaving("homepage"), "http://admin.invalid");
    expect(address.pathname).toBe("/admin/content");
    expect(singleLeftFrom(address.searchParams.get("leaving"))).toBe(
      "homepage"
    );
  });
});

describe("the Single left, as Content's address names it", () => {
  it("is read only from a slug as the admin spells one", () => {
    expect(singleLeftFrom("homepage")).toBe("homepage");
    expect(singleLeftFrom("site_settings-2")).toBe("site_settings-2");
    for (const value of [
      undefined,
      "",
      "../posts",
      "home page",
      "a".repeat(192),
      ["homepage"],
      "homepage?x=1",
    ]) {
      expect(singleLeftFrom(value), String(value)).toBeNull();
    }
  });
});
