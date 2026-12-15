/**
 * The entry designs read with its reads injected: the caller's rights asked
 * before anything is read, own designs kept only where the caller may read
 * their entries, one entry's own design answered by its key rather than
 * from the capped list, the own designs of a list's rows answered by their
 * keys in one read, what the caller is offered, what a template's screens
 * ask about, and the query the route accepts.
 *
 * Against a real instance, access included, is the integration suite's.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  ENTRY_DESIGNS_ENTRIES_MAX,
  ENTRY_DESIGNS_MAX,
  entryDesignsForEntriesPath,
} from "./entry-designs-contract";
import {
  askOfTemplate,
  ENTRY_DESIGNS_SCAN_PAGES,
  parseEntryDesignsQuery,
  readEntryDesigns,
  type EntryDesignsAsk,
  type EntryDesignsReads,
} from "./entry-designs-route";
import type { TemplateGuardSetup } from "./template-guard";
import { noPickServices } from "../__tests__/template-pick-services";

/** A collection record with an address field, so it may have a template. */
const POSTS = {
  slug: "posts",
  // One of the site's own types, defined in code.
  source: "code",
  labels: { singular: "Post", plural: "Posts" },
  fields: [{ name: "slug", type: "text" }],
};

/** A published post, as its reader reads it. */
const LIVE_ENTRY = { id: "p1", slug: "hello", status: "published" };

/** Posts' template, published, so its entries are drawn. */
const PUBLISHED_TEMPLATE = [{ id: 5, title: "Blog post", status: "published" }];

const ALL_RIGHTS = {
  "read-posts": true,
  "read-templates": true,
  "create-templates": true,
};

function guard(
  record: Record<string, unknown> | null = POSTS,
  /** The template addresses the site's code declares, by collection. */
  declaredAddresses: ReadonlyMap<string, string> = new Map()
) {
  const readCollection = vi.fn(() => Promise.resolve(record));
  const setup: TemplateGuardSetup = {
    templatesCollection: "templates",
    ownCollections: () => new Set(["templates", "pages"]),
    readCollection,
    holderOf: () => Promise.resolve(null),
    templatesOf: async () => [],
    workingDraftTitleOf: async () => null,
    picks: noPickServices(),
    entryExists: () => Promise.resolve(true),
    holdEntry: () => Promise.resolve(true),
    declaredAddresses,
    addressHolderOf: () => Promise.resolve(null),
  };
  return { setup, readCollection };
}

/**
 * Whether a templates read is the one for the collection's default and its
 * alternates together, rather than for own designs.
 */
function readsCollectionTemplates(
  args: Parameters<EntryDesignsReads["templates"]>[0]
): boolean {
  return "or" in args.where;
}

/** The read of the collection's default and alternates, as the route sends it. */
const COLLECTION_TEMPLATES_WHERE = {
  or: [
    { collection: { equals: "posts" } },
    { alternateOf: { equals: "posts" } },
  ],
};

/** The default's rows and the alternates', each naming the collection as stored. */
function collectionTemplateRows(
  base: readonly Record<string, unknown>[] = [],
  alternates: readonly Record<string, unknown>[] = []
): Record<string, unknown>[] {
  return [
    ...base.map(row => ({ collection: "posts", ...row })),
    ...alternates.map(row => ({ alternateOf: "posts", ...row })),
  ];
}

function design(id: string, entryId: string): Record<string, unknown> {
  return { id, title: `Design of ${entryId}`, status: "draft", entryId };
}

