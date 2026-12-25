/**
 * A fixture plugin with tables of its own and the two migration modules that
 * carry them to production, one a release: `shelf__books`, then
 * `shelf__labels`. Its test (`plugin-migrations.integration.test.ts`) applies
 * them as an install's upgrade does, importing only the SDK's testing entry.
 *
 * To change its schema, edit `schema.ts`, bump `schemaVersion`, and run, from
 * `apps/playground`:
 *
 *   pnpm nextly migrate:create --plugin ../../packages/plugin-sdk/src/__tests__/shelf-plugin/plugin.ts
 *
 * which writes the next module to `./migrations` beside this file.
 */
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";

import { migrations } from "./migrations";
import { books, labels, PREFIX } from "./schema";

/** The name the migration ledger knows it by. */
export const SHELF_PLUGIN: string = "shelf-fixture";

export const shelfPlugin: PluginDefinition = definePlugin({
  name: SHELF_PLUGIN,
  version: "0.0.0",
  nextly: "*",
  // The version the newest module ends at: a production start refuses the
  // plugin until the database has reached it.
  schemaVersion: 2,
  contributes: {
    schema: {
      prefix: PREFIX,
      tables: [books, labels],
      migrations,
    },
  },
});
