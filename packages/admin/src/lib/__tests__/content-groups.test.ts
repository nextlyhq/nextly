/**
 * The Content menu groups a collection by its group's name with case ignored,
 * so a site whose older saves stored "blog" and whose newer ones store "Blog"
 * shows one heading, under one spelling: the first in list order with a
 * capital letter, else the first. The group's key, which its fold is
 * remembered by, is the same whichever spelling is shown.
 */
import { describe, expect, it } from "vitest";

import type { ApiCollection } from "@admin/types/entities";

import { collectionSidebarGroup, groupCollections } from "../content-groups";

function collection(name: string, group?: string): ApiCollection {
  return {
    id: name,
    name,
    label: name,
    admin: group === undefined ? {} : { group },
  } as unknown as ApiCollection;
}

function headings(collections: ApiCollection[]) {
  return groupCollections(collections).map(group => ({
    slug: group.slug,
    name: group.name,
    items: group.items.map(item => item.name),
  }));
}

describe("groupCollections", () => {
  it("lists every spelling of one name under one heading, shown with a capital letter", () => {
    expect(
      headings([
        collection("news", "blog"),
        collection("posts", "Blog"),
        collection("authors", " BLOG "),
        collection("pages"),
      ])
    ).toEqual([
      { slug: "blog", name: "Blog", items: ["news", "posts", "authors"] },
      { slug: null, name: "", items: ["pages"] },
    ]);
  });

  it("shows the first spelling with a capital letter, whatever comes after it", () => {
    expect(
      headings([
        collection("posts", "Online Shop"),
        collection("products", "online shop"),
        collection("offers", "ONLINE SHOP"),
      ])
    ).toEqual([
      {
        slug: "online shop",
        name: "Online Shop",
        items: ["posts", "products", "offers"],
      },
    ]);
  });

  it("shows the name as written when no spelling has a capital letter", () => {
    expect(headings([collection("posts", "blog")])).toEqual([
      { slug: "blog", name: "blog", items: ["posts"] },
    ]);
  });
});

describe("collectionSidebarGroup", () => {
  it("keys every spelling of one name alike, and no group as null", () => {
    expect(collectionSidebarGroup(collection("a", "Blog"))).toBe("blog");
    expect(collectionSidebarGroup(collection("b", " blog "))).toBe("blog");
    expect(collectionSidebarGroup(collection("c", "  "))).toBeNull();
    expect(collectionSidebarGroup(collection("d"))).toBeNull();
  });
});
