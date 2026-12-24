/**
 * The Menu's page checks over stored documents, with where its picked pages
 * stand given as the one fact the editor reads for the page.
 */
import type { BlockDocument, BlockNode } from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { describe, expect, it } from "vitest";

import { CORE_PAGE_CHECKS } from "./core-checks";
import { refKey as linkedPageKey } from "../inspector/content/menu-link-edits";

import { MENU_LINKS_CHECK, MENU_NAMES_CHECK } from "./menu-checks";
import type { LinkedPageFact } from "./page-facts";
import { runPageChecks, type PageRegionDocument } from "./page-checks";

const BLOCKS = new Map(coreBlocks.map(block => [block.name, block]));

function menu(
  id: string,
  links: Record<string, unknown>[],
  props: Record<string, unknown> = {}
): BlockNode {
  return { id, type: "core/menu", version: 1, props: { links, ...props } };
}

const page = (id: string, extra: Record<string, unknown> = {}) => ({
  id: `l-${id}`,
  entryCollection: "pages",
  entryId: id,
  ...extra,
});

/** The site's pages as one read answered them. */
function facts(
  pages: Record<string, LinkedPageFact>
): ReadonlyMap<string, LinkedPageFact> {
  return new Map(
    Object.entries(pages).map(([id, fact]) => [
      linkedPageKey("pages", id),
      fact,
    ])
  );
}

function found(
  nodes: BlockNode[],
  options: {
    linkedPages?: ReadonlyMap<string, LinkedPageFact>;
    regions?: PageRegionDocument[];
  } = {}
) {
  const document: BlockDocument = { formatVersion: 1, kind: "page", nodes };
  return runPageChecks(
    {
      document,
      blocks: type => BLOCKS.get(type) as never,
      ...(options.regions === undefined ? {} : { regions: options.regions }),
      facts:
        options.linkedPages === undefined
          ? {}
          : { linkedPages: options.linkedPages },
    },
    [MENU_LINKS_CHECK, MENU_NAMES_CHECK]
  ).findings.map(({ nodeId, what, todo, fix, opens }) => ({
    nodeId,
    what,
    todo,
    fix,
    ...(opens === undefined ? {} : { opens: opens.href }),
  }));
}

const SITE = facts({
  about: { title: "About", published: true },
  parts: { title: "Parts", published: false },
  blank: { title: "", published: true },
  gone: null,
});

