/**
 * The tables of the shelf fixture plugin: what its migration modules create,
 * one table a release. Written as a plugin author writes a schema, from
 * `@nextlyhq/plugin-sdk/schema` alone.
 */
import {
  col,
  defineTable,
  type TableDefinition,
} from "@nextlyhq/plugin-sdk/schema";

/** The prefix every table of the plugin's carries: `shelf__<name>`. */
export const PREFIX: string = "shelf";

/** The first release's table, which the first module creates. */
export const books: TableDefinition<"books"> = defineTable("books", {
  id: col.id(),
  title: col.shortText(),
  ...col.timestamps(),
});

/** The second release's table, which the second module creates. */
export const labels: TableDefinition<"labels"> = defineTable("labels", {
  id: col.id(),
  name: col.shortText(),
  ...col.timestamps(),
});
