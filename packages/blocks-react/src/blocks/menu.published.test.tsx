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
import { createPublicReader, type requireNextly } from "nextly/runtime";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The real public reader, told the fake hides no field (no Nextly services
// are registered in this process to read a schema from), and no field
// shapes, which a menu reads none of.
// Each cached read answered from a store kept by its key, while a test
// turns it on, as Next's cache answers a read it already holds.
const cache = vi.hoisted(() => ({
  kept: null as Map<string, Promise<unknown>> | null,
}));
vi.mock("nextly/runtime", async importOriginal => {
  const actual = await importOriginal<typeof import("nextly/runtime")>();
  return {
    ...actual,
    cachedFind: (
      read: () => Promise<unknown>,
      options: Parameters<typeof actual.cachedFind>[1]
    ) => {
      if (cache.kept === null) return actual.cachedFind(read, options);
      const key = JSON.stringify(options.keyParts);
      const held = cache.kept.get(key) ?? read();
      cache.kept.set(key, held);
      return held;
    },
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

// `next/link` marks the links it draws, so a page can be read for which
// moved softly. Only a route given `links: "soft"` draws any.
vi.mock("next/link", () => ({
  default: ({
    prefetch: _prefetch,
    children,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("a", { ...rest, "data-next-link": "" }, children),
}));

import { throughBoundary } from "../__tests__/through-boundary";
import {
  createDefaultDataProvider,
  createStandaloneContext,
  type BlocksFieldShapes,
  type PageReadReport,
} from "../context";
import {
  createPublicBlocksPage,
  createPublicContentPage,
  type ContentAddressHolder,
} from "../next";
import { countPageReads } from "../page-read-count";
import type { PageRendererProps } from "../page-renderer";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from ".";
import { menu } from "./menu";

const blocks = createBlockResolver([...coreBlocks, menu]);

type Row = Record<string, unknown>;

/** The Direct API instance the routes read through. */
type DirectApi = ReturnType<typeof requireNextly>;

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
  titles: Record<string, string> = {},
  /** Fields each collection keeps from visitors. */
  hidden: Record<string, readonly string[]> = {},
  /**
   * The id each row is returned with, as an `afterRead` hook may rewrite
   * it; matched on the stored id, as the database matches.
   */
  shownId: (id: unknown) => unknown = id => id
) {
  const find = vi.fn(async (args: Row) => {
    const all = (stored[String(args.collection)] ?? []).filter(
      row =>
        matches(row, args.where) &&
        (args.status !== "published" || row.draft !== true) &&
        (args.overrideAccess === true || row.membersOnly !== true)
    );
    const limit = typeof args.limit === "number" ? args.limit : all.length;
    // Only the fields selected, as the Direct API answers; selecting a
    // field the collection keeps from visitors is refused outright.
    const select = args.select as Record<string, boolean> | undefined;
    if (
      select !== undefined &&
      args.overrideAccess === false &&
      (hidden[String(args.collection)] ?? []).some(name => select[name])
    ) {
      throw new Error("forbidden field");
    }
    const items = all
      .slice(0, limit)
      .map(row =>
        select === undefined
          ? row
          : Object.fromEntries(
              Object.entries(row).filter(([key]) => select[key] === true)
            )
      )
      .map(row => ({ ...row, id: shownId(row.id) }));
    return { items, meta: { total: all.length } };
  });
  // The Direct API's own read of a definition, by its name and argument,
  // answering in its envelope with the record's `admin` and `fields`.
  const getCollection = vi.fn(
    async ({
      collectionName,
    }: Parameters<DirectApi["collectionsHandler"]["getCollection"]>[0]) => {
      const rows = stored[collectionName] ?? [];
      return {
        success: true,
        data: {
          slug: collectionName,
          admin:
            titles[collectionName] === undefined
              ? {}
              : { useAsTitle: titles[collectionName] },
          fields: [...new Set(rows.flatMap(row => Object.keys(row)))].map(
            name => ({ name })
          ),
        },
      };
    }
  );
  return {
    find,
    findByID: vi.fn(async () => null),
    findSingle: vi.fn(async () => null),
    publicSiteSettings: vi.fn(async () => ({ siteName: "Site" })),
    media: { findByID: vi.fn(async () => null) },
    collectionsHandler: { getCollection },
  };
}

type Instance = ReturnType<typeof instance>;

function menuOf(links: readonly Row[]): BlockDocument {
  return JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [{ id: "menu", type: "core/menu", version: 1, props: { links } }],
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
): Promise<{ html: string; reads: Row[]; claimed: number }> {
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
  const usedBefore = element.props.context?.queries?.report?.()?.used ?? 0;
  const html = await renderToHtml(createElement(PageRenderer, element.props));
  return {
    html,
    reads: nextly.find.mock.calls.slice(before).map(([args]) => args),
    claimed:
      (element.props.context?.queries?.report?.()?.used ?? 0) - usedBefore,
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
  cache.kept = null;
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

  it("names a picked page by its title where its collection's reads return rewritten ids, by the id it asked", async () => {
    // A hook that rewrites every returned id: a batch's rows cannot be
    // matched to the ids asked, so each is read on its own.
    const nextly = instance(
      site(menuOf([pick("pages", "p2"), pick("pages", "p3")])),
      {},
      {},
      id => `public-${String(id)}`
    );
    expect(linksIn((await served(nextly)).html)).toEqual([
      ["About us", "/about"],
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

  it("reads only each entry's id and title field, never its content", async () => {
    const nextly = instance(site(menuOf([pick("pages", "p2")])));
    const { reads } = await served(nextly);
    const visitorBatch = reads.find(
      args =>
        isVisitorRead(args) &&
        JSON.stringify(args.where ?? {}).includes('"id":{"in"')
    );
    expect(visitorBatch?.select).toEqual({ id: true, title: true });
  });

  it("draws a link untitled, by its own label, where its title field is kept from visitors", async () => {
    const nextly = instance(
      site(
        menuOf([
          { ...pick("posts", "s1"), id: "named", label: "Our post" },
          pick("posts", "s1"),
        ])
      ),
      { posts: "headline" },
      { posts: ["headline"] }
    );
    // The named link draws; the unnamed one has no title to show.
    expect(linksIn((await served(nextly)).html)).toEqual([
      ["Our post", "/hello"],
    ]);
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
        site(menuOf(many.map(row => pick("pages", String(row.id)))), many)
      )
    );
    expect(linksIn(one.html)).toHaveLength(1);
    expect(linksIn(twelve.html)).toHaveLength(12);
    expect(twelve.reads).toHaveLength(one.reads.length);
    // Each a read of the batch: the visitor's, then the route's own row
    // read and its two ownership checks, none of them one per link.
    const pagesReads = twelve.reads.filter(args => args.collection === "pages");
    expect(pagesReads).toHaveLength(4);
    // Every read made is one claimed: nothing the allowance does not see.
    expect(twelve.claimed).toBe(twelve.reads.length);
    expect(twelve.claimed).toBe(one.claimed);
  });
});

/**
 * The public content route over an address store holding `held`, which
 * records each read made of it: one entry's (`entryPath`) or a batch's
 * (`entryPaths`).
 */
function contentRoute(
  nextly: Instance,
  held: Record<string, string>,
  options: ContentRouteOptions = {}
): {
  route: ReturnType<typeof createPublicContentPage>;
  storeReads: string[][];
} {
  const storeReads: string[][] = [];
  const holders: Record<string, ContentAddressHolder> = {
    "/journal": { collection: "pages", id: "p1", kind: "address" },
  };
  const entryPath: EntryPath = async (collection, id) => {
    storeReads.push([`${collection}:${id}`]);
    return held[`${collection}:${id}`] ?? null;
  };
  const entryPaths = async (collection: string, ids: readonly string[]) => {
    storeReads.push(ids.map(id => `${collection}:${id}`));
    return new Map(
      ids.map(id => [id, held[`${collection}:${id}`] ?? null] as const)
    );
  };
  // The store's pair, as `pageBuilderContent()` gives it: the batch names
  // the `entryPath` it answers as.
  const content = {
    resolveAddress: async (_locale: string | undefined, path: string) =>
      holders[path] ?? null,
    entryPath,
    ...(options.batched === false
      ? {}
      : {
          entryPaths:
            options.paired === true
              ? Object.assign(entryPaths, { batchOf: entryPath })
              : entryPaths,
        }),
    templates: { collection: "templates", read: async () => null },
  };
  const route = createPublicContentPage({
    ...content,
    // A site's own resolver over the store's, spread in as a site does.
    ...(options.ownEntryPath === undefined
      ? {}
      : { entryPath: options.ownEntryPath(entryPath) }),
    pages: {
      collections: ["pages"],
      field: "content",
      blocks,
      nextly: nextly as never,
      ...(options.maxQueries === undefined
        ? {}
        : { maxQueries: options.maxQueries }),
      ...(options.links === undefined ? {} : { links: options.links }),
    },
  });
  return { route, storeReads };
}

/** Where one entry is served, as a content route's `entryPath` answers. */
type EntryPath = (
  collection: string,
  id: string,
  locale?: string
) => Promise<string | null>;

/** How {@link contentRoute}'s store is given to the route. */
interface ContentRouteOptions {
  readonly maxQueries?: number;
  /** False for a store with no batch, which answers each link on its own. */
  readonly batched?: boolean;
  /** Whether the batch names the store's `entryPath` as the one it batches. */
  readonly paired?: boolean;
  /** The site's own `entryPath`, made over the store's. */
  readonly ownEntryPath?: (store: EntryPath) => EntryPath;
  /** The route's `links` option, as a new site's route sets it. */
  readonly links?: "soft";
}

/** Twelve more pages, each held at its own address. */
const TWELVE = Array.from({ length: 12 }, (_, at) => ({
  id: `p${String(at + 10)}`,
  slug: `page-${String(at + 10)}`,
  title: `Page ${String(at + 10)}`,
}));
const TWELVE_HELD = Object.fromEntries(
  TWELVE.map(row => [`pages:${String(row.id)}`, `/${String(row.slug)}`])
);

/**
 * `/journal` on the content route, drawn with `document`: its links, every
 * read below the route the menu made (the Direct API's and the store's),
 * and the reads the page claimed from its allowance for them.
 */
async function servedByContent(
  document: BlockDocument,
  options: { readonly cached?: boolean; readonly paired?: boolean } = {}
): Promise<{
  html: string;
  reads: number;
  claimed: number;
  store: string[][];
}> {
  const nextly = instance(site(document, TWELVE));
  const { route, storeReads } = contentRoute(
    nextly,
    { "pages:p1": "/journal", "pages:p2": "/about-us", ...TWELVE_HELD },
    { paired: options.paired === true }
  );
  if (options.cached === true) cache.kept = new Map();
  const draw = async () => {
    const element = await throughBoundary<PageRendererProps>(
      route.ContentPage({ params: { slug: ["journal"] } })
    );
    const findsBefore = nextly.find.mock.calls.length;
    const storeBefore = storeReads.length;
    const usedBefore = element.props.context?.queries?.report?.()?.used ?? 0;
    const html = await renderToHtml(createElement(PageRenderer, element.props));
    return {
      html,
      reads:
        nextly.find.mock.calls.length -
        findsBefore +
        (storeReads.length - storeBefore),
      claimed:
        (element.props.context?.queries?.report?.()?.used ?? 0) - usedBefore,
      store: storeReads.slice(storeBefore),
    };
  };
  if (options.cached === true) await draw();
  return await draw();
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
    const { route, storeReads } = contentRoute(nextly, {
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
    expect(storeReads.flat()).not.toContain("pages:p3");
    expect(storeReads.flat()).not.toContain("pages:p4");
  });

  it.each([
    ["a site's own batch", false],
    ["the store's batch, named as its entryPath's", true],
  ])(
    "costs what one link does for twelve, through %s: one visitor read and one read of the store, each claimed",
    async (_batch, paired) => {
      const one = await servedByContent(menuOf([pick("pages", "p10")]), {
        paired,
      });
      const twelve = await servedByContent(
        menuOf(TWELVE.map(row => pick("pages", String(row.id)))),
        { paired }
      );
      expect(linksIn(one.html)).toHaveLength(1);
      expect(linksIn(twelve.html).map(([words]) => words)).toEqual(
        TWELVE.map(row => row.title)
      );
      // The page's own address joins the batch, so it is asked once too.
      expect(twelve.store).toHaveLength(1);
      expect([...(twelve.store[0] ?? [])].sort()).toEqual(
        ["pages:p1", ...TWELVE.map(row => `pages:${String(row.id)}`)].sort()
      );
      expect(twelve.reads).toBe(one.reads);
      expect(twelve.claimed).toBe(one.claimed);
      // Every read made is one claimed: nothing the allowance does not see.
      expect(twelve.reads).toBe(twelve.claimed);
      expect(twelve.reads).toBe(2);
    }
  );

  it("sends a menu's links where a site's own entryPath does, over the store's batch it was spread with", async () => {
    // As the playground's blog fixture does: the page builder's content
    // spread in, and only `entryPath` replaced, by one that answers authors
    // with the site's hand-written route and asks the store for the rest.
    const document = menuOf([pick("pages", "p2"), pick("authors", "a1")]);
    const nextly = instance({
      ...site(document),
      authors: [{ id: "a1", slug: "ada", title: "Ada" }],
    });
    const { route, storeReads } = contentRoute(
      nextly,
      { "pages:p1": "/journal", "pages:p2": "/about-us" },
      {
        paired: true,
        ownEntryPath: store => async (collection, id, locale) =>
          collection === "authors"
            ? `/authors/${id === "a1" ? "ada" : id}`
            : await store(collection, id, locale),
      }
    );
    const element = await throughBoundary<PageRendererProps>(
      route.ContentPage({ params: { slug: ["journal"] } })
    );
    const html = await renderToHtml(createElement(PageRenderer, element.props));
    expect(linksIn(html)).toEqual([
      ["About us", "/about-us"],
      ["Ada", "/authors/ada"],
    ]);
    // Each link asked the site's own resolver, which asked the store for
    // the page links one by one (the menu's page among them), never its
    // batch.
    expect([...storeReads].sort()).toEqual([["pages:p1"], ["pages:p2"]]);
  });

  it("makes no read of the store for a batch the cache already holds", async () => {
    const drawn = await servedByContent(
      menuOf(TWELVE.map(row => pick("pages", String(row.id)))),
      { cached: true }
    );
    expect(linksIn(drawn.html)).toHaveLength(12);
    expect(drawn.store).toEqual([]);
  });
});

/** The two ways a page links to entries: a menu's batch, a list's links. */
type LinkingPart = "menu" | "list" | "hidden";

/**
 * A page holding `parts`: a Menu of three picked pages; a list of three
 * posts each drawing a button that links to its post; and a Menu whose
 * every link a visitor cannot follow (a draft page, a members-only page, a
 * deleted page, a draft post), which draws nothing.
 */
function linkingPage(parts: readonly LinkingPart[]): {
  document: BlockDocument;
  stored: Record<string, Row[]>;
  hrefs: string[];
} {
  const three = TWELVE.slice(0, 3);
  const nodes = {
    menu: {
      id: "menu",
      type: "core/menu",
      version: 1,
      props: { links: three.map(row => pick("pages", String(row.id))) },
    },
    hidden: {
      id: "hidden-menu",
      type: "core/menu",
      version: 1,
      props: {
        links: [
          pick("pages", "p3"),
          pick("pages", "p4"),
          pick("pages", "p99"),
          pick("posts", "s9"),
        ],
      },
    },
    list: {
      id: "posts",
      type: "core/collection-loop",
      version: 1,
      props: { collection: "posts", limit: 3 },
      slots: {
        children: [
          {
            id: "more",
            type: "core/button",
            version: 1,
            props: { label: "Read", entryCollection: "posts" },
            bindings: { entryId: { $bind: "id", source: "item" } },
          },
        ],
      },
    },
  };
  const document = JSON.parse(
    JSON.stringify({
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: parts.map(part => nodes[part]),
    })
  ) as BlockDocument;
  const posts = ["s1", "s2", "s3"].map(id => ({
    id,
    slug: `post-${id}`,
    title: `Post ${id}`,
  }));
  const hrefs = parts.flatMap(part => {
    if (part === "menu") return three.map(row => `/${String(row.slug)}`);
    return part === "list" ? posts.map(row => `/post-${row.id}`) : [];
  });
  const unfinished = { id: "s9", slug: "post-s9", title: "Soon", draft: true };
  return {
    document,
    stored: { ...site(document, three), posts: [...posts, unfinished] },
    hrefs,
  };
}

/** Where the content route's store holds each page and post. */
const STORE_HELD: Record<string, string> = {
  "pages:p1": "/journal",
  ...TWELVE_HELD,
  "posts:s1": "/post-s1",
  "posts:s2": "/post-s2",
  "posts:s3": "/post-s3",
};

/**
 * `/journal` drawn through `route` under `cap` reads: the page's links, and
 * the report of what the page claimed.
 */
async function drawnUnder(
  route: "pages" | "store, many at once" | "store, one at a time",
  nextly: Instance,
  cap: number
): Promise<{ hrefs: string[]; report: PageReadReport | undefined }> {
  const page =
    route === "pages"
      ? createPublicBlocksPage({
          blocks,
          collections: ["pages", "posts"],
          field: "content",
          maxQueries: cap,
          nextly: nextly as never,
        })
      : contentRoute(nextly, STORE_HELD, {
          maxQueries: cap,
          batched: route === "store, many at once",
        }).route;
  const element = await throughBoundary<PageRendererProps>(
    page.ContentPage({ params: { slug: ["journal"] } })
  );
  const html = await renderToHtml(createElement(PageRenderer, element.props));
  return {
    hrefs: linksIn(html).map(([, href]) => href),
    report: element.props.context?.queries?.report?.(),
  };
}

/** How the page builder's meter is told each route finds its links. */
const ROUTE_LINKS = {
  pages: { collections: ["pages", "posts"] },
  "store, many at once": { ownResolver: true, resolvesMany: true },
  "store, one at a time": { ownResolver: true, resolvesMany: false },
} as const;

/** The posts' field shapes, the only collection a list here reads. */
const POST_SHAPES: BlocksFieldShapes = {
  fieldsOf: ref =>
    "collection" in ref && ref.collection === "posts"
      ? [
          { name: "title", type: "text" },
          { name: "slug", type: "text" },
        ]
      : undefined,
};

/** What a count reports, as the route's and the editor's are compared. */
function comparable(report: PageReadReport | undefined) {
  return {
    used: report?.used,
    // Whether any read was refused, not how many: the route asks a refused
    // link's reads again where the count stops at the first refused, so the
    // number refused is a lower bound on what the page needs.
    refused: (report?.refused ?? 0) > 0,
    byKind: report?.byKind,
    unread: [...new Set(report?.unread.map(block => block.nodeId))].sort(),
  };
}

/**
 * The editor's count of `document`, made as the page builder's meter makes
 * it: the page drawn at `/journal`, lists read through the public reader.
 */
async function editorCount(
  nextly: Instance,
  document: BlockDocument,
  cap: number,
  links?: Parameters<typeof countPageReads>[0]["links"],
  /** The id the editor holds the page by, as its reads return it. */
  entryId = "p1"
): Promise<PageReadReport> {
  const reader = createPublicReader({ find: nextly.find as never }, {});
  return await countPageReads({
    drawnWith: {
      blocks,
      definitions: new Map(),
      context: createStandaloneContext({
        entry: { id: entryId },
        entryCollection: "pages",
        data: createDefaultDataProvider(reader as never),
      }),
    },
    document,
    regions: [],
    entrySource: "collection",
    where: {
      collection: "pages",
      slug: "journal",
      page: 1,
      listPagePath: at => `/journal/page/${String(at)}`,
    },
    // The posts' fields, which a list item's binding is checked against,
    // as the canvas bindings route answers them.
    readBindings: async () => ({ bindings: { fieldShapes: POST_SHAPES } }),
    draw: async element => {
      await renderToHtml(element);
    },
    cap,
    ...(links === undefined ? {} : { links }),
  });
}

/**
 * The route's report and the editor's at each allowance from none to well
 * past the page's need, compared whole, so every allowance that differs
 * shows: under a tight allowance a batch is declined and its links read
 * one by one, which asks more than the page reads with room to spare.
 */
async function atEveryAllowance(
  published: (cap: number) => Promise<PageReadReport | undefined>,
  counted: (cap: number) => Promise<PageReadReport>
): Promise<{ route: unknown[]; editor: unknown[] }> {
  const route: unknown[] = [];
  const editor: unknown[] = [];
  for (let cap = 0; cap <= 30; cap += 1) {
    route.push({ cap, ...comparable(await published(cap)) });
    editor.push({ cap, ...comparable(await counted(cap)) });
  }
  // The last allowance covers every read the page asks, on both sides.
  expect(route.at(-1)).toMatchObject({ refused: false });
  return { route, editor };
}

describe("the editor's count of a page's links to entries", () => {
  const routes = Object.keys(ROUTE_LINKS) as (keyof typeof ROUTE_LINKS)[];
  const pages: [string, LinkingPart[]][] = [
    ["a menu's batch", ["menu"]],
    ["a list's links", ["list"]],
    ["a menu whose every link a visitor cannot follow", ["hidden"]],
  ];

  it.each(
    routes.flatMap(route =>
      pages.map(([name, parts]) => [route, name, parts] as const)
    )
  )(
    "claims what the %s route claims at every allowance, for %s",
    async (route, _name, parts) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { document, stored, hrefs } = linkingPage(parts);
      // Every link drawn, so every step of its resolution is counted.
      expect((await drawnUnder(route, instance(stored), 500)).hrefs).toEqual(
        hrefs
      );
      const { route: routeReports, editor } = await atEveryAllowance(
        async cap => (await drawnUnder(route, instance(stored), cap)).report,
        cap => editorCount(instance(stored), document, cap, ROUTE_LINKS[route])
      );
      expect(editor).toEqual(routeReports);
    }
  );

  // The pages route reads a list's link batch by its rows too, so ids a hook
  // rewrites reach its slug lookups as well; the content route asks the
  // store, so only the menu's visitor read meets them.
  it.each(["store, many at once", "store, one at a time"] as const)(
    "claims what the %s route claims at every allowance, for a menu over a collection whose reads return rewritten ids",
    async route => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { document, stored, hrefs } = linkingPage(["menu"]);
      const rewritten = () =>
        instance(stored, {}, {}, id => `public-${String(id)}`);
      expect((await drawnUnder(route, rewritten(), 500)).hrefs).toEqual(hrefs);
      const { route: routeReports, editor } = await atEveryAllowance(
        async cap => (await drawnUnder(route, rewritten(), cap)).report,
        // The page itself is held by the id its read returns, here as there.
        cap =>
          editorCount(
            rewritten(),
            document,
            cap,
            ROUTE_LINKS[route],
            "public-p1"
          )
      );
      expect(editor).toEqual(routeReports);
    }
  );

  // Both on one page: which block's read is claimed first is the renderer's
  // scheduling, not a cost, so the whole page's reads are compared where
  // nothing is refused.
  it.each(routes)(
    "claims what the %s route claims for a page with both, read whole",
    async route => {
      const { document, stored, hrefs } = linkingPage(["menu", "list"]);
      const drawn = await drawnUnder(route, instance(stored), 500);
      expect(drawn.hrefs).toEqual(hrefs);
      expect(
        comparable(
          await editorCount(instance(stored), document, 500, ROUTE_LINKS[route])
        )
      ).toEqual(comparable(drawn.report));
    }
  );
});

// The route a new site's scaffolded file makes: `createPublicContentPage`
// with `links: "soft"` on its pages.
describe("a published menu on the content route a new site gets", () => {
  it("moves to the site's own pages without a reload, the current one still marked", async () => {
    const nextly = instance(
      site(menuOf([pick("pages", "p1"), pick("pages", "p2")]))
    );
    const { route } = contentRoute(
      nextly,
      { "pages:p1": "/journal", "pages:p2": "/about-us" },
      { links: "soft" }
    );
    const element = await throughBoundary<PageRendererProps>(
      route.ContentPage({ params: { slug: ["journal"] } })
    );
    const html = await renderToHtml(createElement(PageRenderer, element.props));
    const anchors = html.match(/<a [^>]*>/g) ?? [];
    const journal = anchors.find(tag => tag.includes('href="/journal"')) ?? "";
    const about = anchors.find(tag => tag.includes('href="/about-us"')) ?? "";
    expect(journal).toContain("data-next-link");
    expect(journal).toContain('aria-current="page"');
    expect(about).toContain("data-next-link");
    expect(about).not.toContain("aria-current");
  });
});
