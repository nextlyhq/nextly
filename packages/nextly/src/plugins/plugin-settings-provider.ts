/**
 * Building one plugin's `ctx.settings`.
 *
 * Kept out of `plugin-context` so that module does not import the settings
 * domain, the schema barrel and the encryption helpers just to hand a plugin
 * an object it may never use.
 *
 * @module plugins/plugin-settings-provider
 * @since 1.0.0
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import { announcePluginSettingsChange } from "../domains/plugins/settings-activity";
import {
  PluginSettingsService,
  pluginSettingsSecrets,
} from "../domains/plugins/settings-service";
import { createPluginSettingsStore } from "../domains/plugins/settings-store";
import { NextlyError } from "../errors/nextly-error";
import { env } from "../lib/env";
import {
  assertNoOpenTransaction,
  type OpenTransactionProbe,
} from "../shared/lib/open-transaction";
import {
  afterCommit,
  type AfterCommitAdapter,
} from "../shared/lib/run-adapter-transaction";

import type { PluginDefinition, PluginSettingsApi } from "./plugin-context";

/**
 * The settings API for one plugin.
 *
 * Its secret paths come from the plugin's own manifest, which resolution has
 * already checked against the declared schema — so a path here is one the
 * schema really has, rather than a typo that would store a credential in plain
 * text without a word.
 */
export function createPluginSettings(
  plugin: PluginDefinition,
  db: unknown,
  dialect: SupportedDialect,
  /**
   * The database adapter. Its transaction runner carries the write on SQLite,
   * where Drizzle's own transaction cannot carry awaited work, and the change
   * is announced through its `afterCommit`. Lazily supplied so the context can
   * be built before the database is connected, exactly like the store; absent,
   * the write uses Drizzle's transaction and is announced at once.
   */
  adapter?: () => SettingsAdapter
): PluginSettingsApi {
  const schema = plugin.contributes?.settings;
  if (!schema) {
    throw NextlyError.internal({
      logContext: {
        reason: "plugin settings requested for a plugin that declares none",
        plugin: plugin.name,
      },
    });
  }

  // The store stays lazy, because a context can be built before the database
  // is connected.
  const service = () => settingsService(plugin, schema, db, dialect, adapter);

  return {
    get: () => service().get(),
    // A plugin's own write is announced like an operator's, so another plugin
    // in this process caching these values hears that they moved. The event
    // bus is in-process: other instances do not receive it. It has no request
    // actor, so it records no audit entry.
    // Refused inside an open transaction, before anything is read or written.
    // A setting is not written through the transaction's handle, so it cannot
    // be part of it alike everywhere: on PostgreSQL and MySQL it would commit
    // on a connection of its own and outlive a rollback, and on SQLite it
    // would join as a savepoint and be undone. The plugin writes the setting
    // after its transaction instead, as it does a one-time secret or a limit.
    // Outside one, the change is announced once the write has committed.
    set: async (patch, opts) => {
      if (adapter) assertNoOpenTransaction(adapter(), "ctx.settings.set");
      const changedKeys = await service().set(patch, opts);
      const announce = () =>
        announcePluginSettingsChange({ plugin: plugin.name, changedKeys });
      await (adapter ? afterCommit(adapter(), announce) : announce());
    },
  };
}

/**
 * Encrypt what one plugin's stored settings hold in plain text at a path its
 * manifest now calls secret, before the plugin starts.
 *
 * Through the same service `ctx.settings` uses, so the boot seals with
 * exactly the rules a read or a write would repair by.
 *
 * Every plugin is asked, whatever its manifest now declares. A past manifest
 * may have declared secrets, or settings at all, and what it encrypted stays
 * encrypted in the plugin's rows until a new value is written there. Sealed
 * under a secret since rotated, those values have to be sealed again under
 * the current one before the previous secret is retired, or a later version
 * that reads them again finds them unreadable. A plugin with no settings
 * schema is sealed against an empty one: the seal reads nothing but the rows'
 * envelopes, and a plugin that never stored a setting costs one read.
 */
export async function sealPluginSettings(
  plugin: PluginDefinition,
  db: unknown,
  dialect: SupportedDialect,
  adapter?: () => SettingsAdapter
): Promise<void> {
  const schema = plugin.contributes?.settings ?? NO_SETTINGS;
  await settingsService(plugin, schema, db, dialect, adapter).sealStored();
}

/** The settings schema of a plugin that declares none. */
const NO_SETTINGS = z.object({});

/**
 * One plugin's settings service, over the core-owned settings table.
 *
 * The dialect is PASSED, not read off the handle. What a plugin receives is
 * a restricted wrapper exposing four query methods and nothing else, so
 * `db.dialect` was always undefined and every install fell back to SQLite:
 * MySQL has no `onConflictDoUpdate` and failed the write outright, and
 * Postgres was handed SQLite's column encoders, which store a timestamp as
 * an integer.
 */
function settingsService(
  plugin: PluginDefinition,
  schema: NonNullable<NonNullable<PluginDefinition["contributes"]>["settings"]>,
  db: unknown,
  dialect: SupportedDialect,
  adapter: (() => SettingsAdapter) | undefined
): PluginSettingsService {
  return new PluginSettingsService({
    owner: plugin.name,
    schema,
    secretPaths: plugin.capabilities?.secrets ?? [],
    store: createPluginSettingsStore(
      db,
      dialect,
      // SQLite cannot use Drizzle's transaction (better-sqlite3 refuses an
      // async callback), so writes ride the adapter's manual BEGIN IMMEDIATE
      // runner; the store's handle shares the connection it opens.
      dialect === "sqlite" ? sqliteTransaction(adapter) : undefined
    ),
    secrets: () => pluginSettingsSecrets(env),
    // The handle the seal at start and the plugin's own service are both
    // built from, so they share one followed read of the rows.
    ...(typeof db === "object" && db !== null ? { followKey: db } : {}),
  });
}

/**
 * The adapter surface a plugin's settings write needs, including whether the
 * calling flow is inside an open transaction, where the write is refused.
 */
export interface SettingsAdapter
  extends AfterCommitAdapter,
    OpenTransactionProbe {
  transaction<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * The adapter's transaction runner, bound to it: an extracted `transaction`
 * would lose its receiver, and the SQLite adapter reads instance state before
 * it opens the transaction.
 */
function sqliteTransaction(
  adapter: (() => SettingsAdapter) | undefined
): (<T>(work: () => Promise<T>) => Promise<T>) | undefined {
  if (!adapter) return undefined;
  const resolved = adapter();
  return work => resolved.transaction(work);
}
