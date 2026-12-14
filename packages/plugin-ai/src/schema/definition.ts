import { definePlugin, type PluginDefinition } from "@nextlyhq/plugin-sdk";
import type {
  PluginMigration,
  TableDefinition,
} from "@nextlyhq/plugin-sdk/schema";

import {
  nextly as PLUGIN_DECLARATION,
  version as PLUGIN_VERSION,
} from "../../package.json";
import { AI_PLUGIN_NAME } from "../name";

import { migrations } from "./migrations";
import { AI_TABLES, SCHEMA_PREFIX, SCHEMA_VERSION } from "./tables";

/** The package's tables and their migrations, as `contributes.schema` takes them. */
export const aiSchema: {
  prefix: string;
  tables: TableDefinition[];
  migrations: PluginMigration[];
} = {
  prefix: SCHEMA_PREFIX,
  tables: [...AI_TABLES],
  migrations,
};

/**
 * The package's schema on its own, for `nextly migrate:create --plugin`, which
 * writes a migration from the difference between these tables and the last
 * one. It needs no providers, so it is a plugin of its own rather than a call
 * of `ai(...)`.
 */
const definition: PluginDefinition = definePlugin({
  name: AI_PLUGIN_NAME,
  version: PLUGIN_VERSION,
  // The same Nextly range as the plugin `ai(...)` returns: its declaration's.
  nextly: PLUGIN_DECLARATION.core,
  schemaVersion: SCHEMA_VERSION,
  contributes: { schema: aiSchema },
});

// Loaded by its path, not imported: `nextly migrate:create --plugin` reads
// this file's default export, and the repository's fallow config names the file
// as an entry for that reason.
export default definition;
