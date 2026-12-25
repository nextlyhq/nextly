/**
 * What the stored rewrite refuses before it reads anything. Its rewriting of
 * every stored place is covered on each database by
 * `rewrite-stored-references.integration.test.ts`.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import { UNPLACED } from "../../../i18n/shared-structure";
import { VERSIONS_TABLE } from "../../../../schemas/versions/types";
import { versionPinKey } from "../../../versions/version-pins";
import {
  rewriteStoredReferences,
  type RewriteDb,
} from "../rewrite-stored-references";
import type { ReferenceMap } from "../reference-map";

const A = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0a01";
const NEW_A = "9a9a9a9a-0000-4000-8000-00000000000a";
const ENTRY = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0b01";
const B = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0a02";
const NEW_B = "9a9a9a9a-0000-4000-8000-00000000000b";

/** A condition of a read, as the rewrite writes one. */
interface Condition {
  column?: string;
  op?: string;
  value?: unknown;
}

/** Whether `row` meets an `IN` or a `LIKE` condition, as a database judges it. */
function meets(row: Record<string, unknown>, condition: Condition): boolean {
  const held = row[condition.column as string];
  if (condition.op === "IN") {
    return (condition.value as unknown[]).includes(held);
  }
  // `%` is any run of characters and `_` any one; the rest stands for itself.
  const pattern = String(condition.value)
    .split("")
    .map(char =>
      char === "%"
        ? ".*"
        : char === "_"
          ? "."
          : char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    )
    .join("");
  return typeof held === "string" && new RegExp(`^${pattern}$`, "s").test(held);
}

/**
 * A database that serves each table's rows once (a second page is empty) and
 * records every write. A read naming rows by `IN` or `LIKE` answers only the
 * rows it names, as a database would.
 */
function servingDb(rows: Record<string, Record<string, unknown>[]>): {
  db: RewriteDb;
  updates: { table: string; changes: Record<string, unknown> }[];
  reads: { table: string; forUpdate: boolean }[];
} {
  const served = new Set<string>();
  const updates: { table: string; changes: Record<string, unknown> }[] = [];
  const reads: { table: string; forUpdate: boolean }[] = [];
  const db = {
    select: (
      table: string,
      options: {
        where?: { and?: Condition[]; or?: Condition[] };
        forUpdate?: boolean;
      } = {}
    ) => {
      reads.push({ table, forUpdate: options.forUpdate === true });
      const named = (conditions: Condition[] | undefined) =>
        (conditions ?? []).filter(
          c =>
            (c.op === "IN" || c.op === "LIKE") &&
            (c.column === "id" || c.column === "url")
        );
      const all = named(options.where?.and);
      const any = named(options.where?.or);
      if (all.length > 0 || any.length > 0) {
        return Promise.resolve(
          (rows[table] ?? []).filter(
            row =>
              all.every(c => meets(row, c)) &&
              (any.length === 0 || any.some(c => meets(row, c)))
          )
        );
      }
      if (served.has(table)) return Promise.resolve([]);
      served.add(table);
      return Promise.resolve(rows[table] ?? []);
    },
    update: (table: string, changes: Record<string, unknown>) => {
      updates.push({ table, changes });
      return Promise.resolve([]);
    },
  } as unknown as RewriteDb;
  return { db, updates, reads };
}

const noSite = { collections: [], singles: [], fieldGroups: [] };

/** A database that records every read and write it is asked for. */
function recordingDb(): { db: RewriteDb; calls: string[] } {
  const calls: string[] = [];
  const db = {
    select: (table: string) => {
      calls.push(`select ${table}`);
      return Promise.resolve([]);
    },
    update: (table: string) => {
      calls.push(`update ${table}`);
      return Promise.resolve([]);
    },
  } as unknown as RewriteDb;
  return { db, calls };
}

