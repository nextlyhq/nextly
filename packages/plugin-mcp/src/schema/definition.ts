/**
 * The MCP plugin's schema contribution, and the plugin as
 * `nextly migrate:create --plugin ./src/schema/definition.ts` reads it.
 *
 * The plugin contributes exactly {@link mcpSchema} together with sign-in
 * (`plugin.ts`), so there is one declaration of its tables. Generated modules are
 * written beside this file, in `./migrations`.
 *
 * @module schema/definition
 */
import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import type {
  PluginMigration,
  TableDefinition,
} from "@nextlyhq/plugin-sdk/schema";

import {
  nextly as PLUGIN_DECLARATION,
  version as PLUGIN_VERSION,
} from "../../package.json";

import { migrations } from "./migrations";
import { MCP_TABLES, SCHEMA_PREFIX, SCHEMA_VERSION } from "./tables";

/** The plugin's tables and their migrations, as `contributes.schema` takes them. */
export const mcpSchema: {
  prefix: string;
  tables: TableDefinition[];
  migrations: PluginMigration[];
} = {
  prefix: SCHEMA_PREFIX,
  tables: [...MCP_TABLES],
  migrations,
};

/**
 * The plugin's schema on its own, as `nextly migrate:create --plugin` reads
 * this file, which writes a migration from the difference between these
 * tables and the last module, whether or not a site is given them. It takes
 * none of the options a site passes to `mcpPlugin()`, which change no table.
 * The plugin reads its schema version from here, so the version it declares is the one its migrations
 * were generated for.
 */
export const mcpSchemaPlugin: PluginDefinition = definePlugin({
  name: "@nextlyhq/plugin-mcp",
  version: PLUGIN_VERSION,
  // The same Nextly range the package declares, which `mcpPlugin()` states too.
  nextly: PLUGIN_DECLARATION.core,
  schemaVersion: SCHEMA_VERSION,
  contributes: { schema: mcpSchema },
});
