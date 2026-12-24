/**
 * Which rows Recent draws while a document is being opened: one for it from
 * the first draw, its title once its own read answers, and an empty place,
 * never a title, where it did not open. The number of rows is the same
 * through all of it, so the menu below stays where it is.
 */
import { describe, expect, it } from "vitest";

import type { RecentItem } from "@admin/hooks/queries/useRecentItems";
import { resolveRoute } from "@admin/lib/routing";

import {
  type OpenedRecent,
  type RecentRow,
  recentRows,
  targetOnRoute,
} from "../lib/recent-rows";

const item = (entryId: string, title = entryId): RecentItem => ({
  targetType: "entry",
  targetSlug: "posts",
  entryId,
  title,
  openedAt: "2026-12-18T09:00:00.000Z",
});
const opening = (
  entryId: string,
  outcome?: OpenedRecent["outcome"]
): OpenedRecent => ({
  target: { targetType: "entry", targetSlug: "posts", entryId },
  outcome,
});
/** Each row by its title, or by what stands in its place. */
const drawn = (rows: readonly RecentRow[]): string[] =>
  rows.map(row => (row.kind === "item" ? row.item.title : `(${row.kind})`));

const A = item("a", "Alpha");
const B = item("b", "Beta");
const C = item("c", "Gamma");

describe("the rows Recent draws", () => {
  it("lists the newest three when nothing is being opened", () => {
    expect(drawn(recentRows([A, B, C, item("d")], null, 3))).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    expect(recentRows([], null, 3)).toEqual([]);
  });

  it.each([
    ["none", [], []],
    ["one", [A], ["Alpha"]],
    // Full: the oldest gives up its row in the same draw.
    ["three", [A, B, C], ["Alpha", "Beta"]],
  ])(
    "gives the document being opened its row at once, over %s",
    (_, items, others) => {
      expect(drawn(recentRows(items, opening("new"), 3))).toEqual([
        "(opening)",
        ...others,
      ]);
      expect(
        drawn(recentRows(items, opening("new", { title: "New" }), 3))
      ).toEqual(["New", ...others]);
      expect(drawn(recentRows(items, opening("new", "not-opened"), 3))).toEqual(
        ["(gone)", ...others]
      );
    }
  );

  it("leads with a listed document as it opens, once and by its title", () => {
    expect(drawn(recentRows([A, B, C], opening("c"), 3))).toEqual([
      "Gamma",
      "Alpha",
      "Beta",
    ]);
  });

  it("drops a listed document's title once it does not open", () => {
    expect(drawn(recentRows([A, B], opening("a", "not-opened"), 3))).toEqual([
      "(gone)",
      "Beta",
    ]);
  });

  it("tells an entry from a Single, and from another collection's entry", () => {
    const single: OpenedRecent = {
      target: { targetType: "single", targetSlug: "posts" },
      outcome: { title: "Posts page" },
    };
    expect(drawn(recentRows([A], single, 3))).toEqual(["Posts page", "Alpha"]);
    const other: OpenedRecent = {
      target: { targetType: "entry", targetSlug: "pages", entryId: "a" },
      outcome: undefined,
    };
    expect(drawn(recentRows([A], other, 3))).toEqual(["(opening)", "Alpha"]);
  });
});

describe("the document an address opens", () => {
  it.each([
    [
      "/admin/collections/posts/e1",
      { targetType: "entry", targetSlug: "posts", entryId: "e1" },
    ],
    ["/admin/singles/home", { targetType: "single", targetSlug: "home" }],
    // None of these is a document open in its editor.
    ["/admin/collections/posts", null],
    ["/admin/collections/posts/create", null],
    ["/admin/collections/posts/api", null],
    ["/admin/collections/posts/e1/versions", null],
    ["/admin/singles/home/api", null],
    ["/admin/singles/home/versions", null],
    ["/admin/media", null],
  ])("reads %s", (path, target) => {
    expect(targetOnRoute(resolveRoute(path, ""))).toEqual(target);
  });

  it("reads a document's own view as the document", () => {
    expect(
      targetOnRoute({
        pattern: "/admin/collections/[slug]/[id]/[view]",
        params: { slug: "pages", id: "p1", view: "build" },
      })
    ).toEqual({ targetType: "entry", targetSlug: "pages", entryId: "p1" });
  });

  it("reads nothing before the first route is known", () => {
    expect(targetOnRoute(null)).toBeNull();
  });
});
