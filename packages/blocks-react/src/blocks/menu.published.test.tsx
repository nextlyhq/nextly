/**
 * A Menu on a published page, through the real routes: the pages route,
 * which finds an entry's address by its slug, and the content route, which
 * asks the site's address store. Only the Direct API (and the store) below
 * them are faked, from rows in memory.
 *
 * What is asserted is what a visitor is served and what it cost: a picked
 * page's title is read as the visitor reads the page (published only, its
 * collection's read access applied), from the field the collection names
 * its entries with, and a whole menu's entries are read in one batch per
 * collection, so twelve links cost what one does.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { createElement, type ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The real public reader, told the fake hides no field (no Nextly services
// are registered in this process to read a schema from), and no field
// shapes, which a menu reads none of.
vi.mock("nextly/runtime", async importOriginal => {
  const actual = await importOriginal<typeof import("nextly/runtime")>();
  return {
    ...actual,
    createPublicReader: (
      ...[source, binding]: Parameters<typeof actual.createPublicReader>
    ) =>
      actual.createPublicReader(source, {
        ...binding,
        declarations: { hiddenFields: () => [] },
      }),
    bindingFieldShapes: async () => undefined,
    readPublicSiteSettings: async () => {
      throw new Error("no site settings");
    },
  };
});

import { throughBoundary } from "../__tests__/through-boundary";
import {
  createPublicBlocksPage,
  createPublicContentPage,
  type ContentAddressHolder,
} from "../next";
import type { PageRendererProps } from "../page-renderer";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from ".";
import { menu } from "./menu";

const blocks = createBlockResolver([...coreBlocks, menu]);

type Row = Record<string, unknown>;

/** Whether a stored row matches a Direct API `where`, as the database would. */
function matches(row: Row, where: unknown): boolean {
  if (where === undefined || where === null) return true;
  return Object.entries(where as Row).every(([key, condition]) => {
    if (key === "and") {
      return (condition as unknown[]).every(inner => matches(row, inner));
    }
    if (key === "or") {
      return (condition as unknown[]).some(inner => matches(row, inner));
    }
    const value = String(row[key]);
    return Object.entries(condition as Row).every(([op, operand]) => {
      switch (op) {
        case "equals":
          return value === String(operand);
        case "in":
          return (operand as unknown[]).map(String).includes(value);
        case "less_than":
          return value < String(operand);
        default:
          throw new Error(`The fake has no operator "${op}".`);
      }
    });
  });
}

/** Whether a Direct API read is the public reader's: a visitor's read. */
function isVisitorRead(args: Row): boolean {
  return args.status === "published" && args.overrideAccess === false;
}

/**
 * A Direct API over `stored`, judging each read as the database and the
 * access rules would: a draft is read only by a read that asks for every
 * status, and a members-only row only by a trusted read. Each collection's
 * definition names its entries by `titles`, as `admin.useAsTitle` does.
 */
function instance(
  stored: Record<string, Row[]>,
  titles: Record<string, string> = {}
) {
  const find = vi.fn(async (args: Row) => {
    const all = (stored[String(args.collection)] ?? []).filter(
      row =>
        matches(row, args.where) &&
        (args.status !== "published" || row.draft !== true) &&
        (args.overrideAccess === true || row.membersOnly !== true)
    );
    const limit = typeof args.limit === "number" ? args.limit : all.length;
    return { items: all.slice(0, limit), meta: { total: all.length } };
  });
  const getCollection = vi.fn(async (slug: string) => {
    const rows = stored[slug] ?? [];
    return {
      slug,
      admin: titles[slug] === undefined ? {} : { useAsTitle: titles[slug] },
      fields: [...new Set(rows.flatMap(row => Object.keys(row)))].map(
        name => ({ name })
      ),
    };
  });
  return {
    find,
    findByID: vi.fn(async () => null),
    findSingle: vi.fn(async () => null),
    publicSiteSettings: vi.fn(async () => ({ siteName: "Site" })),
    media: { findByID: vi.fn(async () => null) },
    collections: { getCollection },
  };
}

type Instance = ReturnType<typeof instance>;

function menuOf(links: readonly Row[]): BlockDocument {
  return JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        { id: "menu", type: "core/menu", version: 1, props: { links } },
      ],
    })
  ) as BlockDocument;
}

const pick = (collection: string, id: string) => ({
  id: `${collection}-${id}`,
  entryCollection: collection,
  entryId: id,
});

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