function reads(
  rights: Record<string, boolean>,
  rows: {
    base?: Record<string, unknown>[];
    designs?: Record<string, unknown>[];
    alternates?: Record<string, unknown>[];
    /** Which alternate each entry picked, by entry id, as stored. */
    picks?: Record<string, string>;
    /** The entries the caller may update; every one when absent. */
    writable?: readonly string[];
  } = {},
  /** The entries the caller may read; every one when absent. */
  readable?: readonly string[],
  /** Where the site declares the entries are shown; nowhere when absent. */
  site: { readonly address: string | null } | null = null,
  /** The asked entry as the caller reads it; null where they may not. */
  entry: Record<string, unknown> | null = LIVE_ENTRY,
  /** Who holds a page's address in the store; the asked post by default. */
  holder: { collection: string; id: string } | null = {
    collection: "posts",
    id: "p1",
  }
) {
  const templates = vi.fn<EntryDesignsReads["templates"]>(args =>
    Promise.resolve({
      rows: readsCollectionTemplates(args)
        ? collectionTemplateRows(rows.base, rows.alternates)
        : (rows.designs ?? []),
      hasNext: false,
    })
  );
  const picks = vi.fn<EntryDesignsReads["picks"]>((_collection, ids) =>
    Promise.resolve(
      new Map(
        Object.entries(rows.picks ?? {}).filter(([entry]) =>
          ids.includes(entry)
        )
      )
    )
  );
  const mayPick = vi.fn<EntryDesignsReads["mayPick"]>((_collection, entry) =>
    Promise.resolve(
      entry === undefined
        ? rights["update-posts"] === true
        : rows.writable === undefined || rows.writable.includes(entry)
    )
  );
  const readableEntries = vi.fn<EntryDesignsReads["readableEntries"]>(
    (_collection, ids) =>
      Promise.resolve(
        new Set(
          ids.filter(id => readable === undefined || readable.includes(id))
        )
      )
  );
  // Core lists Posts among the types with no address unless the site
  // declares one.
  const typesWithoutAddress = vi.fn<EntryDesignsReads["typesWithoutAddress"]>(
    () =>
      Promise.resolve(
        site === null ? [{ kind: "collection", slug: "posts" }] : []
      )
  );
  const entryAddress = vi.fn<EntryDesignsReads["entryAddress"]>(() =>
    Promise.resolve(site?.address ?? null)
  );
  const entryRow = vi.fn<EntryDesignsReads["entryRow"]>(() =>
    Promise.resolve(entry)
  );
  const addressHolder = vi.fn<EntryDesignsReads["addressHolder"]>(() =>
    Promise.resolve(holder)
  );
  const injected: EntryDesignsReads = {
    can: (action, slug) =>
      Promise.resolve(rights[`${action}-${slug}`] === true),
    template: id =>
      Promise.resolve(
        id === "d1"
          ? { id, collection: null, entryCollection: "posts", entryId: "p1" }
          : id === "t1"
            ? { id, collection: "posts" }
            : null
      ),
    templates,
    readableEntries,
    typesWithoutAddress,
    entryAddress,
    entryRow,
    addressHolder,
    picks,
    mayPick,
  };
  return {
    injected,
    picks,
    mayPick,
    templates,
    readableEntries,
    typesWithoutAddress,
    entryAddress,
    entryRow,
    addressHolder,
  };
}

const POSTS_ASK: EntryDesignsAsk = { collection: "posts" };

/**
 * `count` own designs, newest first, served a page at a time as core's find
 * serves them, with the entries the caller may read chosen by `readable`.
 */
function pagedReads(count: number, readable: (index: number) => boolean) {
  const rows = Array.from({ length: count }, (_, index) =>
    design(`d${String(index)}`, `p${String(index)}`)
  );
  const injected = reads(ALL_RIGHTS).injected;
  const templates = vi.fn<EntryDesignsReads["templates"]>(args => {
    if (readsCollectionTemplates(args)) {
      return Promise.resolve({ rows: [], hasNext: false });
    }
    const start = ((args.page ?? 1) - 1) * args.limit;
    return Promise.resolve({
      rows: rows.slice(start, start + args.limit),
      hasNext: start + args.limit < rows.length,
    });
  });
  const readableEntries = vi.fn<EntryDesignsReads["readableEntries"]>(
    (_collection, ids) =>
      Promise.resolve(new Set(ids.filter(id => readable(Number(id.slice(1))))))
  );
  return {
    injected: { ...injected, templates, readableEntries },
    designPages: () =>
      templates.mock.calls
        .map(([args]) => args)
        .filter(args => !readsCollectionTemplates(args))
        .map(args => args.page),
  };
}

