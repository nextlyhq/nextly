import { describe, expect, it } from "vitest";

import {
  getSidebarCollectionsForLanding,
  getSidebarSinglesForLanding,
} from "../sidebar-landing";

import type { ContentMenuGroup } from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";
import { buildCapabilities } from "@admin/hooks/useCurrentUserPermissions";
import type { AdminCapabilities } from "@admin/types/permissions";

// Tests run with a super-admin capabilities stub so the permission filter
// never excludes anything — these tests are about ordering semantics.
// Derived rather than hand-built, for the reason the webhook nav test gives:
// a literal keeps passing after the deriver stops setting a flag it still sets
// for itself. These tests are about ordering, so the permission filter is
// deliberately made to exclude nothing.
const superAdmin: AdminCapabilities = buildCapabilities([], true, {
  isSuperAdmin: true,
  validUntil: null,
  entities: {},
});

/**
 * The Content menu's headings listing every one of `collections` and
 * `singles`, as the server answers them: the tests about order hand the whole
 * list to the menu, so only the order is judged.
 */
function menuListing(
  collections: readonly ApiCollection[],
  singles: readonly ApiSingle[] = []
): ContentMenuGroup[] {
  return [
    {
      kind: "collections",
      items: collections.map(c => ({ kind: "collection", slug: c.name })),
    },
    {
      kind: "singles",
      items: singles.map(s => ({ kind: "single", slug: s.slug })),
    },
  ];
}

function makeCollection(
  name: string,
  overrides: Partial<ApiCollection["admin"]> & {
    label?: string;
    pluralLabel?: string;
  } = {}
): ApiCollection {
  const { label, pluralLabel, ...adminOverrides } = overrides;
  return {
    id: `id-${name}`,
    name,
    label: label ?? name,
    tableName: name,
    schemaDefinition: { fields: [] },
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-05-01T00:00:00Z",
    labels: pluralLabel ? { plural: pluralLabel } : undefined,
    admin: { ...adminOverrides },
  } as unknown as ApiCollection;
}

function makeSingle(
  slug: string,
  overrides: Partial<ApiSingle["admin"]> & { label?: string } = {}
): ApiSingle {
  const { label, ...adminOverrides } = overrides;
  return {
    id: `id-${slug}`,
    slug,
    label: label ?? slug,
    tableName: slug,
    fields: [],
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-05-01T00:00:00Z",
    admin: { ...adminOverrides },
  } as unknown as ApiSingle;
}

describe("getSidebarCollectionsForLanding", () => {
  it("returns an empty array when items is empty", () => {
    expect(
      getSidebarCollectionsForLanding([], {
        groups: [],
        capabilities: superAdmin,
        pinnedCollections: new Set(),
      })
    ).toEqual([]);
  });

  it("places pinned items before everything regardless of order", () => {
    const items = [
      makeCollection("authors", { order: 1 }),
      makeCollection("posts", { order: 50 }),
    ];
    const result = getSidebarCollectionsForLanding(items, {
      groups: menuListing(items),
      capabilities: superAdmin,
      pinnedCollections: new Set(["posts"]),
    });
    expect(result.map(c => c.name)).toEqual(["posts", "authors"]);
  });

  it("orders by admin.order ascending before alphabetical", () => {
    const items = [
      makeCollection("zebras", { order: 1 }),
      makeCollection("alligators", { order: 5 }),
    ];
    const result = getSidebarCollectionsForLanding(items, {
      groups: menuListing(items),
      capabilities: superAdmin,
      pinnedCollections: new Set(),
    });
    expect(result.map(c => c.name)).toEqual(["zebras", "alligators"]);
  });

  it("falls back to alphabetical (by plural label) when orders tie", () => {
    const items = [
      makeCollection("zebras", { order: 100, pluralLabel: "Zebras" }),
      makeCollection("alligators", { order: 100, pluralLabel: "Alligators" }),
    ];
    const result = getSidebarCollectionsForLanding(items, {
      groups: menuListing(items),
      capabilities: superAdmin,
      pinnedCollections: new Set(),
    });
    expect(result.map(c => c.name)).toEqual(["alligators", "zebras"]);
  });

  it("treats missing admin.order as 100 (the documented default)", () => {
    const items = [
      makeCollection("explicit", { order: 50 }),
      makeCollection("implicit"), // no order — defaults to 100
    ];
    const result = getSidebarCollectionsForLanding(items, {
      groups: menuListing(items),
      capabilities: superAdmin,
      pinnedCollections: new Set(),
    });
    expect(result.map(c => c.name)).toEqual(["explicit", "implicit"]);
  });

  it("lists exactly the collections the Content menu's headings list, a plugin's collection placed outside Collections included", () => {
    const items = [
      makeCollection("posts"),
      // A plugin's content collection the server lists under Content.
      makeCollection("pages"),
      // A plugin collection its plugin's own place lists instead.
      makeCollection("forms", { isPlugin: true }),
      // Hidden, so no heading lists it.
      makeCollection("audit", { hidden: true }),
      // A plugin collection in a plugin group of the menu's own.
      makeCollection("products", { isPlugin: true }),
    ];
    const groups: ContentMenuGroup[] = [
      {
        kind: "collections",
        items: [
          { kind: "collection", slug: "posts" },
          { kind: "collection", slug: "pages" },
        ],
      },
      {
        kind: "plugin",
        plugin: "shop",
        items: [{ kind: "collection", slug: "products" }],
      },
    ];
    const result = getSidebarCollectionsForLanding(items, {
      groups,
      capabilities: superAdmin,
      pinnedCollections: new Set(),
    });
    expect(result.map(c => c.name).sort()).toEqual([
      "pages",
      "posts",
      "products",
    ]);
  });

  it("lists no collection while the menu's headings list none", () => {
    const result = getSidebarCollectionsForLanding([makeCollection("posts")], {
      groups: [],
      capabilities: superAdmin,
      pinnedCollections: new Set(),
    });
    expect(result).toEqual([]);
  });
});

