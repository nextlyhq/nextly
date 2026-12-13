/**
 * Fixture plugins for the archive hook: one that declares how every part of
 * its data goes into and comes out of an archive, and one that keeps a table
 * and declares nothing.
 *
 * `archivePlugin` exercises each part of `contributes.archive` once:
 *
 * - `notes`: a table with UUID ids, archived through the hook. Its rows name
 *   an entry of the plugin's own collection, a media address and a counter;
 *   one column is a secret and one is left without a label.
 * - `counters`: a table with number ids, matched across sites by its `slug`;
 *   its import reports the ids its rows have here, which `notes` reads.
 * - `note_usage`: a derived table, never archived, which `rebuild` makes
 *   again from `notes`.
 * - `archive-items` is archived like any collection; `archive-cache` is
 *   declared derived.
 * - the `item-links` field type declares the references its value holds.
 * - a column it adds to `users`, labelled personal.
 *
 * Its export reads a page at a time after the last id it returned, and its
 * import matches each row by id or natural key, so writing a batch twice
 * leaves what writing it once does.
 *
 * @module plugins/__tests__/fixtures/archive-plugin
 */

import { asc, eq, gt, isNotNull } from "drizzle-orm";
import { z } from "zod";

import { defineCollection, text } from "../../../../config";
import { col, defineTable } from "../../../../domains/schema/extension/dsl";
import type { PluginArchiveTable } from "../../../archive/types";
import { definePlugin, type PluginContext } from "../../../plugin-context";

export const ARCHIVE_PLUGIN = "@test/archive-plugin";
export const NO_HOOK_PLUGIN = "@test/archive-no-hook";

/** The plugin's own notes, with UUID ids that keep their value on any site. */
export const notes = defineTable("notes", {
  id: col.id(),
  title: col.text(),
  itemId: col.text({ nullable: true }),
  imageUrl: col.text({ nullable: true }),
  apiToken: col.text({ nullable: true }),
  counterId: col.integer({ nullable: true }),
  scratch: col.text({ nullable: true }),
});

/** Counters with number ids, which each site counts on its own. */
export const counters = defineTable(
  "counters",
  { id: col.serial(), slug: col.shortText(), value: col.integer() },
  { indexes: [{ columns: ["slug"], unique: true }] }
);

/** Worked out from `notes`: rebuilt, never archived. */
export const noteUsage = defineTable("note_usage", {
  id: col.id(),
  noteId: col.shortText(),
  titleLength: col.integer(),
});

export const items = defineCollection({
  slug: "archive-items",
  fields: [text({ name: "title" })],
});

export const cache = defineCollection({
  slug: "archive-cache",
  fields: [text({ name: "summary" })],
});

/** The column the plugin adds to `users`. */
export const loyalty = { loyaltyPoints: col.integer({ nullable: true }) };

/** How the fixture's rows are checked when they come back from an archive. */
const noteRow = z.object({
  id: z.string(),
  title: z.string(),
  itemId: z.string().nullish(),
  imageUrl: z.string().nullish(),
  apiToken: z.string().nullish(),
  counterId: z.number().nullish(),
});

const counterRow = z.object({
  id: z.number(),
  slug: z.string(),
  value: z.number(),
});

/** The plugin's own items collection, as this site names it. */
function itemsSlug(ctx: PluginContext): string {
  return ctx.self.collections["archive-items"] ?? "archive-items";
}

/** The rows after `cursor`, by id, and where the next page starts. */
async function pageOfNotes(ctx: PluginContext, cursor: unknown, limit: number) {
  const columns = ctx.db.table(notes);
  const query = ctx.db.select(notes).orderBy(asc(columns.id)).limit(limit);
  const rows = await (
    typeof cursor === "string" ? query.where(gt(columns.id, cursor)) : query
  ).all();
  const last = rows.at(-1);
  return {
    rows,
    cursor: rows.length === limit && last ? last.id : null,
  };
}

