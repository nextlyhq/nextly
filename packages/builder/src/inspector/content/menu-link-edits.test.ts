/**
 * The Menu's link edits, as the list each one stores: what the panel writes
 * as one `update` of the block's `links`, and what a script or an agent
 * writes to make the same change.
 */
import { describe, expect, it } from "vitest";

import {
  addLinks,
  addSubLinks,
  addSubPages,
  canMoveIntoDropdownAbove,
  duplicateLink,
  editLink,
  linksOf,
  moveIntoDropdownAbove,
  moveLink,
  moveOutOfDropdown,
  removeLink,
  subPagesOf,
} from "./menu-link-edits";

/** Ids a test can name: n1, n2, … in the order they are made. */
function ids(): () => string {
  let count = 0;
  return () => `n${String((count += 1))}`;
}

const page = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  entryCollection: "pages",
  entryId: id,
  ...extra,
});

/** Each link's id, a top link's sub-links after it, indented by a dot. */
function shape(stored: unknown): string[] {
  return linksOf(stored).flatMap(link => [
    link.id,
    ...link.children.map(child => `.${child.id}`),
  ]);
}

describe("adding links", () => {
  it("adds picked pages and typed links after the last, in order, each with an id of its own", () => {
    const next = addLinks(
      [page("home")],
      [
        { entryCollection: "pages", entryId: "about" },
        { href: "https://example.com" },
      ],
      ids()
    );
    expect(next).toEqual([
      { id: "home", entryCollection: "pages", entryId: "home" },
      { id: "n1", entryCollection: "pages", entryId: "about" },
      { id: "n2", href: "https://example.com" },
    ]);
  });

  it("stores no label for a picked page, so the page's title shows and follows a rename", () => {
    const [added] = addLinks([], [{ entryCollection: "pages", entryId: "a" }]);
    expect(added).not.toHaveProperty("label");
  });

  it("writes a stored list's links with their ids, so each keeps its id from one edit to the next", () => {
    // A link stored with no id gets the one the page draws it with.
    const next = addLinks([{ label: "Shop", href: "/shop" }], [], ids());
    expect(next).toEqual([{ id: "0", label: "Shop", href: "/shop" }]);
    expect(linksOf(next)[0]?.id).toBe(
      linksOf([{ href: "/shop", label: "Shop" }])[0]?.id
    );
  });
});

describe("editing a link", () => {
  it("sets a typed label, and clearing it goes back to no label at all", () => {
    const labelled = editLink([page("about")], "about", {
      label: " About us ",
    });
    expect(labelled[0]).toMatchObject({ label: "About us" });
    const cleared = editLink(labelled, "about", { label: "" });
    expect(cleared[0]).not.toHaveProperty("label");
  });

  it("goes one place: a picked page clears a typed address, and a typed address clears the page", () => {
    const typed = editLink([page("about")], "about", { href: "/elsewhere" });
    expect(typed[0]).toEqual({ id: "about", href: "/elsewhere" });
    const picked = editLink(typed, "about", {
      entryCollection: "pages",
      entryId: "contact",
    });
    expect(picked[0]).toEqual({
      id: "about",
      entryCollection: "pages",
      entryId: "contact",
    });
  });

  it("edits a sub-link inside its dropdown", () => {
    const stored = [{ ...page("services"), children: [page("repairs")] }];
    const next = editLink(stored, "repairs", { target: "_blank" });
    expect(linksOf(next)[0]?.children[0]?.target).toBe("_blank");
  });

  it("changes nothing for an id the menu doesn't hold", () => {
    const stored = [page("a")];
    expect(editLink(stored, "nope", { label: "x" })).toEqual(stored);
  });
});