describe("a menu's links", () => {
  it("lists a link to a page that's gone, and opens its row", () => {
    expect(found([menu("m", [page("gone")])], { linkedPages: SITE })).toEqual([
      {
        nodeId: "m",
        what: "Menu link goes to a page that isn’t there",
        todo: "Pick another page for it in Links, or remove it.",
        fix: { tab: "content", id: "links", item: "l-gone" },
      },
    ]);
  });

  it("lists a link to a page that isn't published, a sub-link too", () => {
    expect(
      found([menu("m", [{ ...page("about"), children: [page("parts")] }])], {
        linkedPages: SITE,
      })
    ).toEqual([
      {
        nodeId: "m",
        what: "Menu link goes to a page that isn’t published",
        todo: "Publish the page, or pick another one in Links.",
        fix: { tab: "content", id: "links", item: "l-parts" },
      },
    ]);
  });

  it("lists a link with no label and no page title to stand in for one", () => {
    expect(
      found(
        [
          menu("m", [
            { id: "typed", href: "/shop" },
            page("blank"),
            page("about"),
            page("blank", { id: "named", label: "Ours" }),
          ]),
        ],
        { linkedPages: SITE }
      ).map(each => [each.what, each.fix?.item])
    ).toEqual([
      ["Menu link has no label", "typed"],
      ["Menu link has no label", "l-blank"],
    ]);
  });

  it("lists a link with nowhere to go, a sub-link too, but not a top link that opens its sub-links", () => {
    expect(
      found(
        [
          menu("m", [
            { id: "nowhere", label: "Contact" },
            { id: "unsafe", label: "Run", href: "javascript:alert(1)" },
            {
              id: "opener",
              label: "Services",
              children: [
                { id: "child", label: "Repairs" },
                { id: "drawn", label: "Parts", href: "/parts" },
              ],
            },
            { id: "typed", label: "Shop", href: "/shop" },
          ]),
        ],
        { linkedPages: SITE }
      )
    ).toEqual(
      ["nowhere", "unsafe", "child"].map(item => ({
        nodeId: "m",
        what: "Menu link has no address",
        todo: "Pick a page or paste a link for it in Links.",
        fix: { tab: "content", id: "links", item },
      }))
    );
  });

  it("lists a top link with no address whose every sub-link is left out too, as the page leaves both out", () => {
    expect(
      found(
        [
          menu("m", [
            {
              id: "empty-opener",
              label: "Services",
              children: [{ id: "child", label: "Repairs" }],
            },
            {
              id: "draft-opener",
              label: "Parts",
              children: [page("parts")],
            },
          ]),
        ],
        { linkedPages: SITE }
      ).map(each => [each.what, each.fix?.item])
    ).toEqual([
      ["Menu link has no address", "empty-opener"],
      ["Menu link has no address", "child"],
      ["Menu link has no address", "draft-opener"],
      ["Menu link goes to a page that isn’t published", "l-parts"],
    ]);
  });

  it("keeps a top link that opens a dropdown whose sub-link stands in by its typed address for a page that's gone", () => {
    expect(
      found(
        [
          menu("m", [
            {
              id: "opener",
              label: "Services",
              children: [page("gone", { label: "Repairs", href: "/repairs" })],
            },
          ]),
        ],
        { linkedPages: SITE }
      ).map(each => [each.what, each.fix?.item])
    ).toEqual([["Menu link goes to a page that isn’t there", "l-gone"]]);
  });

  it("lists a picked page with no title of its own and a link with no label, whatever the list calls the page", () => {
    // The site's pages read with no title of their own as an empty one.
    const untitled = facts({ nameless: { title: "", published: true } });
    expect(
      found([menu("m", [page("nameless")])], { linkedPages: untitled }).map(
        each => each.what
      )
    ).toEqual(["Menu link has no label"]);
  });

  it("judges no picked page without the read of where they stand", () => {
    expect(found([menu("m", [page("gone"), page("parts")])])).toEqual([]);
  });

  it("finds a menu in the site header too, pointing at the header's own editor", () => {
    const header: PageRegionDocument = {
      area: "header",
      document: {
        formatVersion: 1,
        kind: "page",
        nodes: [menu("h", [page("gone")])],
      },
      edit: {
        href: "/admin/header",
        text: "Edit header",
        name: "Edit the site header",
      },
    };
    expect(found([], { linkedPages: SITE, regions: [header] })).toEqual([
      {
        nodeId: undefined,
        what: "Menu link goes to a page that isn’t there in the site header",
        todo: "Pick another page for it in Links, or remove it.",
        fix: undefined,
        opens: "/admin/header",
      },
    ]);
  });

  it("is run with the builder's own checks", () => {
    expect(CORE_PAGE_CHECKS).toContain(MENU_LINKS_CHECK);
    expect(CORE_PAGE_CHECKS).toContain(MENU_NAMES_CHECK);
  });
});

describe("two menus with one name", () => {
  const one = [{ id: "a", label: "A", href: "/a" }];

  it("says two menus are both called Menu, on the second, opening its name in Advanced", () => {
    expect(found([menu("m1", one), menu("m2", one)])).toEqual([
      {
        nodeId: "m2",
        what: "Two menus are both called Menu",
        todo: "Give one another name in Advanced.",
        fix: { tab: "advanced", id: "ariaLabel" },
      },
    ]);
  });

  it("compares the names screen readers hear: a typed name, ignoring case", () => {
    expect(
      found([
        menu("m1", one, { ariaLabel: "Footer links" }),
        menu("m2", one, { ariaLabel: "footer links" }),
      ]).map(each => each.what)
    ).toEqual(["Two menus are both called footer links"]);
    expect(
      found([menu("m1", one), menu("m2", one, { ariaLabel: "Shop" })])
    ).toEqual([]);
  });

  it("calls the header's menu Main menu, so it and a page's menu differ", () => {
    const header: PageRegionDocument = {
      area: "header",
      document: { formatVersion: 1, kind: "page", nodes: [menu("h", one)] },
    };
    expect(found([menu("m", one)], { regions: [header] })).toEqual([]);
  });

  it("leaves out a menu whose every link is left off the page, which draws nothing", () => {
    expect(
      found([menu("m1", one), menu("m2", [page("gone"), page("parts")])], {
        linkedPages: SITE,
      }).filter(each => each.what.startsWith("Two menus"))
    ).toEqual([]);
    // A typed address standing in for a page that is gone still draws.
    expect(
      found(
        [
          menu("m1", one),
          menu("m2", [page("gone", { label: "Old", href: "/old" })]),
        ],
        { linkedPages: SITE }
      ).filter(each => each.what.startsWith("Two menus"))
    ).toHaveLength(1);
  });

  it("counts a menu whose pages it hasn't read yet, as it may well draw", () => {
    expect(
      found([menu("m1", one), menu("m2", [page("gone")])]).map(
        each => each.what
      )
    ).toEqual(["Two menus are both called Menu"]);
  });

  it("leaves out a menu with no links, which draws nothing", () => {
    expect(found([menu("m1", one), menu("m2", [])])).toEqual([]);
  });
});
