/**
 * Where the libraries' "Used on" column sits on their admin lists: right
 * after each row's name, where it is read with it, rather than after every
 * field, off screen on a wide list.
 *
 * The column itself is declared by the plugin on the Components and
 * Collection templates lists (`plugin-definition/admin.ts`); the list draws a
 * declared column after its own, so it is moved here, as the Design column
 * is. Kept apart from the cell, so the admin entry registers the move without
 * loading the cell's reads.
 *
 * @module admin/library-lists/used-on-column-place
 */
import { transformColumns } from "@nextlyhq/plugin-sdk/admin";

/** The list's names for the declared Used on columns. */
const USED_ON_COLUMNS: ReadonlySet<string> = new Set([
  "declared:nextlyhq-plugin-page-builder.component-used-on",
  "declared:nextlyhq-plugin-page-builder.template-used-on",
]);

/**
 * `columns` with the Used on column moved to right after the first shown
 * column, the one naming each row. A hidden column before it, as the entry
 * list's ID column is unless shown, does not count. A list without the
 * column is returned as it came.
 */
export function usedOnAfterName<
  Column extends { name: string; hidden?: boolean },
>(columns: Column[]): Column[] {
  const usedOn = columns.find(column => USED_ON_COLUMNS.has(column.name));
  if (usedOn === undefined) return columns;
  const rest = columns.filter(column => column !== usedOn);
  const firstShown = rest.findIndex(column => column.hidden !== true);
  const after = firstShown === -1 ? 0 : firstShown + 1;
  return [...rest.slice(0, after), usedOn, ...rest.slice(after)];
}

let registered = false;

/** Move the Used on column on every list that has it, once. */
export function registerUsedOnColumnPlace(): void {
  if (registered) return;
  registered = true;
  transformColumns("*", usedOnAfterName);
}