/** The site the pages route serves, with `document` on its `/journal` page. */
function site(document: BlockDocument, extraPages: Row[] = []) {
  return {
    pages: [
      { id: "p1", slug: "journal", title: "Journal", content: document },
      { id: "p2", slug: "about", title: "About us" },
      { id: "p3", slug: "secret", title: "Secret plans", draft: true },
      { id: "p4", slug: "members", title: "Members area", membersOnly: true },
      ...extraPages,
    ],
    posts: [
      { id: "s1", slug: "hello", title: "Not this one", headline: "Hello" },
    ],
  };
}

/** `/journal` through the public pages route, and the reads it made. */
async function served(
  nextly: Instance
): Promise<{ html: string; reads: Row[] }> {
  const page = createPublicBlocksPage({
    blocks,
    collections: ["pages", "posts"],
    field: "content",
    nextly: nextly as never,
  });
  const element = await throughBoundary<PageRendererProps>(
    page.ContentPage({ params: { slug: ["journal"] } })
  );
  const before = nextly.find.mock.calls.length;
  const html = await renderToHtml(createElement(PageRenderer, element.props));
  return {
    html,
    reads: nextly.find.mock.calls.slice(before).map(([args]) => args),
  };
}

/** The links a page's menu draws, as `[words, address]`. */
function linksIn(html: string): [string, string][] {
  return [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(
    ([, href, words]) => [words ?? "", href ?? ""]
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a Menu on the pages route", () => {
  it("names a picked page by its title, and follows a rename and a new address", async () => {
    const stored = site(menuOf([pick("pages", "p2")]));
    const nextly = instance(stored);
    expect(linksIn((await served(nextly)).html)).toEqual([
      ["About us", "/about"],
    ]);
    stored.pages[1] = { ...stored.pages[1]!, title: "Who we are" };
    expect(linksIn((await served(nextly)).html)).toEqual([
      ["Who we are", "/about"],
    ]);
    stored.pages[1] = { ...stored.pages[1]!, slug: "company" };
    expect(linksIn((await served(nextly)).html)).toEqual([
      ["Who we are", "/company"],
    ]);
  });

  it("draws no link, and no title, for a draft page or one the visitor may not read", async () => {
    const nextly = instance(
      site(
        menuOf([
          pick("pages", "p2"),
          pick("pages", "p3"),
          pick("pages", "p4"),
          // Named by the author, so only the visitor's read can leave it out:
          // the route's own address read is a trusted one, and finds it.
          { ...pick("pages", "p4"), id: "named", label: "Members" },
        ])
      )
    );
    const { html } = await served(nextly);
    expect(linksIn(html)).toEqual([["About us", "/about"]]);
    expect(html).not.toContain("Secret plans");
    expect(html).not.toContain("Members area");
    expect(html).not.toContain("/secret");
    expect(html).not.toContain("/members");
  });

  it("reads the titles as a visitor, never with access overridden", async () => {
    const nextly = instance(site(menuOf([pick("pages", "p2")])));
    const { reads } = await served(nextly);
    const titled = reads.filter(args =>
      JSON.stringify(args.where ?? {}).includes('"id":{"in"')
    );
    // One visitor's batch for the titles, beside the route's own batch for
    // the addresses, which is never mistaken for it.
    expect(titled.filter(isVisitorRead)).toHaveLength(1);
    expect(titled.filter(args => !isVisitorRead(args))).toHaveLength(1);
  });

  it("names an entry by the field its collection names entries with, not a field called title", async () => {
    const nextly = instance(site(menuOf([pick("posts", "s1")])), {
      posts: "headline",
    });
    expect(linksIn((await served(nextly)).html)).toEqual([["Hello", "/hello"]]);
  });

  it("falls back to the conventional title field where the collection names none", async () => {
    const nextly = instance(site(menuOf([pick("posts", "s1")])));
    expect(linksIn((await served(nextly)).html)).toEqual([
      ["Not this one", "/hello"],
    ]);
  });

  it("costs one batch of reads per collection: twelve links read what one does", async () => {
    const many = Array.from({ length: 12 }, (_, at) => ({
      id: `p${String(at + 10)}`,
      slug: `page-${String(at + 10)}`,
      title: `Page ${String(at + 10)}`,
    }));
    const one = await served(
      instance(site(menuOf([pick("pages", "p10")]), many))
    );
    const twelve = await served(
      instance(
        site(
          menuOf(many.map(row => pick("pages", String(row.id)))),
          many
        )
      )
    );
    expect(linksIn(one.html)).toHaveLength(1);
    expect(linksIn(twelve.html)).toHaveLength(12);
    expect(twelve.reads).toHaveLength(one.reads.length);
    // Each a read of the batch: the visitor's, then the route's own row
    // read and its two ownership checks, none of them one per link.
    const pagesReads = twelve.reads.filter(args => args.collection === "pages");
    expect(pagesReads).toHaveLength(4);
  });
});

/** An address store over `held`, recording each address asked for. */
function contentRoute(
  nextly: Instance,
  held: Record<string, string>
): {
  route: ReturnType<typeof createPublicContentPage>;
  asked: string[];
} {
  const asked: string[] = [];
  const holders: Record<string, ContentAddressHolder> = {
    "/journal": { collection: "pages", id: "p1", kind: "address" },
  };
  const route = createPublicContentPage({
    pages: {
      collections: ["pages"],
      field: "content",
      blocks,
      nextly: nextly as never,
    },
    resolveAddress: async (_locale, path) => holders[path] ?? null,
    entryPath: async (collection, id) => {
      asked.push(`${collection}:${id}`);
      return held[`${collection}:${id}`] ?? null;
    },
    templates: { collection: "templates", read: async () => null },
  });
  return { route, asked };
}

describe("a Menu on the content route", () => {
  it("draws a picked page at the address the store holds, named by its title", async () => {
    const nextly = instance(
      site(menuOf([pick("pages", "p2"), pick("posts", "s1")])),
      { posts: "headline" }
    );
    const { route } = contentRoute(nextly, {
      "pages:p1": "/journal",
      "pages:p2": "/about-us",
      "posts:s1": "/blog/hello",
    });
    const element = await throughBoundary<PageRendererProps>(
      route.ContentPage({ params: { slug: ["journal"] } })
    );
    const html = await renderToHtml(createElement(PageRenderer, element.props));
    expect(linksIn(html)).toEqual([
      ["About us", "/about-us"],
      ["Hello", "/blog/hello"],
    ]);
  });

  it("gives a draft or withheld entry neither an address nor a title, and never asks the store for it", async () => {
    const nextly = instance(site(menuOf([])));
    const { route, asked } = contentRoute(nextly, {
      "pages:p2": "/about",
      "pages:p3": "/secret",
      "pages:p4": "/members",
    });
    const element = await throughBoundary<PageRendererProps>(
      route.ContentPage({ params: { slug: ["journal"] } })
    );
    const links = await element.props.context?.resolveEntryLinks?.([
      { collection: "pages", id: "p2" },
      { collection: "pages", id: "p3" },
      { collection: "pages", id: "p4" },
    ]);
    expect(links).toEqual([{ path: "/about", title: "About us" }, null, null]);
    expect(asked).not.toContain("pages:p3");
    expect(asked).not.toContain("pages:p4");
  });

  it("reads a twelve-link menu's entries in one visitor read, then asks the store for each address", async () => {
    const many = Array.from({ length: 12 }, (_, at) => ({
      id: `p${String(at + 10)}`,
      slug: `page-${String(at + 10)}`,
      title: `Page ${String(at + 10)}`,
    }));
    const nextly = instance(site(menuOf([]), many));
    const { route, asked } = contentRoute(
      nextly,
      Object.fromEntries(
        many.map(row => [`pages:${String(row.id)}`, `/${String(row.slug)}`])
      )
    );
    const element = await throughBoundary<PageRendererProps>(
      route.ContentPage({ params: { slug: ["journal"] } })
    );
    const before = nextly.find.mock.calls.length;
    const report = element.props.context?.queries?.report?.();
    const usedBefore = report?.used ?? 0;
    const links = await element.props.context?.resolveEntryLinks?.(
      many.map(row => ({ collection: "pages", id: String(row.id) }))
    );
    expect(links?.map(link => link?.title)).toEqual(
      many.map(row => row.title)
    );
    const reads = nextly.find.mock.calls.slice(before).map(([args]) => args);
    expect(reads).toHaveLength(1);
    expect(isVisitorRead(reads[0]!)).toBe(true);
    // One read claimed from the page's allowance for the whole batch.
    expect((element.props.context?.queries?.report?.()?.used ?? 0) - usedBefore)
      .toBe(1);
    expect(asked).toEqual(
      expect.arrayContaining(many.map(row => `pages:${String(row.id)}`))
    );
  });
});
