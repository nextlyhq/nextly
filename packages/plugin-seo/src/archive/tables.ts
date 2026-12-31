/**
 * The SEO plugin's own tables as an archive carries them: the one that
 * travels, and the ones that stay with the site.
 *
 * `content_dates` holds when each page's published content last changed,
 * the date the sitemap gives the page. Nothing can work it out again (a save
 * that changed only a page's SEO moved the page's own date and not this
 * one), so it travels, each row naming its page by the id the page has on
 * the site it lands on. Its fingerprint names documents by ids the import
 * may have changed, so a row lands marked, and the rebuild gives it its
 * page's fingerprint here (`archive/archived-dates`).
 *
 * The others are the site's own working state, labelled `runtime` column by
 * column, which neither an export nor a backup carries: the log of addresses
 * visitors asked for that did not exist, the plugin's notes and markers, and
 * the pages this site's own build recorded.
 *
 * @module archive/tables
 */
import type {
  PluginArchiveLabel,
  PluginArchiveTable,
} from "@nextlyhq/plugin-sdk";
import { asc, eq, gt } from "@nextlyhq/plugin-sdk/db";
import type { TableDefinition } from "@nextlyhq/plugin-sdk/schema";
import { z } from "zod";

import { pageDateKey } from "../content-dates/store";
import { contentDates } from "../schema/tables";

import { ARCHIVED_FINGERPRINT } from "./archived-dates";

/** Every column key of `content_dates`, read off its definition. */
type ContentDateKey = keyof NonNullable<(typeof contentDates)["__columns"]>;

/**
 * Each column's label. Typed by the table's own keys, so a column added to
 * it fails to compile until it is labelled here.
 */
const CONTENT_DATE_LABELS = {
  // The row's own id and its lookup key, both made from this site's ids:
  // the site the rows land on makes its own (`import` below).
  id: "runtime",
  pageKey: "runtime",
  holderCollection: "content",
  holderId: "content",
  locale: "content",
  fingerprint: "content",
  changedAt: "content",
} as const satisfies Record<ContentDateKey, PluginArchiveLabel>;

/** A row of `content_dates` as an archive hands it back: outside input. */
const archivedDate = z.object({
  holderCollection: z.string().min(1),
  holderId: z.string().min(1),
  locale: z.string(),
  fingerprint: z.string().min(1),
  // ISO text once it has been written to a file, a `Date` before.
  changedAt: z.coerce.date(),
});

/**
 * `content_dates` in an archive. Read a page at a time after the last id it
 * answered; written back matched by the page's key on this site, so a batch
 * written twice leaves what writing it once does, and a page that already
 * has a row here takes the archive's date.
 */
export const contentDatesTable: PluginArchiveTable = {
  labels: CONTENT_DATE_LABELS,
  async export(ctx, { cursor, limit }) {
    const columns = ctx.db.table(contentDates);
    const query = ctx.db
      .select(contentDates)
      .orderBy(asc(columns.id))
      .limit(limit);
    const rows = await (
      typeof cursor === "string" ? query.where(gt(columns.id, cursor)) : query
    ).all();
    const last = rows.at(-1);
    return {
      rows,
      cursor: rows.length === limit && last !== undefined ? last.id : null,
    };
  },
  async import(ctx, { rows, ids }) {
    const columns = ctx.db.table(contentDates);
    for (const raw of rows) {
      const row = archivedDate.parse(raw);
      // The page by the id the import gave it here: a new one where the
      // import made a copy, else the same.
      const holder = {
        collection: row.holderCollection,
        id: ids.id(row.holderCollection, row.holderId),
      };
      // The key is made from the page's id on this site, as a save makes it,
      // so the readers find the row and a later save meets it.
      const pageKey = pageDateKey(holder, row.locale);
      const values = {
        holderCollection: holder.collection,
        holderId: holder.id,
        locale: row.locale,
        // Marked: the source's fingerprint names the source's ids. The
        // rebuild gives the row its page's fingerprint here, keeping its date.
        fingerprint: ARCHIVED_FINGERPRINT,
        changedAt: row.changedAt,
      };
      const changed = await ctx.db
        .update(contentDates, values)
        .where(eq(columns.pageKey, pageKey));
      if (changed === 0)
        await ctx.db.insert(contentDates, { pageKey, ...values });
    }
  },
};

/**
 * A table whose every column is the site's own working state. Each is
 * labelled `runtime`, so no archive carries any of it, and none is read:
 * a page of its rows would leave with nothing in it. Writing back takes
 * nothing either, so an archive made by hand cannot write over what this
 * site keeps for itself.
 */
export function runtimeTable(table: TableDefinition): PluginArchiveTable {
  const labels: Record<string, PluginArchiveLabel> = {};
  for (const column of table.columns) labels[column.key] = "runtime";
  return {
    labels,
    export: () => Promise.resolve({ rows: [], cursor: null }),
    import: () => Promise.resolve(),
  };
}