describe("readEntryDesigns", () => {
  it("reads nothing of a collection the caller may not read", async () => {
    const { setup, readCollection } = guard();
    const { injected, templates } = reads({ "read-templates": true });
    const answer = await readEntryDesigns(POSTS_ASK, setup, injected);

    expect(answer.items).toEqual([]);
    expect(answer.meta.template).toBeNull();
    expect(answer.meta.templateReadable).toBe(false);
    expect(readCollection).not.toHaveBeenCalled();
    expect(templates).not.toHaveBeenCalled();
  });

  it("says the template was withheld from a caller who may not read templates", async () => {
    const { setup } = guard();
    const { injected, templates } = reads({
      "read-posts": true,
      "create-templates": true,
    });
    const answer = await readEntryDesigns(POSTS_ASK, setup, injected);

    expect(templates).not.toHaveBeenCalled();
    // Withheld, not absent: a surface must not read this as "no template".
    expect(answer.meta).toMatchObject({
      template: null,
      templateReadable: false,
      mayCreateTemplate: false,
      alternates: [],
      picks: {},
      mayPick: false,
      mayMakeTemplate: false,
    });
  });

  it("keeps only the own designs of entries the caller may read, in one read", async () => {
    const { setup } = guard();
    const { injected, readableEntries } = reads(
      ALL_RIGHTS,
      { designs: [design("d1", "p1"), design("d2", "p2")] },
      ["p2"]
    );
    const answer = await readEntryDesigns(POSTS_ASK, setup, injected);

    // A read that trusted the collection-level right would list both.
    expect(answer.items.map(item => item.entryId)).toEqual(["p2"]);
    expect(answer.meta.total).toBe(1);
    expect(readableEntries).toHaveBeenCalledTimes(1);
    expect(readableEntries).toHaveBeenCalledWith("posts", ["p1", "p2"]);
  });

  it("reads past a first page that holds none the caller may read", async () => {
    // The newest page is all entries the caller may not read; the next holds
    // readable ones. A read that filtered one capped page would answer an
    // empty list, which the template's screens would say as "none".
    const { setup } = guard();
    const paged = pagedReads(
      ENTRY_DESIGNS_MAX + 100,
      index => index >= ENTRY_DESIGNS_MAX
    );
    const answer = await readEntryDesigns(POSTS_ASK, setup, paged.injected);

    expect(answer.items).toHaveLength(100);
    expect(answer.items[0]?.entryId).toBe(`p${String(ENTRY_DESIGNS_MAX)}`);
    expect(answer.meta.hasNext).toBe(false);
    expect(paged.designPages()).toEqual([1, 2]);
  });

  it("fills the bound across pages, and says more may exist while rows remain", async () => {
    // Every other entry is readable, so the bound fills on the second page
    // with a third still unread.
    const { setup } = guard();
    const paged = pagedReads(ENTRY_DESIGNS_MAX * 3, index => index % 2 === 0);
    const answer = await readEntryDesigns(POSTS_ASK, setup, paged.injected);

    expect(answer.items).toHaveLength(ENTRY_DESIGNS_MAX);
    expect(answer.meta.hasNext).toBe(true);
    expect(paged.designPages()).toEqual([1, 2]);
  });

  it("answers the whole list as whole once the rows run out", async () => {
    const { setup } = guard();
    const paged = pagedReads(ENTRY_DESIGNS_MAX, () => true);
    const answer = await readEntryDesigns(POSTS_ASK, setup, paged.injected);

    expect(answer.items).toHaveLength(ENTRY_DESIGNS_MAX);
    expect(answer.meta.hasNext).toBe(false);
    expect(paged.designPages()).toEqual([1]);
  });

  it("stops at the page ceiling and says more may exist, never that there are none", async () => {
    const { setup } = guard();
    const paged = pagedReads(
      ENTRY_DESIGNS_MAX * (ENTRY_DESIGNS_SCAN_PAGES + 1),
      () => false
    );
    const answer = await readEntryDesigns(POSTS_ASK, setup, paged.injected);

    expect(answer.items).toEqual([]);
    // Not definitive: the surfaces read this as "more may exist".
    expect(answer.meta.hasNext).toBe(true);
    expect(paged.designPages()).toHaveLength(ENTRY_DESIGNS_SCAN_PAGES);
  });

  it("answers one entry's own design by its key, not from the capped list", async () => {
    const { setup } = guard();
    const { injected, templates } = reads(ALL_RIGHTS, {
      designs: [design("d1", "p1")],
    });
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      setup,
      injected
    );

    expect(answer.meta.entry).toBe("p1");
    expect(answer.items.map(item => item.id)).toEqual(["d1"]);
    expect(templates).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { entry: { equals: "posts/p1" } },
        limit: 1,
      })
    );
  });

  it("answers the default template, and offers a first one only while there is none", async () => {
    const { setup } = guard();
    const published = reads(ALL_RIGHTS, {
      base: [{ id: 5, title: "Blog post", status: "published" }],
    });
    const live = await readEntryDesigns(POSTS_ASK, setup, published.injected);
    expect(live.meta).toMatchObject({
      template: { id: "5", title: "Blog post", status: "published" },
      templateReadable: true,
      // There is one already, so another first one is not offered.
      mayCreateTemplate: false,
    });

    const none = reads(ALL_RIGHTS);
    const empty = await readEntryDesigns(POSTS_ASK, setup, none.injected);
    expect(empty.meta.mayCreateTemplate).toBe(true);
  });

  it("lists the alternates by name, whatever order they are read in", async () => {
    const { setup } = guard();
    const { injected, templates } = reads(ALL_RIGHTS, {
      base: [{ id: 5, title: "Jobs", status: "published" }],
      alternates: [
        { id: "a2", title: "Jobs · Internship", status: "draft" },
        { id: "a1", title: "jobs · Featured", status: "published" },
      ],
    });
    const answer = await readEntryDesigns(POSTS_ASK, setup, injected);

    expect(answer.meta.template?.id).toBe("5");
    expect(answer.meta.alternates).toEqual([
      { id: "a1", title: "jobs · Featured", status: "published" },
      { id: "a2", title: "Jobs · Internship", status: "draft" },
    ]);
    // The default and the alternates in one read: each read is a page and
    // its count, and the entry's Design section asks this on every load.
    expect(
      templates.mock.calls.filter(([args]) => readsCollectionTemplates(args))
    ).toEqual([
      [expect.objectContaining({ where: COLLECTION_TEMPLATES_WHERE, page: 1 })],
    ]);
  });

  it("reads every alternate a page at a time, so a pick of one past the first page is still answered", async () => {
    const { setup } = guard();
    const alternates = Array.from({ length: 600 }, (_, at) => ({
      id: `a${String(at).padStart(3, "0")}`,
      title: `Jobs ${String(at).padStart(3, "0")}`,
      status: "published",
    }));
    const { injected } = reads(ALL_RIGHTS, {
      base: [{ id: 5, title: "Jobs", status: "published" }],
      picks: { p1: "a550" },
    });
    // A read is clamped to 500 rows, as core's find clamps it.
    const stored = collectionTemplateRows(
      [{ id: 5, title: "Jobs", status: "published" }],
      alternates
    );
    const templates = vi.fn<EntryDesignsReads["templates"]>(args => {
      if (!readsCollectionTemplates(args)) {
        return injected.templates(args);
      }
      const size = Math.min(args.limit, 500);
      const start = ((args.page ?? 1) - 1) * size;
      return Promise.resolve({
        rows: stored.slice(start, start + size),
        hasNext: start + size < stored.length,
      });
    });
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      setup,
      { ...injected, templates }
    );
    expect(answer.meta.alternates).toHaveLength(600);
    expect(answer.meta.picks).toEqual({ p1: "a550" });
  });

  it("answers the asked entry's pick, only of an alternate listed, and none for the collection's list", async () => {
    const { setup } = guard();
    const rows = {
      base: [{ id: 5, title: "Jobs", status: "published" }],
      alternates: [{ id: "a1", title: "Jobs · Featured", status: "published" }],
      picks: { p1: "a1", p2: "gone" },
    };
    const one = reads(ALL_RIGHTS, rows);
    const entry = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      setup,
      one.injected
    );
    expect(entry.meta.picks).toEqual({ p1: "a1" });
    expect(one.picks).toHaveBeenCalledWith("posts", ["p1"]);

    // A pick naming an alternate deleted since is no pick: the default draws.
    const gone = reads(ALL_RIGHTS, rows);
    const second = await readEntryDesigns(
      { collection: "posts", entry: "p2" },
      setup,
      gone.injected
    );
    expect(second.meta.picks).toEqual({});

    const list = reads(ALL_RIGHTS, rows);
    const listed = await readEntryDesigns(POSTS_ASK, setup, list.injected);
    expect(listed.meta.picks).toEqual({});
    expect(list.picks).not.toHaveBeenCalled();
  });

  it("answers the picks of the entries asked about that the caller may read", async () => {
    const { setup } = guard();
    const { injected } = reads(
      ALL_RIGHTS,
      {
        base: [{ id: 5, title: "Jobs", status: "published" }],
        alternates: [
          { id: "a1", title: "Jobs · Featured", status: "published" },
        ],
        picks: { p1: "a1", p2: "a1" },
      },
      ["p2"]
    );
    const answer = await readEntryDesigns(
      { collection: "posts", entries: ["p1", "p2"] },
      setup,
      injected
    );
    expect(answer.meta.picks).toEqual({ p2: "a1" });
  });

  it("lets pick the entry's template only a caller who may update it, and only once there is a default", async () => {
    const { setup } = guard();
    const base = [{ id: 5, title: "Jobs", status: "published" }];
    const writable = reads(ALL_RIGHTS, { base, writable: ["p1"] });
    const mine = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      setup,
      writable.injected
    );
    expect(mine.meta.mayPick).toBe(true);
    expect(writable.mayPick).toHaveBeenCalledWith("posts", "p1");

    const theirs = await readEntryDesigns(
      { collection: "posts", entry: "p2" },
      setup,
      reads(ALL_RIGHTS, { base, writable: ["p1"] }).injected
    );
    expect(theirs.meta.mayPick).toBe(false);

    // Without a default nobody picks, so the entry is not asked about:
    // asking reads it.
    const without = reads(ALL_RIGHTS, { writable: ["p1"] });
    const noDefault = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      setup,
      without.injected
    );
    expect(noDefault.meta.mayPick).toBe(false);
    expect(without.mayPick).not.toHaveBeenCalled();
  });

  it("offers to make an own design a template only to a caller who may create and update templates", async () => {
    const { setup } = guard();
    const base = [{ id: 5, title: "Jobs", status: "published" }];
    const both = await readEntryDesigns(
      POSTS_ASK,
      setup,
      reads({ ...ALL_RIGHTS, "update-templates": true }, { base }).injected
    );
    expect(both.meta.mayMakeTemplate).toBe(true);
    const createOnly = await readEntryDesigns(
      POSTS_ASK,
      setup,
      reads(ALL_RIGHTS, { base }).injected
    );
    expect(createOnly.meta.mayMakeTemplate).toBe(false);
  });

  it("says the site's own route shows a collection the page builder has no address for", async () => {
    const { setup } = guard();
    const { injected, entryAddress } = reads(ALL_RIGHTS, {}, undefined, {
      address: "/blog/hello",
    });
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      setup,
      injected
    );

    expect(answer.meta.servedBySite).toEqual({ address: "/blog/hello" });
    expect(entryAddress).toHaveBeenCalledWith("posts", "p1");
    // A template is still offered: one with an address would draw them.
    expect(answer.meta.mayCreateTemplate).toBe(true);
  });

  it("says nothing of the site's route where a template address serves the entries", async () => {
    const site = { address: "/blog/hello" };
    const declared = reads(ALL_RIGHTS, {}, undefined, site);
    const inCode = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      declared.injected
    );
    expect(inCode.meta.servedBySite).toBeNull();
    expect(declared.typesWithoutAddress).not.toHaveBeenCalled();

    const stored = reads(
      ALL_RIGHTS,
      {
        base: [
          { id: 5, title: "Blog post", status: "draft", address: "/blog" },
        ],
      },
      undefined,
      site
    );
    const onTemplate = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard().setup,
      stored.injected
    );
    expect(onTemplate.meta.servedBySite).toBeNull();
    expect(stored.typesWithoutAddress).not.toHaveBeenCalled();
  });

  it("says nothing of the site's route where the site declares no address", async () => {
    const { injected } = reads(ALL_RIGHTS);
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard().setup,
      injected
    );
    expect(answer.meta.servedBySite).toBeNull();
  });

  it("answers where the page builder serves the entries: code first, then the template's own address", async () => {
    const base = [
      { id: 5, title: "Blog post", status: "published", address: "/stories" },
    ];
    const inCode = await readEntryDesigns(
      POSTS_ASK,
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      reads(ALL_RIGHTS, { base }).injected
    );
    expect(inCode.meta.address).toBe("/blog");

    const stored = await readEntryDesigns(
      POSTS_ASK,
      guard().setup,
      reads(ALL_RIGHTS, { base }).injected
    );
    expect(stored.meta.address).toBe("/stories");

    const none = await readEntryDesigns(
      POSTS_ASK,
      guard().setup,
      reads(ALL_RIGHTS, {
        base: [{ id: 5, title: "Blog post", status: "published" }],
      }).injected
    );
    expect(none.meta.address).toBeNull();
  });

  it("names the entry's own page by the page builder's address and its slug, reading only those fields, once, as the caller", async () => {
    // Core's own address for the collection says elsewhere: the page
    // builder's address is the one its pages are served at.
    const { injected, entryRow, entryAddress, readableEntries } = reads(
      ALL_RIGHTS,
      { base: PUBLISHED_TEMPLATE },
      undefined,
      { address: "/elsewhere/hello" }
    );
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      injected
    );
    expect(answer.meta.entryPage).toBe("/blog/hello");
    // Only the slug: Posts has no Draft/Published lifecycle.
    expect(entryRow).toHaveBeenCalledTimes(1);
    expect(entryRow).toHaveBeenCalledWith("posts", "p1", ["slug"]);
    expect(entryAddress).not.toHaveBeenCalled();
    expect(readableEntries).not.toHaveBeenCalledWith("posts", ["p1"]);
  });

  it("names no page for an entry the caller may not read", async () => {
    const { injected } = reads(
      ALL_RIGHTS,
      { base: PUBLISHED_TEMPLATE },
      undefined,
      null,
      null
    );
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      injected
    );
    expect(answer.meta.entryPage).toBeNull();
  });

  it("names no page for a draft in a collection with drafts, so it never links to a page the site does not serve", async () => {
    const draft = { id: "p1", slug: "hello", status: "draft" };
    const drafts = reads(
      ALL_RIGHTS,
      { base: PUBLISHED_TEMPLATE },
      undefined,
      null,
      draft
    );
    const withDrafts = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard({ ...POSTS, status: true }, new Map([["posts", "/blog"]])).setup,
      drafts.injected
    );
    expect(withDrafts.meta.entryPage).toBeNull();
    // With drafts, its status is read beside its slug.
    expect(drafts.entryRow).toHaveBeenCalledWith("posts", "p1", [
      "slug",
      "status",
    ]);
    // The control: the same entry published is served there.
    const published = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard({ ...POSTS, status: true }, new Map([["posts", "/blog"]])).setup,
      reads(
        ALL_RIGHTS,
        { base: PUBLISHED_TEMPLATE },
        undefined,
        null,
        LIVE_ENTRY
      ).injected
    );
    expect(published.meta.entryPage).toBe("/blog/hello");
    // Without drafts every entry is live, whatever a field named status holds.
    const noDrafts = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      reads(ALL_RIGHTS, { base: PUBLISHED_TEMPLATE }, undefined, null, draft)
        .injected
    );
    expect(noDrafts.meta.entryPage).toBe("/blog/hello");
  });

  it("names no page while nothing draws the entry: its template a draft and no own design published", async () => {
    const draftTemplate = [{ id: 5, title: "Blog post", status: "draft" }];
    const unserved = reads(ALL_RIGHTS, { base: draftTemplate });
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      unserved.injected
    );
    expect(answer.meta.entryPage).toBeNull();
    expect(unserved.entryRow).not.toHaveBeenCalled();
    // The entry's own design, published, draws it there.
    const own = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      reads(ALL_RIGHTS, {
        base: draftTemplate,
        designs: [{ ...design("d1", "p1"), status: "published" }],
      }).injected
    );
    expect(own.meta.entryPage).toBe("/blog/hello");
  });

  it("names no page while another document still holds the address, and the page once the entry holds it", async () => {
    // A published page at /blog/hello keeps it while this post waits.
    const held = reads(
      ALL_RIGHTS,
      { base: PUBLISHED_TEMPLATE },
      undefined,
      null,
      LIVE_ENTRY,
      { collection: "pages", id: "page-9" }
    );
    const waiting = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      held.injected
    );
    expect(waiting.meta.entryPage).toBeNull();
    expect(held.addressHolder).toHaveBeenCalledWith("/blog/hello");
    // Nobody holds it yet: still no page to send anyone to.
    const unheld = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      reads(
        ALL_RIGHTS,
        { base: PUBLISHED_TEMPLATE },
        undefined,
        null,
        LIVE_ENTRY,
        null
      ).injected
    );
    expect(unheld.meta.entryPage).toBeNull();
  });

  it("names no page for an entry with no slug to be served at", async () => {
    const answer = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      reads(ALL_RIGHTS, { base: PUBLISHED_TEMPLATE }, undefined, null, {
        id: "p1",
        slug: "",
      }).injected
    );
    expect(answer.meta.entryPage).toBeNull();
  });

  it("names no page without an address, or without one entry asked about", async () => {
    const site = { address: "/blog/hello" };
    const noAddress = reads(ALL_RIGHTS, {}, undefined, site);
    expect(
      (
        await readEntryDesigns(
          { collection: "posts", entry: "p1" },
          guard().setup,
          noAddress.injected
        )
      ).meta.entryPage
    ).toBeNull();
    const list = reads(ALL_RIGHTS, {}, undefined, site);
    expect(
      (
        await readEntryDesigns(
          POSTS_ASK,
          guard(POSTS, new Map([["posts", "/blog"]])).setup,
          list.injected
        )
      ).meta.entryPage
    ).toBeNull();
    expect(list.entryRow).not.toHaveBeenCalled();
  });

  it("gives no address to a caller who may not read templates", async () => {
    const answer = await readEntryDesigns(
      POSTS_ASK,
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      reads({ "read-posts": true }).injected
    );
    expect(answer.meta.templateReadable).toBe(false);
    expect(answer.meta.address).toBeNull();
    expect(answer.meta.entryPage).toBeNull();
    expect(answer.meta.hasPages).toBe(false);
  });

  it("says the collection has pages with an address in code, a template, or the site's own route, and not otherwise", async () => {
    const declared = await readEntryDesigns(
      POSTS_ASK,
      guard(POSTS, new Map([["posts", "/blog"]])).setup,
      reads(ALL_RIGHTS).injected
    );
    expect(declared.meta.hasPages).toBe(true);

    // A draft template with no address still makes the collection one with
    // pages: it is what its entries will be drawn with.
    const templated = await readEntryDesigns(
      POSTS_ASK,
      guard().setup,
      reads(ALL_RIGHTS, {
        base: [{ id: 5, title: "Blog post", status: "draft" }],
      }).injected
    );
    expect(templated.meta.hasPages).toBe(true);

    const siteServed = await readEntryDesigns(
      { collection: "posts", entry: "p1" },
      guard().setup,
      reads(ALL_RIGHTS, {}, undefined, { address: "/stories/a" }).injected
    );
    expect(siteServed.meta.hasPages).toBe(true);

    const neither = await readEntryDesigns(
      POSTS_ASK,
      guard().setup,
      reads(ALL_RIGHTS).injected
    );
    expect(neither.meta.hasPages).toBe(false);
    // Still a collection a template could draw, made on purpose from the
    // Collection templates list; nothing suggests it one.
    expect(neither.meta.templateAllowed).toBe(true);
  });

  it("offers no template on a collection that cannot have one", async () => {
    const { setup } = guard({ slug: "tags", fields: [] });
    const { injected } = reads({
      "read-tags": true,
      "read-templates": true,
      "create-templates": true,
    });
    const answer = await readEntryDesigns(
      { collection: "tags" },
      setup,
      injected
    );
    expect(answer.meta.templateAllowed).toBe(false);
    expect(answer.meta.mayCreateTemplate).toBe(false);
  });
});