describe("moving links", () => {
  it("moves a top link among the top links", () => {
    expect(shape(moveLink([page("a"), page("b"), page("c")], "c", 0))).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("moves a sub-link only within its dropdown", () => {
    const stored = [
      { ...page("a"), children: [page("x"), page("y")] },
      page("b"),
    ];
    expect(shape(moveLink(stored, "y", 0))).toEqual(["a", ".y", ".x", "b"]);
    // Past the end of the dropdown, it stays the dropdown's last.
    expect(shape(moveLink(stored, "x", 5))).toEqual(["a", ".y", ".x", "b"]);
  });

  it("moves a top link into the dropdown above it, as its last sub-link", () => {
    const stored = [{ ...page("a"), children: [page("x")] }, page("b")];
    expect(shape(moveIntoDropdownAbove(stored, "b"))).toEqual([
      "a",
      ".x",
      ".b",
    ]);
  });

  it("never makes a second level: a link with sub-links, or the first link, isn't moved into a dropdown", () => {
    const stored = [page("a"), { ...page("b"), children: [page("x")] }];
    const links = linksOf(stored);
    expect(canMoveIntoDropdownAbove(links, "a")).toBe(false);
    expect(canMoveIntoDropdownAbove(links, "b")).toBe(false);
    expect(canMoveIntoDropdownAbove(links, "x")).toBe(false);
    expect(shape(moveIntoDropdownAbove(stored, "b"))).toEqual(["a", "b", ".x"]);
  });

  it("moves a sub-link out of its dropdown, to right after its top link", () => {
    const stored = [{ ...page("a"), children: [page("x")] }, page("b")];
    expect(shape(moveOutOfDropdown(stored, "x"))).toEqual(["a", "x", "b"]);
  });
});

describe("removing and duplicating", () => {
  it("removes a top link with its sub-links, and a sub-link alone", () => {
    const stored = [{ ...page("a"), children: [page("x")] }, page("b")];
    expect(shape(removeLink(stored, "a"))).toEqual(["b"]);
    expect(shape(removeLink(stored, "x"))).toEqual(["a", "b"]);
  });

  it("puts a copy right after the link, its sub-links copied, every copy with a new id", () => {
    const stored = [{ ...page("a"), children: [page("x")] }, page("b")];
    const next = duplicateLink(stored, "a", ids());
    expect(shape(next)).toEqual(["a", ".x", "n1", ".n2", "b"]);
    expect(linksOf(next)[1]).toMatchObject({ entryId: "a" });
    expect(shape(duplicateLink(stored, "x", ids()))).toEqual([
      "a",
      ".x",
      ".n1",
      "b",
    ]);
  });
});

describe("sub-links", () => {
  it("adds a sub-link to a top link's dropdown", () => {
    expect(
      shape(addSubLinks([page("a")], "a", [{ href: "/x", label: "X" }], ids()))
    ).toEqual(["a", ".n1"]);
  });

  it("never adds one to a sub-link", () => {
    const stored = [{ ...page("a"), children: [page("x")] }];
    expect(shape(addSubLinks(stored, "x", [{ href: "/y" }], ids()))).toEqual([
      "a",
      ".x",
    ]);
  });
});

describe("Add its sub-pages", () => {
  const site = [
    { collection: "pages", id: "services", path: "/services" },
    { collection: "pages", id: "repairs", path: "/services/repairs" },
    { collection: "pages", id: "parts", path: "/services/parts" },
    { collection: "pages", id: "faq", path: "/services/repairs/faq" },
    { collection: "pages", id: "servicesx", path: "/servicesx" },
    { collection: "pages", id: "about", path: "/about" },
  ];

  it("adds the pages under the page's address and a '/', as ordinary sub-links that follow their titles", () => {
    const next = addSubPages(
      [page("services")],
      "services",
      "/services",
      site,
      ids()
    );
    expect(linksOf(next)[0]?.children.map(child => child.entryId)).toEqual([
      "repairs",
      "parts",
      "faq",
    ]);
    // Neither the page itself, nor "/servicesx", nor an unrelated page.
    expect(next[0]).toMatchObject({
      children: [
        { id: "n1", entryCollection: "pages", entryId: "repairs" },
        { id: "n2", entryCollection: "pages", entryId: "parts" },
        { id: "n3", entryCollection: "pages", entryId: "faq" },
      ],
    });
  });

  it("runs once: a page added to the site afterwards does not join the menu", () => {
    const once = addSubPages([page("services")], "services", "/services", site);
    const later = [
      ...site,
      { collection: "pages", id: "sales", path: "/services/sales" },
    ];
    // The stored menu is what the shortcut wrote; nothing reads the site again.
    expect(
      linksOf(once)[0]?.children.map(child => child.entryId)
    ).not.toContain("sales");
    expect(subPagesOf("/services", later)).toHaveLength(4);
  });

  it("adds no page its dropdown already holds, when run again", () => {
    const once = addSubPages([page("services")], "services", "/services", site);
    const twice = addSubPages(once, "services", "/services", site);
    expect(linksOf(twice)[0]?.children).toHaveLength(3);
  });

  it("finds nothing under the home page, whose address every page sits under", () => {
    expect(subPagesOf("/", site)).toEqual([]);
  });

  it("matches an address with or without its trailing '/'", () => {
    expect(subPagesOf("/services/", site).map(each => each.id)).toEqual([
      "repairs",
      "parts",
      "faq",
    ]);
  });
});
