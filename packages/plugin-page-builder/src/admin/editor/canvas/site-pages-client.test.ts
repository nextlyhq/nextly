// @vitest-environment jsdom
/**
 * What a Menu's panel gets back from `findSitePages`, and what it asked: one
 * pages search per call, in the Pages panel's order, by reference where
 * asked, each page with whether visitors can read it; and the facts Page
 * checks reads of a page's menus, from one read for the page.
 *
 * @module admin/editor/canvas/site-pages-client.test
 */
import {
  COMPONENT_INSTANCE_TYPE,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const readPluginRoute = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({ readPluginRoute }));

import { SITE_PAGES_MAX } from "@nextlyhq/builder/shell";

import { PAGES_SEARCH_LIMIT_MAX } from "../../../pages-search-contract";
import { menuPicksOf, useLinkedPages } from "../page-checks/page-check-facts";
import { findSitePages, findSitePagesIn } from "./site-pages-client";

beforeEach(() => {
  readPluginRoute.mockReset();
});

/** The path's query, as a record. */
function queryOf(path: string): Record<string, string> {
  return Object.fromEntries(new URL(path, "http://admin.test").searchParams);
}

describe("findSitePages", () => {
  it("answers as many pages as the builder reads by reference in one ask", () => {
    // A read by reference names up to SITE_PAGES_MAX pages; a search that
    // took fewer would refuse every read of a large menu's pages.
    expect(PAGES_SEARCH_LIMIT_MAX).toBe(SITE_PAGES_MAX);
  });

  it("asks one answer of the pages search, in collection order, at its most", async () => {
    readPluginRoute.mockResolvedValue({ items: [], meta: {} });
    await findSitePagesIn("fr")({ search: " serv ", after: "cursor" });
    expect(readPluginRoute).toHaveBeenCalledTimes(1);
    const { path } = readPluginRoute.mock.calls[0]?.[0] as { path: string };
    expect(queryOf(path)).toEqual({
      q: "serv",
      limit: String(PAGES_SEARCH_LIMIT_MAX),
      order: "collection",
      before: "cursor",
      locale: "fr",
    });
  });

  it("asks the picked pages by reference, in one read", async () => {
    readPluginRoute.mockResolvedValue({ items: [], meta: {} });
    await findSitePages({
      refs: [
        { collection: "pages", id: "a" },
        { collection: "landing", id: "b" },
      ],
    });
    const { path } = readPluginRoute.mock.calls[0]?.[0] as { path: string };
    expect(queryOf(path).refs).toBe("pages:a,landing:b");
  });

  it("says whether visitors can read each page, and where the next answer starts", async () => {
    readPluginRoute.mockResolvedValue({
      items: [
        {
          id: "a",
          collection: "pages",
          title: "About",
          path: "/about",
          status: "published",
        },
        {
          id: "d",
          collection: "pages",
          title: "Soon",
          path: "/soon",
          status: "draft",
        },
        { id: "l", collection: "landing", title: "Offer" },
        // A page with no title of its own, which the list labels for people.
        { id: "u", collection: "pages", title: "Untitled", untitled: true },
      ],
      meta: { nextBefore: "next-cursor" },
    });
    expect(await findSitePages({})).toEqual({
      pages: [
        {
          id: "a",
          collection: "pages",
          title: "About",
          path: "/about",
          published: true,
        },
        {
          id: "d",
          collection: "pages",
          title: "Soon",
          path: "/soon",
          published: false,
        },
        // No lifecycle, so always live.
        { id: "l", collection: "landing", title: "Offer", published: true },
        // Read as having no title, as the published menu reads it.
        { id: "u", collection: "pages", title: "", published: true },
      ],
      next: "next-cursor",
    });
  });

  it("rejects an answer that is not a list, rather than reading every page as gone", async () => {
    readPluginRoute.mockResolvedValue({ nope: true });
    await expect(findSitePages({})).rejects.toThrow();
  });
});

describe("the pages a page's menus pick", () => {
  const menuDoc = (links: unknown[]): BlockDocument => ({
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "m", type: "core/menu", version: 1, props: { links } }],
  });

  it("are every picked page, sub-links too, each once, across the page and its header", () => {
    expect(
      menuPicksOf([
        {
          document: menuDoc([
            {
              id: "1",
              entryCollection: "pages",
              entryId: "a",
              children: [{ id: "2", entryCollection: "pages", entryId: "b" }],
            },
            { id: "3", href: "/typed" },
          ]),
        },
        {
          document: menuDoc([
            { id: "4", entryCollection: "pages", entryId: "a" },
          ]),
        },
      ])
    ).toEqual([
      { collection: "pages", id: "a" },
      { collection: "pages", id: "b" },
    ]);
  });
  it("reads a Menu inside a component the page places, through its definition", () => {
    const placed: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "c",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "nav" },
        },
      ],
    };
    const definitions = new Map([
      [
        "nav",
        {
          ...menuDoc([
            { id: "1", entryCollection: "pages", entryId: "inside" },
          ]),
          kind: "component",
        } as BlockDocument,
      ],
    ]);
    expect(menuPicksOf([{ document: placed, definitions }])).toEqual([
      { collection: "pages", id: "inside" },
    ]);
  });
});

describe("where the picked pages stand, as Page checks reads it", () => {
  it("is one read for every menu on the page, kept while the picks are the same", async () => {
    readPluginRoute.mockResolvedValue({
      items: [{ id: "a", collection: "pages", title: "A", status: "draft" }],
      meta: {},
    });
    const picks = [
      { collection: "pages", id: "a" },
      { collection: "pages", id: "gone" },
    ];
    const { result, rerender } = renderHook(
      ({ asked }) => useLinkedPages(asked, undefined),
      { initialProps: { asked: picks } }
    );
    await waitFor(() => expect(result.current).toBeDefined());
    expect(result.current?.get("pages\u0000a")).toMatchObject({
      published: false,
    });
    expect(result.current?.get("pages\u0000gone")).toBeNull();
    // Drawn again with the same pages (a new list, an edit elsewhere): no
    // second read, and the same answer for every check run.
    const first = result.current;
    rerender({ asked: [...picks] });
    expect(result.current).toBe(first);
    expect(readPluginRoute).toHaveBeenCalledTimes(1);
  });

  it("answers nothing for another language until that language's read lands, never the last language's", async () => {
    readPluginRoute.mockResolvedValueOnce({
      items: [
        { id: "a", collection: "pages", title: "About", status: "published" },
      ],
      meta: {},
    });
    const picks = [{ collection: "pages", id: "a" }];
    const { result, rerender } = renderHook(
      ({ locale }) => useLinkedPages(picks, locale),
      { initialProps: { locale: "en" as string | undefined } }
    );
    await waitFor(() => expect(result.current).toBeDefined());
    // French fails to read: English's answer must not stand in for it.
    readPluginRoute.mockRejectedValueOnce(new Error("down"));
    rerender({ locale: "fr" });
    await waitFor(() => expect(readPluginRoute).toHaveBeenCalledTimes(2));
    expect(result.current).toBeUndefined();
  });

  it("reads a page's picks over one answer's worth in chunks of it", async () => {
    readPluginRoute.mockResolvedValue({ items: [], meta: {} });
    const picks = Array.from({ length: 25 }, (_, at) => ({
      collection: "pages",
      id: `p${String(at)}`,
    }));
    renderHook(() => useLinkedPages(picks, undefined));
    await waitFor(() => expect(readPluginRoute).toHaveBeenCalledTimes(2));
  });
});
