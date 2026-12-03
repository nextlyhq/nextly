/**
 * Where a form is placed, through components: a component's own document is
 * not a page, so it is replaced by the pages placing it, levels deep, each
 * page once; and a page the asker may not read is counted, never named.
 */
import { describe, expect, it } from "vitest";

import type { HostRef } from "../fields/blocks-composition-setup";
import { formRefOf } from "../form-usage";

import {
  countPlacements,
  placementsOf,
  type LayoutSet,
  type PlacementReads,
} from "./placements";

/** A form index row placing `formRef` on `entity`'s `entityKey`. */
function row(
  id: string,
  entity: string,
  entityKey: string,
  formRef: string,
  variant = "published"
) {
  return {
    id,
    scope: "collection",
    entity,
    entityKey,
    field: "content",
    locale: "",
    variant,
    kind: "reference",
    formRef,
  };
}

function reads(
  rows: unknown[],
  hostsOf: Record<string, HostRef[]>,
  readableIds: ReadonlySet<string>,
  componentIndexWhole = true,
  sets: LayoutSet[] = []
): PlacementReads {
  return {
    rows: () => async () => ({ items: rows, hasNext: false }),
    publishedRows: () => async () => ({
      items: rows.filter(
        item => (item as { variant: string }).variant === "published"
      ),
      hasNext: false,
    }),
    health: async () => ({
      coversExistingDocuments: true,
      anyUndetermined: false,
    }),
    componentsSlug: () => "components",
    layoutSets: async () => ({ sets, complete: true }),
    siteDefault: async () => "main",
    layoutsSlug: () => "layouts",
    layoutEditHref: id => `/sets/${id}`,
    hosts: () => ({
      whole: async () => componentIndexWhole,
      placing: async ids => ({
        hosts: ids.flatMap(id => hostsOf[id] ?? []),
        complete: true,
      }),
    }),
    publishedHosts: () => ({
      whole: async () => componentIndexWhole,
      placing: async ids => ({
        hosts: ids.flatMap(id => hostsOf[id] ?? []),
        complete: true,
      }),
    }),
    readable: async (collection, ids) =>
      ids
        .filter(id => readableIds.has(id))
        .map(id => ({ id, title: `${collection} ${id}`, published: true })),
  };
}

const page = (id: string): HostRef => ({
  slug: "pages",
  id,
  field: "content",
  localized: false,
});
const component = (id: string): HostRef => ({
  ...page(id),
  slug: "components",
});

describe("the pages a form is placed on, through components", () => {
  it("follows components to the pages placing them, each page once", async () => {
    const formRef = formRefOf("acme", "f1");
    const placed = reads(
      [
        row("1", "pages", "home", formRef),
        row("2", "components", "card", formRef),
      ],
      // The card sits in a section component, and on the home page itself;
      // the section sits on two pages.
      {
        card: [component("section"), page("home")],
        section: [page("a"), page("b")],
      },
      new Set(["home", "a"])
    );
    const answer = await placementsOf(placed, "acme", "f1", {
      as: "user",
      user: { id: "u1" } as never,
    });
    expect(answer.pages.map(entry => entry.id).sort()).toEqual(["a", "home"]);
    // Page b places it too, and the asker may not read it.
    expect(answer.hidden).toBe(1);
    expect(answer.complete).toBe(true);
    expect((await countPlacements(placed, "acme", ["f1"])).get("f1")).toEqual({
      count: 3,
      layouts: 0,
      complete: true,
    });
  });

  it("names nothing to the public, and counts every page", async () => {
    const answer = await placementsOf(
      reads(
        [row("1", "pages", "home", formRefOf("acme", "f1"))],
        {},
        new Set(["home"])
      ),
      "acme",
      "f1",
      { as: "public" }
    );
    expect(answer).toEqual({
      pages: [],
      layouts: [],
      hidden: 1,
      hiddenLayouts: 0,
      complete: true,
    });
  });

  it("says at least while the component index it follows is not whole", async () => {
    const formRef = formRefOf("acme", "f1");
    const rows = [
      row("1", "pages", "home", formRef),
      row("2", "components", "card", formRef),
    ];
    const hosts = { card: [page("a")] };
    const following = reads(rows, hosts, new Set(["home", "a"]), false);
    expect(
      (await countPlacements(following, "acme", ["f1"])).get("f1")
    ).toEqual({ count: 2, layouts: 0, complete: false });
    // A form placed on pages only follows no component, so that index's
    // health is not its business.
    const direct = reads([rows[0]], hosts, new Set(["home"]), false);
    expect((await countPlacements(direct, "acme", ["f1"])).get("f1")).toEqual({
      count: 1,
      layouts: 0,
      complete: true,
    });
  });

  it("lists the sets naming a component it reached, the default said", async () => {
    const formRef = formRefOf("acme", "f1");
    const placed = reads(
      [row("1", "components", "card", formRef)],
      // The card sits in the footer strip, which two sets name.
      { card: [component("strip")] },
      new Set(["main", "promo"]),
      true,
      [
        {
          id: "main",
          published: new Set(["strip"]),
          named: new Set(["strip"]),
        },
        // Only its unpublished edit names the strip.
        { id: "promo", published: new Set(), named: new Set(["strip"]) },
        {
          id: "quiet",
          published: new Set(["other"]),
          named: new Set(["other"]),
        },
      ]
    );
    const answer = await placementsOf(placed, "acme", "f1", {
      as: "user",
      user: { id: "u1" } as never,
    });
    expect(answer.pages).toEqual([]);
    expect(answer.layouts).toEqual([
      {
        collection: "layouts",
        id: "main",
        title: "layouts main",
        published: true,
        siteDefault: true,
        editHref: "/sets/main",
      },
      {
        collection: "layouts",
        id: "promo",
        title: "layouts promo",
        published: false,
        editHref: "/sets/promo",
      },
    ]);
    expect((await countPlacements(placed, "acme", ["f1"])).get("f1")).toEqual({
      count: 0,
      layouts: 2,
      complete: true,
    });
  });

  it("calls a set published only where its whole path to the form is", async () => {
    const formRef = formRefOf("acme", "f1");
    // The strip holds the form only in its unpublished draft.
    const placed = reads(
      [row("1", "components", "strip", formRef, "draft")],
      {},
      new Set(["main"]),
      true,
      [{ id: "main", published: new Set(["strip"]), named: new Set(["strip"]) }]
    );
    const answer = await placementsOf(placed, "acme", "f1", {
      as: "user",
      user: { id: "u1" } as never,
    });
    expect(answer.layouts.map(set => [set.id, set.published])).toEqual([
      ["main", false],
    ]);
  });
});
