/**
 * Which rows Recent draws while a document is being opened: one for it from
 * the first draw, its title once its own read answers, and an empty place,
 * never a title, where it did not open. The number of rows is the same
 * through all of it, so the menu below stays where it is.
 */
import { describe, expect, it } from "vitest";

import type { RecentItem } from "@admin/hooks/queries/useRecentItems";
import {
  rememberLayout,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";
import { resolveRoute } from "@admin/lib/routing";

import {
  type OpenedRecent,
  type RecentRow,
  recentRoom,
  recentRows,
  targetOnRoute,
  waitingRows,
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
    expect(drawn(recentRows([A, B, C, item("d")], null))).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    expect(recentRows([], null)).toEqual([]);
  });

  it.each([
    ["none", [], []],
    ["one", [A], ["Alpha"]],
    // Full: the oldest gives up its row in the same draw.
    ["three", [A, B, C], ["Alpha", "Beta"]],
  ])(
    "gives the document being opened its row at once, over %s",
    (_, items, others) => {
      expect(drawn(recentRows(items, opening("new")))).toEqual([
        "(opening)",
        ...others,
      ]);
      expect(
        drawn(recentRows(items, opening("new", { title: "New" })))
      ).toEqual(["New", ...others]);
      expect(drawn(recentRows(items, opening("new", "not-opened")))).toEqual([
        "(gone)",
        ...others,
      ]);
    }
  );

  it("leads with a listed document as it opens, once and by its title", () => {
    expect(drawn(recentRows([A, B, C], opening("c")))).toEqual([
      "Gamma",
      "Alpha",
      "Beta",
    ]);
  });

  it("drops a listed document's title once it does not open", () => {
    expect(drawn(recentRows([A, B], opening("a", "not-opened")))).toEqual([
      "(gone)",
      "Beta",
    ]);
  });

  it("tells an entry from a Single, and from another collection's entry", () => {
    const single: OpenedRecent = {
      target: { targetType: "single", targetSlug: "posts" },
      outcome: { title: "Posts page" },
    };
    expect(drawn(recentRows([A], single))).toEqual(["Posts page", "Alpha"]);
    const other: OpenedRecent = {
      target: { targetType: "entry", targetSlug: "pages", entryId: "a" },
      outcome: undefined,
    };
    expect(drawn(recentRows([A], other))).toEqual(["(opening)", "Alpha"]);
  });
});

describe("the room Recent held while it waited", () => {
  it("is filled by as many rows, never more", () => {
    expect(drawn(waitingRows(2))).toEqual(["(opening)", "(opening)"]);
    // One more than there was room for: the oldest waits for the next page.
    expect(drawn(recentRows([A, B], opening("new"), 2))).toEqual([
      "(opening)",
      "Alpha",
    ]);
    expect(drawn(recentRows([A, B, C], null, 2))).toEqual(["Alpha", "Beta"]);
  });

  it("keeps an empty place for a row that didn't come", () => {
    const rows = recentRows([A], null, 3);
    expect(drawn(rows)).toEqual(["Alpha", "(gone)", "(gone)"]);
    expect(new Set(rows.map(row => row.key)).size).toBe(3);
  });

  it("is what this device last drew, and at least the document being opened", () => {
    resetDeviceMemoryForTests();
    expect(recentRoom(false)).toBe(0);
    expect(recentRoom(true)).toBe(1);
    rememberLayout("recent-rows", 2);
    expect(recentRoom(false)).toBe(2);
    expect(recentRoom(true)).toBe(2);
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