describe("the own designs of some entries", () => {
  it("answers the entries asked about by their keys, in one read", async () => {
    const { setup } = guard();
    const { injected, templates } = reads(ALL_RIGHTS, {
      designs: [design("d7", "p7"), design("d9", "p9")],
    });
    const answer = await readEntryDesigns(
      { collection: "posts", entries: ["p7", "p8", "p9"] },
      setup,
      injected
    );

    expect(answer.items.map(item => item.entryId)).toEqual(["p7", "p9"]);
    // Answered for these entries in full: nothing past them is implied.
    expect(answer.meta.hasNext).toBe(false);
    const designReads = templates.mock.calls
      .map(([args]) => args)
      .filter(args => !readsCollectionTemplates(args));
    expect(designReads).toEqual([
      expect.objectContaining({
        where: { entry: { in: ["posts/p7", "posts/p8", "posts/p9"] } },
        limit: 3,
      }),
    ]);
  });

  it("keeps only the own designs of entries the caller may read", async () => {
    const { setup } = guard();
    const { injected, readableEntries } = reads(
      ALL_RIGHTS,
      { designs: [design("d7", "p7"), design("d9", "p9")] },
      ["p9"]
    );
    const answer = await readEntryDesigns(
      { collection: "posts", entries: ["p7", "p9"] },
      setup,
      injected
    );

    // A lookup that trusted the ids it was given would list both.
    expect(answer.items.map(item => item.entryId)).toEqual(["p9"]);
    expect(readableEntries).toHaveBeenCalledTimes(1);
    expect(readableEntries).toHaveBeenCalledWith("posts", ["p7", "p9"]);
  });

  it("reads nothing for a caller who may not read the collection", async () => {
    const { setup } = guard();
    const { injected, templates } = reads({ "read-templates": true });
    const answer = await readEntryDesigns(
      { collection: "posts", entries: ["p7"] },
      setup,
      injected
    );

    expect(answer.items).toEqual([]);
    expect(answer.meta.templateReadable).toBe(false);
    expect(templates).not.toHaveBeenCalled();
  });
});