describe("rewriteStoredReferences", () => {
  // A page of no rows would read the same empty page for ever.
  it.each([0, -1, 1.5])(
    "refuses a page size of %s before reading anything",
    async pageSize => {
      const { db, calls } = recordingDb();
      await expect(
        rewriteStoredReferences(
          {
            db,
            site: { collections: [], singles: [], fieldGroups: [] },
            maxParamsPerQuery: 100,
            pageSize,
          },
          {}
        )
      ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
      expect(calls).toEqual([]);
    }
  );

  // The built-in users table holds ids a relationship to users stores, like
  // any collection's.
  it("refuses a map moving a user id the site holds itself", async () => {
    const { db, updates } = servingDb({ users: [{ id: A }] });
    await expect(
      rewriteStoredReferences(
        { db, site: noSite, maxParamsPerQuery: 100 },
        { ids: new Map([["users", new Map([[A, NEW_A]])]]) }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(updates).toEqual([]);
  });

  it("refuses a map moving an address a media item on this site still has", async () => {
    const { db, updates } = servingDb({
      media: [{ id: A, url: "/uploads/a.png" }],
    });
    await expect(
      rewriteStoredReferences(
        { db, site: noSite, maxParamsPerQuery: 100 },
        {
          addresses: new Map([["/uploads/a.png", "https://cdn.example/a.png"]]),
        }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(updates).toEqual([]);
  });

  // An address the map names moves with a query or a fragment after it too,
  // so a media item here serving it so holds what the map moves.
  it("refuses a map moving an address a media item on this site serves with a query or a fragment after it", async () => {
    const moves = {
      addresses: new Map([
        [
          "https://cdn.example/icon.svg",
          "https://cdn.staging.example/icon.svg",
        ],
      ]),
    };
    for (const url of [
      "https://cdn.example/icon.svg?download=1",
      "https://cdn.example/icon.svg#dark",
    ]) {
      const { db, updates } = servingDb({ media: [{ id: A, url }] });
      await expect(
        rewriteStoredReferences(
          { db, site: noSite, maxParamsPerQuery: 100 },
          moves
        )
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(updates).toEqual([]);
    }
    // The control: one serving another file with a query after it holds
    // nothing the map moves.
    const { db } = servingDb({
      media: [{ id: A, url: "https://cdn.example/icon.svg.bak?download=1" }],
    });
    await expect(
      rewriteStoredReferences(
        { db, site: noSite, maxParamsPerQuery: 100 },
        moves
      )
    ).resolves.toEqual({ changedRows: {} });
  });

  // Only an address the site's own media serves is held: a source address no
  // media item here has is rewritten, beside one a media item does serve.
  it("rewrites a moved address no media item on this site serves", async () => {
    const body = (src: string) => ({
      root: { children: [{ src }, { src: "/uploads/other.png" }] },
    });
    const { db, updates } = servingDb({
      media: [{ id: A, url: "/uploads/other.png" }],
      dc_posts: [{ id: ENTRY, body: JSON.stringify(body("/uploads/a.png")) }],
    });
    const result = await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "posts",
              table: "dc_posts",
              fields: [
                { type: "richText", name: "body" } as unknown as FieldConfig,
              ],
            },
          ],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      {
        addresses: new Map([["/uploads/a.png", "https://cdn.example/a.png"]]),
      }
    );
    expect(result).toEqual({ changedRows: { dc_posts: 1 } });
    const written = updates.find(u => u.table === "dc_posts");
    expect(JSON.parse(String(written?.changes.body))).toEqual(
      body("https://cdn.example/a.png")
    );
  });

  // An id is asked of its collection's table, and a collection the site
  // doesn't have has none to ask: the map is refused rather than trusted.
  it("refuses a map moving an id in a collection the site doesn't have", async () => {
    // Pins are read whatever collections the site has, so this one would be
    // moved if the map went ahead.
    const { db, updates } = servingDb({
      nextly_version_pins: [
        {
          id: "p1",
          scopeKind: "collection",
          scopeSlug: "products",
          entryId: A,
          holder: "shared-publish-base",
          slot: "en",
        },
      ],
    });
    await expect(
      rewriteStoredReferences(
        { db, site: noSite, maxParamsPerQuery: 100 },
        { ids: new Map([["products", new Map([[A, NEW_A]])]]) }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(updates).toEqual([]);
  });

  // A version keeps the fields its document had when it was saved; one since
  // removed or renamed is still a reference.
  it("rewrites a moved id or address under a snapshot key the schema no longer has", async () => {
    const snapshot = {
      id: ENTRY,
      title: "Hello",
      oldAuthor: A,
      oldBody: { root: { children: [{ src: "/uploads/a.png" }] } },
      note: "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0aee",
    };
    const { db, updates } = servingDb({
      [VERSIONS_TABLE]: [
        {
          id: "v1",
          scopeKind: "collection",
          scopeSlug: "posts",
          entryId: ENTRY,
          locale: null,
          draftKey: null,
          snapshot: JSON.stringify(snapshot),
        },
      ],
    });
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "posts",
              table: "dc_posts",
              fields: [
                { type: "text", name: "title" } as unknown as FieldConfig,
              ],
            },
            // The collection the map moves ids in, which no field names now.
            { slug: "people", table: "dc_people", fields: [] },
          ],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      {
        ids: new Map([["people", new Map([[A, NEW_A]])]]),
        addresses: new Map([["/uploads/a.png", "https://cdn.example/a.png"]]),
      }
    );
    const version = updates.find(u => u.table === VERSIONS_TABLE);
    expect(version).toBeDefined();
    expect(JSON.parse(String(version?.changes.snapshot))).toEqual({
      ...snapshot,
      oldAuthor: NEW_A,
      oldBody: { root: { children: [{ src: "https://cdn.example/a.png" }] } },
    });
  });

  it("reads a translation row's repeater overlay, keyed by row id", async () => {
    const overlay = {
      row1: { caption: { root: { children: [{ src: "/uploads/a.png" }] } } },
    };
    const { db, updates } = servingDb({
      dc_posts_locales: [
        { _parent: ENTRY, _locale: "fr", slides: JSON.stringify(overlay) },
      ],
    });
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "posts",
              table: "dc_posts",
              translationsTable: "dc_posts_locales",
              fields: [
                {
                  type: "repeater",
                  name: "slides",
                  fields: [{ type: "richText", name: "caption" }],
                } as unknown as FieldConfig,
              ],
            },
          ],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      {
        addresses: new Map([["/uploads/a.png", "https://cdn.example/a.png"]]),
      }
    );
    const written = updates.find(u => u.table === "dc_posts_locales");
    expect(JSON.parse(String(written?.changes.slides))).toEqual({
      row1: {
        caption: { root: { children: [{ src: "https://cdn.example/a.png" }] } },
      },
    });
  });

  it("reads a json column by the media ids its field declares", async () => {
    const value = [{ name: "colour", options: [{ image: A }] }];
    const { db, updates } = servingDb({
      dc_forms: [{ id: ENTRY, fields: JSON.stringify(value) }],
    });
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "forms",
              table: "dc_forms",
              fields: [
                { type: "json", name: "fields" } as unknown as FieldConfig,
              ],
            },
          ],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
        declaredJsonReferences:
          ({ kind, slug }) =>
          name =>
            kind === "collection" && slug === "forms" && name === "fields"
              ? v =>
                  (v as typeof value).flatMap(field =>
                    field.options.map(o => ({
                      path: "options.image",
                      mediaId: o.image,
                    }))
                  )
              : undefined,
      },
      { ids: new Map([["media", new Map([[A, NEW_A]])]]) }
    );
    const written = updates.find(u => u.table === "dc_forms");
    expect(JSON.parse(String(written?.changes.fields))).toEqual([
      { name: "colour", options: [{ image: NEW_A }] },
    ]);
  });

  it("goes ahead when the site holds neither the user id nor the address the map moves", async () => {
    const OTHER = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0aee";
    const { db } = servingDb({
      users: [{ id: OTHER }],
      media: [{ id: OTHER, url: "/uploads/other.png" }],
    });
    await expect(
      rewriteStoredReferences(
        { db, site: noSite, maxParamsPerQuery: 100 },
        {
          ids: new Map([["users", new Map([[A, NEW_A]])]]),
          addresses: new Map([["/uploads/a.png", "https://cdn.example/a.png"]]),
        }
      )
    ).resolves.toEqual({ changedRows: {} });
  });

  // A row read for rewriting is locked, so an edit committed between the read
  // and the write is not overwritten with the value read before it.
  it("locks each page of content it reads to rewrite", async () => {
    const { db, reads } = servingDb({});
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "posts",
              table: "dc_posts",
              fields: [
                { type: "richText", name: "body" } as unknown as FieldConfig,
              ],
            },
          ],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      { addresses: new Map([["/uploads/a.png", "/files/a.png"]]) }
    );
    expect(reads.filter(r => r.table === "dc_posts")).toEqual([
      { table: "dc_posts", forUpdate: true },
    ]);
    expect(reads.find(r => r.table === VERSIONS_TABLE)?.forUpdate).toBe(true);
  });

  it("refuses a map that moves an id or an address to one it moves again", async () => {
    const B = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0a02";
    // `posts` is a collection the site has, so the map is judged by the
    // one-step rule alone and not refused for naming an unknown collection.
    const postsSite = {
      collections: [{ slug: "posts", table: "dc_posts", fields: [] }],
      singles: [],
      fieldGroups: [],
    };
    for (const map of [
      {
        ids: new Map([
          [
            "posts",
            new Map([
              [A, B],
              [B, NEW_A],
            ]),
          ],
        ]),
      },
      {
        addresses: new Map([
          ["/old.svg", "/middle.svg"],
          ["/middle.svg", "/final.svg"],
        ]),
      },
    ]) {
      const { db, updates } = servingDb({});
      await expect(
        rewriteStoredReferences(
          { db, site: postsSite, maxParamsPerQuery: 100 },
          map
        )
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(updates).toEqual([]);
    }
    // A map keeping an item as it is moves nothing on to anything.
    const { db } = servingDb({});
    await expect(
      rewriteStoredReferences(
        { db, site: noSite, maxParamsPerQuery: 100 },
        {
          ids: new Map([["posts", new Map([[A, A]])]]),
          addresses: new Map([["/kept.svg", "/kept.svg"]]),
        }
      )
    ).resolves.toEqual({ changedRows: {} });
  });

  // An address moves by the address before its query or fragment, and one on
  // a site the map moves moves to the new site, so a value the rewrite
  // stores can be one the map moves again though no key names another's
  // value: a second run would store something else.
  it("refuses a map whose rewrite would move again what it stores, by a query, a fragment or a site it moves", async () => {
    const maps: Record<string, ReferenceMap> = {
      "a value whose address before its query the map moves": {
        addresses: new Map([
          ["/uploads/a.svg", "/uploads/b.svg?v=2"],
          ["/uploads/b.svg", "/uploads/c.svg"],
        ]),
      },
      "a stored query carried onto a value the map moves with it": {
        addresses: new Map([
          ["/uploads/a.svg", "/uploads/b.svg"],
          ["/uploads/b.svg?v=2", "/uploads/c.svg"],
        ]),
      },
      "a stored fragment carried onto a value the map moves with it": {
        addresses: new Map([
          ["/uploads/a.svg", "/uploads/b.svg"],
          ["/uploads/b.svg#dark", "/uploads/c.svg"],
        ]),
      },
      "a site moved to one the map moves on": {
        origins: new Map([
          ["https://a.example", "https://b.example"],
          ["https://b.example", "https://c.example"],
        ]),
      },
      "a value on a site the map moves": {
        addresses: new Map([
          ["/uploads/x.png", "https://a.example/uploads/y.png"],
        ]),
        origins: new Map([["https://a.example", "https://b.example"]]),
      },
      "an address on the new site the map moves on": {
        addresses: new Map([["https://b.example/uploads/y.png", "/m/y.png"]]),
        origins: new Map([["https://a.example", "https://b.example"]]),
      },
    };
    for (const [why, map] of Object.entries(maps)) {
      const { db, updates } = servingDb({});
      await expect(
        rewriteStoredReferences(
          { db, site: noSite, maxParamsPerQuery: 100 },
          map
        ),
        why
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(updates, why).toEqual([]);
    }
    // The controls: a value with a query whose address before it the map
    // doesn't move, one file's two versions, and a copy's own pairs, each
    // stored once and left as they are by a second run.
    for (const map of [
      {
        addresses: new Map([
          ["/uploads/a.svg", "/uploads/b.svg?v=2"],
          ["/uploads/other.svg", "/m/other.svg"],
        ]),
      },
      {
        addresses: new Map([
          ["https://cdn.example/x.png?v=1", "https://cdn.example/x.png?v=2"],
        ]),
      },
      {
        addresses: new Map([
          ["/uploads/logo.png", "https://cdn.example/staging/logo-1.png"],
          [
            "https://a.example/uploads/logo.png",
            "https://cdn.example/staging/logo-1.png",
          ],
        ]),
        origins: new Map([["https://a.example", "https://b.example"]]),
      },
    ]) {
      const { db } = servingDb({});
      await expect(
        rewriteStoredReferences(
          { db, site: noSite, maxParamsPerQuery: 100 },
          map
        )
      ).resolves.toEqual({ changedRows: {} });
    }
  });

  it("rewrites a removed child of a group the schema still has, in a snapshot", async () => {
    const snapshot = { id: ENTRY, card: { title: "Hi", oldPhoto: A } };
    const { db, updates } = servingDb({
      [VERSIONS_TABLE]: [
        {
          id: "v1",
          scopeKind: "collection",
          scopeSlug: "posts",
          entryId: ENTRY,
          locale: null,
          draftKey: null,
          snapshot: JSON.stringify(snapshot),
        },
      ],
    });
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "posts",
              table: "dc_posts",
              fields: [
                {
                  type: "group",
                  name: "card",
                  fields: [{ type: "text", name: "title" }],
                } as unknown as FieldConfig,
              ],
            },
          ],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      { ids: new Map([["media", new Map([[A, NEW_A]])]]) }
    );
    const version = updates.find(u => u.table === VERSIONS_TABLE);
    expect(JSON.parse(String(version?.changes.snapshot))).toEqual({
      id: ENTRY,
      card: { title: "Hi", oldPhoto: NEW_A },
    });
  });

  it("moves a version pin with the entry its versions moved to", async () => {
    const NEW_ENTRY = "9a9a9a9a-0000-4000-8000-0000000000e1";
    const { db, updates } = servingDb({
      nextly_version_pins: [
        {
          id: "p1",
          scopeKind: "collection",
          scopeSlug: "posts",
          entryId: ENTRY,
          holder: "shared-publish-base",
          slot: "en",
        },
      ],
    });
    await rewriteStoredReferences(
      {
        db,
        // The site has the collection whose entry moves.
        site: {
          collections: [{ slug: "posts", table: "dc_posts", fields: [] }],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      { ids: new Map([["posts", new Map([[ENTRY, NEW_ENTRY]])]]) }
    );
    expect(
      updates.find(u => u.table === "nextly_version_pins")?.changes
    ).toEqual({
      entryId: NEW_ENTRY,
      pinKey: versionPinKey(
        { scopeKind: "collection", scopeSlug: "posts", entryId: NEW_ENTRY },
        "shared-publish-base",
        "en"
      ),
    });
  });

  // A language's working draft keeps a repeater's translated rows keyed by
  // row id, as its translation row does.
  it("reads a language working draft's repeater overlay", async () => {
    const overlay = {
      row1: { caption: { root: { children: [{ src: "/uploads/a.png" }] } } },
    };
    const { db, updates } = servingDb({
      [VERSIONS_TABLE]: [
        {
          id: "v2",
          scopeKind: "collection",
          scopeSlug: "posts",
          entryId: ENTRY,
          locale: "fr",
          draftKey: "draft-fr",
          snapshot: JSON.stringify({ slides: overlay }),
        },
      ],
    });
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "posts",
              table: "dc_posts",
              fields: [
                {
                  type: "repeater",
                  name: "slides",
                  fields: [{ type: "richText", name: "caption" }],
                } as unknown as FieldConfig,
              ],
            },
          ],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      { addresses: new Map([["/uploads/a.png", "https://cdn.example/a.png"]]) }
    );
    const version = updates.find(u => u.table === VERSIONS_TABLE);
    expect(JSON.parse(String(version?.changes.snapshot))).toEqual({
      slides: {
        row1: {
          caption: {
            root: { children: [{ src: "https://cdn.example/a.png" }] },
          },
        },
      },
    });
  });

  // Kept under its block's id, or its field group's key where the block has none. Read without its
  // field, an id two collections move differently would be left as it was.
  it("reads a language working draft's text of a field holding one block, what is laid on nothing in it too", async () => {
    const X = "1f0c2b5e-0000-4000-8000-0000000000aa";
    const block = (photo: string, src: string) => ({
      [X]: {
        _componentType: "card",
        photo,
        [UNPLACED]: {
          body: { root: { children: [{ src }, { src: `${src}?v=1` }] } },
        },
      },
    });
    const { db, updates } = servingDb({
      [VERSIONS_TABLE]: [
        {
          id: "v2",
          scopeKind: "collection",
          scopeSlug: "posts",
          entryId: ENTRY,
          locale: "fr",
          draftKey: "draft-fr",
          snapshot: JSON.stringify({ lead: block(A, "/uploads/a.png") }),
        },
      ],
    });
    const fields = [
      { type: "upload", name: "photo", relationTo: "media" },
      { type: "richText", name: "body" },
    ] as unknown as FieldConfig[];
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [
            {
              slug: "posts",
              table: "dc_posts",
              fields: [
                {
                  type: "component",
                  name: "lead",
                  components: ["card", "tile"],
                } as unknown as FieldConfig,
              ],
            },
            { slug: "people", table: "dc_people", fields: [] },
          ],
          singles: [],
          fieldGroups: ["card", "tile"].map(slug => ({
            slug,
            table: `comp_${slug}`,
            fields,
          })),
        },
        maxParamsPerQuery: 100,
      },
      {
        ids: new Map([
          ["media", new Map([[A, NEW_A]])],
          ["people", new Map([[A, ENTRY]])],
        ]),
        addresses: new Map([["/uploads/a.png", "https://cdn.example/a.png"]]),
      }
    );
    const version = updates.find(u => u.table === VERSIONS_TABLE);
    expect(JSON.parse(String(version?.changes.snapshot))).toEqual({
      lead: block(NEW_A, "https://cdn.example/a.png"),
    });
  });

  const src = (address: string) => ({ root: { children: [{ src: address }] } });
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["an address", { body: src("/a.png") }, { body: src("/b.png") }],
    [
      "an address with a query",
      { body: src("/a.png?v=1") },
      { body: src("/b.png?v=1") },
    ],
    ["an id", { photo: A }, { photo: NEW_A }],
    [
      "what no field group has a field for",
      { gone: "/a.png" },
      { gone: "/b.png" },
    ],
    [
      "an id and an address beside it",
      { photo: B, body: src("/x.png") },
      { photo: NEW_B, body: src("/y.png") },
    ],
    ["not a value two targets move differently", { at: A }, { at: A }],
    ["not an address in a plain text", { note: "/a.png" }, { note: "/a.png" }],
  ])(
    "moves what is laid on nothing in a held text as its field groups read it: %s",
    async (_what, kept, moved) => {
      const X = "1f0c2b5e-0000-4000-8000-0000000000aa";
      const held = (text: Record<string, unknown>) =>
        JSON.stringify({ lead: { [X]: { [UNPLACED]: text } } });
      const version = {
        ...{ id: "v2", scopeKind: "collection", scopeSlug: "posts" },
        ...{ entryId: ENTRY, locale: "fr", draftKey: "draft-fr" },
      };
      const { db, updates } = servingDb({
        [VERSIONS_TABLE]: [{ ...version, snapshot: held(kept) }],
      });
      const at = (relationTo: string) => ({
        type: "relationship",
        name: "at",
        relationTo,
      });
      const groups = {
        card: [
          { type: "upload", name: "photo", relationTo: "media" },
          { type: "richText", name: "body" },
          { type: "text", name: "note" },
          at("posts"),
        ],
        tile: [at("people")],
      };
      const lead = { type: "component", name: "lead", components: ["card"] };
      const collection = (slug: string, fields: unknown[] = []) => ({
        slug,
        table: `dc_${slug}`,
        fields: fields as FieldConfig[],
      });
      await rewriteStoredReferences(
        {
          db,
          site: {
            collections: [collection("posts", [lead]), collection("people")],
            singles: [],
            fieldGroups: Object.entries(groups).map(([slug, fields]) => ({
              slug,
              table: `comp_${slug}`,
              fields: fields as unknown as FieldConfig[],
            })),
          },
          maxParamsPerQuery: 100,
        },
        {
          ids: new Map([
            [
              "media",
              new Map([
                [A, NEW_A],
                [B, NEW_B],
              ]),
            ],
            ["posts", new Map([[A, NEW_A]])],
            ["people", new Map([[A, NEW_B]])],
          ]),
          addresses: new Map([
            ["/a.png", "/b.png"],
            ["/x.png", "/y.png"],
            // What a value read without its field would become.
            ...(kept.at === undefined ? [] : [[A, "/z.png"] as const]),
          ]),
        }
      );
      const written = updates.find(({ table }) => table === VERSIONS_TABLE);
      expect(written?.changes.snapshot ?? held(kept)).toBe(held(moved));
    }
  );

  // An autosave is found by its document and its author, so the author moves
  // with the user the import moves.
  it("moves a version's author with the user the map moves", async () => {
    const { db, updates } = servingDb({
      [VERSIONS_TABLE]: [
        {
          id: "v3",
          scopeKind: "collection",
          scopeSlug: "posts",
          entryId: ENTRY,
          locale: null,
          draftKey: null,
          createdBy: A,
          snapshot: JSON.stringify({ id: ENTRY }),
        },
      ],
    });
    await rewriteStoredReferences(
      { db, site: noSite, maxParamsPerQuery: 100 },
      { ids: new Map([["users", new Map([[A, NEW_A]])]]) }
    );
    expect(updates.find(u => u.table === VERSIONS_TABLE)?.changes).toEqual({
      createdBy: NEW_A,
    });
  });

  // A collection row's owner (`created_by`) is what ownership rules match,
  // so it moves with the user the import moves.
  it("moves a collection row's owner with the user the map moves", async () => {
    const { db, updates } = servingDb({
      dc_posts: [{ id: ENTRY, created_by: A }],
    });
    await rewriteStoredReferences(
      {
        db,
        site: {
          collections: [{ slug: "posts", table: "dc_posts", fields: [] }],
          singles: [],
          fieldGroups: [],
        },
        maxParamsPerQuery: 100,
      },
      { ids: new Map([["users", new Map([[A, NEW_A]])]]) }
    );
    expect(updates.find(u => u.table === "dc_posts")?.changes).toEqual({
      created_by: NEW_A,
    });
  });
});
