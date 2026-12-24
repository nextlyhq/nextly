/**
 * Type-level test of `applyPluginMigrations` and the harness's
 * `pluginMigrations` option as `@nextlyhq/plugin-sdk/testing` re-exports them:
 * a plugin's test hands the helper the instance it started, the plugin, and
 * where to stop, and gets back the modules applied. Checked by `tsc --noEmit`
 * (check-types).
 *
 * @experimental Both are experimental until a second plugin has used them;
 *   this pins their shape as it stands.
 */
import type { PluginDefinition } from "@nextlyhq/plugin-sdk";
import { expectTypeOf } from "vitest";

import {
  applyPluginMigrations,
  type AppliedPluginMigrations,
  type ApplyPluginMigrationsOptions,
  type CreateTestNextlyOptions,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";

// Handed a started instance and the plugin, with an optional stopping point.
expectTypeOf(applyPluginMigrations).toBeCallableWith(
  {} as TestNextly,
  {} as PluginDefinition
);
expectTypeOf(applyPluginMigrations).toBeCallableWith(
  {} as TestNextly,
  {} as PluginDefinition,
  { through: "20261224_061727_273_create_books" }
);
expectTypeOf<ApplyPluginMigrationsOptions["through"]>().toEqualTypeOf<
  string | undefined
>();

// It answers the modules it recorded as applied, by ledger name.
expectTypeOf(applyPluginMigrations).returns.toEqualTypeOf<
  Promise<AppliedPluginMigrations>
>();
expectTypeOf<AppliedPluginMigrations["applied"]>().toEqualTypeOf<
  readonly string[]
>();

// The harness lays the database down first where asked: all modules, or up
// to a named one per plugin.
expectTypeOf<CreateTestNextlyOptions["pluginMigrations"]>().toEqualTypeOf<
  true | { through?: Readonly<Record<string, string>> } | undefined
>();
