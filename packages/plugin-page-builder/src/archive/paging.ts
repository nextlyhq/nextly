/**
 * Reading one of the plugin's tables a page at a time for an archive: rows
 * by id after the last id the page before answered, which is what each of
 * its archived tables does.
 *
 * @module archive/paging
 */
import type { PluginArchiveRows, PluginContext } from "@nextlyhq/plugin-sdk";
import { asc, gt } from "@nextlyhq/plugin-sdk/db";

import type {
  breakpointRemovalFragments,
  breakpointRemovals,
  siteOptions,
} from "../schema/tables";

/** The tables read whole, page by page. */
type PagedTable =
  | typeof siteOptions
  | typeof breakpointRemovals
  | typeof breakpointRemovalFragments;

/**
 * `rows` as one page: where the next starts, after the last id, or `null`
 * when the page came back short, so the page after it would be empty.
 */
export function pageOf<Row extends { readonly id: string }>(
  rows: readonly Row[],
  limit: number
): PluginArchiveRows {
  const last = rows.at(-1);
  return {
    rows,
    cursor: rows.length === limit && last !== undefined ? last.id : null,
  };
}

/** One page of `table`'s rows by id, after `cursor`. */
export async function pageById(
  ctx: PluginContext,
  table: PagedTable,
  cursor: unknown,
  limit: number
): Promise<PluginArchiveRows> {
  const columns = ctx.db.table(table);
  const query = ctx.db.select(table).orderBy(asc(columns.id)).limit(limit);
  const rows = await (
    typeof cursor === "string" ? query.where(gt(columns.id, cursor)) : query
  ).all();
  return pageOf(rows, limit);
}
