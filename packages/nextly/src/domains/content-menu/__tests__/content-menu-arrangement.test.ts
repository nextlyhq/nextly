/**
 * The Content menu's arrangement: the site's groups with collections and
 * Singles together, in `admin.order` then declaration order, each group where
 * its first item falls; ungrouped items under Collections then Singles; a
 * plugin placed in the menu as one group, last; one placed elsewhere left out.
 *
 * @module domains/content-menu/__tests__/content-menu-arrangement.test
 */
import { describe, expect, it } from "vitest";

import {
  arrangeContentMenu,
  type ContentMenuDeclarations,
  type ContentMenuGroup,
} from "../content-menu-arrangement";

const row = (
  slug: string,
  admin: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
) => ({ slug, admin, ...extra });

const declared = (
  collections: string[],
  singles: string[],
  plugins: ContentMenuDeclarations["plugins"] = []
): ContentMenuDeclarations => ({ collections, singles, plugins });

/** Each heading as `name: kind/slug, ...`, so a test reads as the panel does. */
const shape = (groups: ContentMenuGroup[]) =>
  groups.map(group => {
    const label =
      group.kind === "group"
        ? group.name
        : group.kind === "plugin"
          ? `plugin ${group.plugin}`
          : group.kind;
    return `${label}: ${group.items.map(i => `${i.kind}/${i.slug}`).join(", ")}`;
  });

describe("the site's groups", () => {
  it("hold collections and Singles together, each in admin.order then declaration order", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("posts", { group: "Blog" }),
          row("pages", { group: "Site" }),
          row("authors", { group: "Blog", order: 50 }),
        ],
        singles: [
          row("announcement", { group: "Blog" }),
          row("homepage", { group: "Site" }),
        ],
      },
      declared(["posts", "pages", "authors"], ["announcement", "homepage"])
    );
    expect(shape(groups)).toEqual([
      "Blog: collection/authors, collection/posts, single/announcement",
      "Site: collection/pages, single/homepage",
    ]);
  });

  it("place a group where its first item falls, so an early Single brings its group first", () => {
    const groups = arrangeContentMenu(
      {
        collections: [row("posts", { group: "Blog" })],
        singles: [row("settings", { group: "Site", order: 1 })],
      },
      declared(["posts"], ["settings"])
    );
    expect(groups.map(g => (g.kind === "group" ? g.name : g.kind))).toEqual([
      "Site",
      "Blog",
    ]);
  });

  it("are one group whatever the case or spaces of its name, shown by a spelling with a capital", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("posts", { group: " blog" }),
          row("tags", { group: "Blog " }),
        ],
        singles: [],
      },
      declared(["posts", "tags"], [])
    );
    expect(groups).toEqual([
      {
        kind: "group",
        key: "blog",
        name: "Blog",
        items: [
          { kind: "collection", slug: "posts" },
          { kind: "collection", slug: "tags" },
        ],
      },
    ]);
  });

  it("list the types the Schema Builder made after the ones in code, in the order they were made", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("late", {}, { createdAt: "2026-11-02T00:00:00Z" }),
          row("early", {}, { createdAt: "2026-11-01T00:00:00Z" }),
          row("coded", {}, { createdAt: "2026-12-01T00:00:00Z" }),
        ],
        singles: [],
      },
      declared(["coded"], [])
    );
    expect(shape(groups)).toEqual([
      "collections: collection/coded, collection/early, collection/late",
    ]);
  });
});

describe("the items that name no group", () => {
  it("sit under Collections and then Singles, after the groups", () => {
    const groups = arrangeContentMenu(
      {
        collections: [row("media-kit"), row("posts", { group: "Blog" })],
        singles: [row("homepage")],
      },
      declared(["media-kit", "posts"], ["homepage"])
    );
    expect(shape(groups)).toEqual([
      "Blog: collection/posts",
      "collections: collection/media-kit",
      "singles: single/homepage",
    ]);
  });

  it("are all there is on a site that sets no groups", () => {
    const groups = arrangeContentMenu(
      { collections: [row("posts"), row("pages")], singles: [row("homepage")] },
      declared(["posts", "pages"], ["homepage"])
    );
    expect(groups.map(g => g.kind)).toEqual(["collections", "singles"]);
  });

  it("leave a heading out when nothing is under it", () => {
    const groups = arrangeContentMenu(
      { collections: [row("posts")], singles: [] },
      declared(["posts"], [])
    );
    expect(groups.map(g => g.kind)).toEqual(["collections"]);
  });
});

describe("a plugin's types", () => {
  const plugins: ContentMenuDeclarations["plugins"] = [
    { name: "shop", inContentMenu: true },
    { name: "forms", inContentMenu: false },
  ];

  it("form one group of the plugin's, last, when it is placed in the menu, whatever group they name", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("products", { group: "Blog" }, { source: "plugin:shop" }),
          row("posts", { group: "Blog" }),
        ],
        singles: [
          row("shop-settings", {}, { source: "plugin:shop" }),
          row("homepage"),
        ],
      },
      declared(["posts"], ["homepage"], plugins)
    );
    expect(shape(groups)).toEqual([
      "Blog: collection/posts",
      "singles: single/homepage",
      "plugin shop: collection/products, single/shop-settings",
    ]);
  });

  it("leave a plugin's Singles listed as the site's own when it has its own place, which lists only its collections", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("forms", { isPlugin: true }, { source: "plugin:forms" }),
        ],
        singles: [
          row("form-settings", {}, { source: "plugin:forms" }),
          row("homepage"),
        ],
      },
      declared([], ["homepage"], plugins)
    );
    expect(shape(groups)).toEqual([
      "singles: single/homepage, single/form-settings",
    ]);
  });

  it("are left out when the plugin has its own place, such as a rail item, which lists them", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("forms", { isPlugin: true }, { source: "plugin:forms" }),
          row("submissions", { isPlugin: true }, { source: "plugin:forms" }),
          row("posts"),
        ],
        singles: [],
      },
      declared(["posts"], [], plugins)
    );
    expect(shape(groups)).toEqual(["collections: collection/posts"]);
  });

  it("list a collection the plugin's own place does not list as the site's own, placed outside Collections though the plugin is", () => {
    // A plugin's own place lists only the collections marked `isPlugin`; one
    // that is not, such as a page builder's Pages, is listed nowhere else.
    const groups = arrangeContentMenu(
      {
        collections: [
          row("pages", {}, { source: "plugin:forms" }),
          row("forms", { isPlugin: true }, { source: "plugin:forms" }),
          row("posts"),
        ],
        singles: [],
      },
      declared(["posts"], [], plugins)
    );
    expect(shape(groups)).toEqual([
      "collections: collection/posts, collection/pages",
    ]);
  });

  it("are arranged as the site's own when the configuration no longer declares the plugin", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("legacy", { group: "Old" }, { source: "plugin:gone" }),
        ],
        singles: [],
      },
      declared([], [], plugins)
    );
    expect(shape(groups)).toEqual(["Old: collection/legacy"]);
  });
});

describe("a type marked hidden", () => {
  it("is not listed, and its group is left out when it held only that", () => {
    const groups = arrangeContentMenu(
      {
        collections: [
          row("audit", { group: "System", hidden: true }),
          row("posts"),
        ],
        singles: [],
      },
      declared(["audit", "posts"], [])
    );
    expect(shape(groups)).toEqual(["collections: collection/posts"]);
  });
});
