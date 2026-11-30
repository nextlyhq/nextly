/**
 * Where the libraries' "Reuse" column sits on their admin lists: right after
 * each row's name, where the family mark is read with it, rather than after
 * every field, off screen on a wide list.
 *
 * The column itself is declared by the plugin on the four lists
 * (`plugin-definition/admin.ts`); the list draws a declared column after its
 * own, so it is moved here, as the Design column is. Kept apart from the
 * cell, which draws the builder's mark, so the admin entry registers the move
 * without loading the builder.
 *
 * @module admin/reuse-column-place
 */
import { transformColumns } from "@nextlyhq/plugin-sdk/admin";

/** The list's names for the two declared Reuse columns. */
const REUSE_COLUMNS: ReadonlySet<string> = new Set([
  "declared:nextlyhq-plugin-page-builder.reuse-linked",
  "declared:nextlyhq-plugin-page-builder.reuse-copy",
]);

/**
 * `columns` with the Reuse column moved to right after the first shown
 * column, the one naming each row. A hidden column before it, as the entry
 * list's ID column is unless shown, does not count. A list without the
 * column is returned as it came.
 */
export function reuseAfterName<
  Column extends { name: string; hidden?: boolean },
>(columns: Column[]): Column[] {
  const reuse = columns.find(column => REUSE_COLUMNS.has(column.name));
  if (reuse === undefined) return columns;
  const rest = columns.filter(column => column !== reuse);
  const firstShown = rest.findIndex(column => column.hidden !== true);
  const after = firstShown === -1 ? 0 : firstShown + 1;
  return [...rest.slice(0, after), reuse, ...rest.slice(after)];
}

let registered = false;

/** Move the Reuse column on every list that has it, once. */
export function registerReuseColumnPlace(): void {
  if (registered) return;
  registered = true;
  transformColumns("*", reuseAfterName);
}
