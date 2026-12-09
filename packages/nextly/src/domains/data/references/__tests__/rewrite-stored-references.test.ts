/**
 * What the stored rewrite refuses before it reads anything. Its rewriting of
 * every stored place is covered on each database by
 * `rewrite-stored-references.integration.test.ts`.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import { VERSIONS_TABLE } from "../../../../schemas/versions/types";
import {
  rewriteStoredReferences,
  type RewriteDb,
} from "../rewrite-stored-references";

const A = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0a01";
const NEW_A = "9a9a9a9a-0000-4000-8000-00000000000a";
const ENTRY = "0b6f4f3e-58a5-4c3e-9a51-0d6c1c1e0b01";

/**
 * A database that serves each table's rows once (a second page is empty) and
 * records every write.
 */
function servingDb(rows: Record<string, Record<string, unknown>[]>): {
  db: RewriteDb;
  updates: { table: string; changes: Record<string, unknown> }[];
} {
  const served = new Set<string>();
  const updates: { table: string; changes: Record<string, unknown> }[] = [];
  const db = {
    select: (table: string) => {
      if (served.has(table)) return Promise.resolve([]);
      served.add(table);
      return Promise.resolve(rows[table] ?? []);
    },
    update: (table: string, changes: Record<string, unknown>) => {
      updates.push({ table, changes });
      return Promise.resolve([]);
    },
  } as unknown as RewriteDb;
  return { db, updates };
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
});