describe("getSidebarCollectionsForLanding with Content menu groups", () => {
  const deps = (items: ApiCollection[], pinned: string[] = []) => ({
    groups: menuListing(items),
    capabilities: superAdmin,
    pinnedCollections: new Set(pinned),
  });

  it("lists a collection naming a group of its own, before the ungrouped ones", () => {
    const items = [
      makeCollection("posts", { order: 1 }),
      makeCollection("products", { group: "Shop", order: 50 }),
    ];
    expect(
      getSidebarCollectionsForLanding(items, deps(items)).map(c => c.name)
    ).toEqual(["products", "posts"]);
  });

  it("puts each group where its first collection appears, its collections together", () => {
    const items = [
      makeCollection("newsletters", { group: "Marketing", order: 30 }),
      makeCollection("products", { group: "Shop", order: 20 }),
      makeCollection("case-studies", { group: "Marketing", order: 10 }),
      makeCollection("orders", { group: "Shop", order: 40 }),
    ];
    expect(
      getSidebarCollectionsForLanding(items, deps(items)).map(c => c.name)
    ).toEqual(["case-studies", "newsletters", "products", "orders"]);
  });

  it("moves a pinned collection up its own group, not its group past others", () => {
    const items = [
      makeCollection("case-studies", { group: "Marketing", order: 10 }),
      makeCollection("products", { group: "Shop", order: 20 }),
      makeCollection("orders", { group: "Shop", order: 40 }),
    ];
    expect(
      getSidebarCollectionsForLanding(items, deps(items, ["orders"])).map(
        c => c.name
      )
    ).toEqual(["case-studies", "orders", "products"]);
  });

  // The server answers no `group` for a `sidebarGroup` naming a built-in
  // section, so the collection is ungrouped.
  it("reads the built-in section's name as no group", () => {
    const items = [
      makeCollection("pages", { sidebarGroup: "collections", order: 1 }),
      makeCollection("products", { group: "Shop", order: 50 }),
    ];
    expect(
      getSidebarCollectionsForLanding(items, deps(items)).map(c => c.name)
    ).toEqual(["products", "pages"]);
  });
});

describe("getSidebarSinglesForLanding", () => {
  it("uses the same pinned/order/name comparator as collections", () => {
    const items = [
      makeSingle("zebras", { order: 1 }),
      makeSingle("alligators", { order: 5 }),
      makeSingle("kittens", { order: 5 }),
    ];
    const result = getSidebarSinglesForLanding(items, {
      groups: menuListing([], items),
      capabilities: superAdmin,
      pinnedSingles: new Set(["kittens"]),
    });
    expect(result.map(s => s.slug)).toEqual([
      "kittens", // pinned wins
      "zebras", // order=1 next
      "alligators", // order=5 first alphabetically
    ]);
  });

  it("lists a Single that names a sidebar group, where it would otherwise be listed nowhere", () => {
    const items = [
      makeSingle("banner", { sidebarGroup: "marketing", order: 1 }),
      makeSingle("footer", { order: 5 }),
    ];
    const result = getSidebarSinglesForLanding(items, {
      groups: menuListing([], items),
      capabilities: superAdmin,
      pinnedSingles: new Set(),
    });
    expect(result.map(s => s.slug)).toEqual(["banner", "footer"]);
  });

  it("lists exactly the Singles the Content menu's headings list", () => {
    const items = [
      makeSingle("homepage"),
      makeSingle("site-style"),
      makeSingle("hidden", { hidden: true }),
    ];
    const groups: ContentMenuGroup[] = [
      { kind: "singles", items: [{ kind: "single", slug: "homepage" }] },
    ];
    const result = getSidebarSinglesForLanding(items, {
      groups,
      capabilities: superAdmin,
      pinnedSingles: new Set(),
    });
    expect(result.map(s => s.slug)).toEqual(["homepage"]);
  });
});
