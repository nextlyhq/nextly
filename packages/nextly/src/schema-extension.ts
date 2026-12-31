/**
 * The schema-extension surface plugins and apps author against.
 *
 * A subpath of its own rather than part of the root entry: a plugin that
 * declares tables imports the DSL at module scope, and pulling the whole core
 * entry in to reach it would drag the runtime into a file that only describes
 * shapes.
 *
 * @module schema-extension
 * @since 1.0.0
 */
export {
  col,
  defineTable,
  type ColumnBuilder,
  type InferInsert,
  type InferRow,
  type TableDefinition,
} from "./domains/schema/extension/dsl";
export type {
  DraftTableView,
  SchemaDraft,
  SchemaHook,
} from "./domains/schema/extension/draft";
export type {
  ExtensionColumn,
  ExtensionIndex,
  ExtensionTable,
  SchemaOwner,
} from "./domains/schema/extension/types";
export type { DrizzleSchemaHook } from "./domains/schema/extension/after-drizzle";
export type {
  PluginDatabase,
  PluginInsert,
  PluginTransaction,
  PortableSelect,
  PortableWhere,
} from "./plugins/database/plugin-database";
export type {
  DialectStatements,
  PluginMigration,
  PluginMigrationSnapshot,
} from "./domains/schema/migrate/plugin/plugin-migration";
// Named because `PluginMigration.contributions` is typed by it: a generated
// module is checked with `satisfies PluginMigration`, and a hand-written one
// needs to be able to spell the same shape.
export type { ContributedElements } from "./domains/schema/pipeline/diff/types";
// A value, not a type: a hand-written module computes its checksum rather
// than pasting one, so it cannot drift into the state the checksum detects.
export { migrationChecksum } from "./domains/schema/migrate/plugin/plugin-migration";
export { isUniqueViolation } from "./database/errors";
// A deadlock or a serialization failure, read from the driver's error or the
// `NextlyError` a write made of it: whether a transaction of a plugin's own is
// worth another attempt.
export { isRetryableConflict } from "./database/retryable-conflict";
