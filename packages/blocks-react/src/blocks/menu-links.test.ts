/**
 * A Menu's stored links read back: one level of sub-links and no more,
 * whatever was written, and ids that name the same link each time the
 * same value is read.
 */
import { describe, expect, it } from "vitest";

import { everyLink, MENU_LINKS_PROP, menuLinksOf } from "./menu-links";

describe("a Menu's links", () => {
  it("declares sub-links that cannot hold sub-links of their own", () => {
    const item = MENU_LINKS_PROP.item as Record<
      string,
      { readonly item?: Record<string, unknown> }
    >;
    expect(Object.keys(item)).toContain("children");
    expect(Object.keys(item.children?.item ?? {})).toContain("entryId");
    expect(Object.keys(item.children?.item ?? {})).not.toContain("children");
  });

  it("drops a sub-link's own sub-links when it reads what is stored", () => {
    const links = menuLinksOf([
      {
        id: "services",
        label: "Services",
        children: [
          {
            id: "repairs",
            label: "Repairs",
            href: "/repairs",
            children: [{ id: "deep", label: "Too deep", href: "/deep" }],
          },
        ],
      },
    ]);
    expect(links[0]?.children.map(child => child.id)).toEqual(["repairs"]);
    expect(links[0]?.children[0]?.children).toEqual([]);
    expect(everyLink(links).map(link => link.id)).toEqual([
      "services",
      "repairs",
    ]);
  });

  it("keeps each stored id, so the same value reads as the same links every time", () => {
    const stored = [
      { id: "a1", label: "Home", href: "/" },
      { id: "b2", label: "More", children: [{ id: "c3", href: "/c" }] },
    ];
    const first = menuLinksOf(stored);
    const second = menuLinksOf(JSON.parse(JSON.stringify(stored)));
    expect(everyLink(first).map(link => link.id)).toEqual(["a1", "b2", "c3"]);
    expect(second).toEqual(first);
  });

  it("gives a link with no usable id, or an id already taken, one made from its place", () => {
    const links = menuLinksOf([
      { label: "Home", href: "/" },
      { id: "same", label: "One", href: "/1" },
      { id: "same", label: "Two", href: "/2", children: [{ href: "/x" }] },
      { id: { not: "text" }, label: "Three", href: "/3" },
    ]);
    expect(everyLink(links).map(link => link.id)).toEqual([
      "0",
      "same",
      "2",
      "2.0",
      "3",
    ]);
  });

  it("never gives a made id that a kept stored id already holds", () => {
    const links = menuLinksOf([
      { id: "1", label: "One", href: "/1" },
      { label: "Two", href: "/2" },
      { id: "1-1", label: "Three", href: "/3" },
    ]);
    const ids = everyLink(links).map(link => link.id);
    expect(ids[0]).toBe("1");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reads each field as its type, and skips what is not a link", () => {
    const links = menuLinksOf([
      "not a link",
      null,
      {
        id: "x",
        label: ["not", "text"],
        href: "/x",
        entryCollection: "pages",
        entryId: "p1",
        target: "_top",
        rel: "nofollow",
      },
    ]);
    expect(links).toEqual([
      {
        id: "x",
        label: "",
        href: "/x",
        entryCollection: "pages",
        entryId: "p1",
        rel: "nofollow",
        children: [],
      },
    ]);
    expect(menuLinksOf("links")).toEqual([]);
  });
});