const notesTable: PluginArchiveTable = {
  labels: {
    id: "content",
    title: "content",
    itemId: "content",
    imageUrl: "content",
    apiToken: "secret",
    counterId: "content",
  },
  export: (ctx, page) => pageOfNotes(ctx, page.cursor, page.limit),
  async import(ctx, { rows, ids }) {
    const columns = ctx.db.table(notes);
    for (const raw of rows) {
      const row = noteRow.parse(raw);
      const counter =
        row.counterId == null ? null : ids.row("counters", row.counterId);
      const values = {
        title: row.title,
        itemId: row.itemId == null ? null : ids.id(itemsSlug(ctx), row.itemId),
        imageUrl: row.imageUrl == null ? null : ids.address(row.imageUrl),
        apiToken: row.apiToken ?? null,
        counterId:
          row.counterId == null ? null : Number(counter ?? row.counterId),
      };
      const changed = await ctx.db
        .update(notes, values)
        .where(eq(columns.id, row.id));
      if (changed === 0) await ctx.db.insert(notes, { id: row.id, ...values });
    }
  },
};

const countersTable: PluginArchiveTable = {
  labels: { id: "content", slug: "content", value: "content" },
  naturalKey: ["slug"],
  async export(ctx, { cursor, limit }) {
    const columns = ctx.db.table(counters);
    const query = ctx.db.select(counters).orderBy(asc(columns.id)).limit(limit);
    const rows = await (
      typeof cursor === "number" ? query.where(gt(columns.id, cursor)) : query
    ).all();
    const last = rows.at(-1);
    return { rows, cursor: rows.length === limit && last ? last.id : null };
  },
  async import(ctx, { rows }) {
    const columns = ctx.db.table(counters);
    const pairs: Array<[number, number]> = [];
    for (const raw of rows) {
      const row = counterRow.parse(raw);
      const found = await ctx.db
        .select(counters)
        .where(eq(columns.slug, row.slug))
        .first();
      if (found) {
        await ctx.db
          .update(counters, { value: row.value })
          .where(eq(columns.id, found.id));
        pairs.push([row.id, found.id]);
      } else {
        const added = await ctx.db.insertReturning(counters, {
          slug: row.slug,
          value: row.value,
        });
        pairs.push([row.id, added.id]);
      }
    }
    return { ids: pairs };
  },
};

/** Visit each `{ id }` in an `item-links` value, a list of the plugin's items. */
function visitItemLinks(
  value: unknown,
  at: (reference: { collection: string; id: string }) => string | undefined
): unknown {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const out = value.map((link: unknown) => {
    if (typeof link !== "object" || link === null || !("id" in link)) {
      return link;
    }
    const id = (link as { id: unknown }).id;
    if (typeof id !== "string") return link;
    const next = at({ collection: "archive-items", id });
    if (next === undefined) return link;
    changed = true;
    return { ...link, id: next };
  });
  return changed ? out : value;
}

export const archivePlugin = definePlugin({
  name: ARCHIVE_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    schema: {
      prefix: "arch",
      tables: [notes, counters, noteUsage],
      extend: [
        ({ schema }) => schema.extendTable("users", { columns: loyalty }),
      ],
    },
    collections: [items, cache],
    fieldTypes: [
      {
        type: "item-links",
        storage: "json",
        component: "@test/archive-plugin/admin#ItemLinks",
      },
    ],
    archive: {
      // Counters first: a note names a counter by the id it has here.
      tables: { counters: countersTable, notes: notesTable },
      derived: { tables: ["note_usage"], collections: ["archive-cache"] },
      columns: { users: { loyaltyPoints: "personal" } },
      references: { "item-links": { visit: visitItemLinks } },
      async rebuild(ctx) {
        const columns = ctx.db.table(noteUsage);
        await ctx.db.delete(noteUsage).where(isNotNull(columns.id));
        const all = await ctx.db.select(notes).all();
        if (all.length === 0) return;
        await ctx.db.insert(
          noteUsage,
          all.map(note => ({ noteId: note.id, titleLength: note.title.length }))
        );
      },
    },
  },
});

/** A table of its own and no archive hook: "not included". */
export const keptElsewhere = defineTable("kept", {
  id: col.id(),
  note: col.text(),
});

export const noHookPlugin = definePlugin({
  name: NO_HOOK_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { schema: { prefix: "nohook", tables: [keptElsewhere] } },
});