describe("the route's query", () => {
  const BASE = "http://nextly.test/plugins/page-builder";

  /** The validation error a refused path throws, or a failure naming it. */
  function refused(path: string): NextlyError {
    try {
      parseEntryDesignsQuery(`${BASE}${path}`);
    } catch (error) {
      if (NextlyError.is(error)) return error;
      throw error;
    }
    throw new Error(`expected ${path} to be refused`);
  }

  it("reads a list's entries as the column asks for them", () => {
    // The positive control: every refusal below is satisfied by a parser
    // that refuses everything.
    expect(
      parseEntryDesignsQuery(
        `${BASE}${entryDesignsForEntriesPath("posts", ["p1", "p2"])}`
      )
    ).toEqual({ collection: "posts", entries: ["p1", "p2"] });
  });

  it("folds blanks and repeats, and keeps an id that needed encoding whole", () => {
    expect(
      parseEntryDesignsQuery(
        `${BASE}/templates/entry-designs?collection=posts&entries=a,,a,%20b`
      ).entries
    ).toEqual(["a", "b"]);
    expect(
      parseEntryDesignsQuery(
        `${BASE}${entryDesignsForEntriesPath("posts", ["a&b", "c d"])}`
      ).entries
    ).toEqual(["a&b", "c d"]);
  });

  it("takes a page's worth of entries, and refuses more rather than cutting", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `p${String(index)}`);
    expect(
      parseEntryDesignsQuery(
        `${BASE}${entryDesignsForEntriesPath("posts", ids(ENTRY_DESIGNS_ENTRIES_MAX))}`
      ).entries
    ).toHaveLength(ENTRY_DESIGNS_ENTRIES_MAX);
    expect(
      refused(
        entryDesignsForEntriesPath("posts", ids(ENTRY_DESIGNS_ENTRIES_MAX + 1))
      ).code
    ).toBe("VALIDATION_ERROR");
  });

  it("refuses entries without their collection, beside an entry, or none at all", () => {
    expect(
      refused("/templates/entry-designs?template=t1&entries=p1").code
    ).toBe("VALIDATION_ERROR");
    expect(
      refused("/templates/entry-designs?collection=posts&entry=p1&entries=p2")
        .code
    ).toBe("VALIDATION_ERROR");
    expect(
      refused("/templates/entry-designs?collection=posts&entries=,").code
    ).toBe("VALIDATION_ERROR");
  });
});

describe("askOfTemplate", () => {
  it("asks about a collection's template's collection, and an own design's entry alone", async () => {
    const { injected } = reads({});
    expect(await askOfTemplate("t1", injected)).toEqual({
      collection: "posts",
    });
    expect(await askOfTemplate("d1", injected)).toEqual({
      collection: "posts",
      entry: "p1",
    });
    expect(await askOfTemplate("hidden", injected)).toEqual({
      collection: "",
    });
  });
});
