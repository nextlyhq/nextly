/**
 * A plugin settings store whose reads a production process follows.
 *
 * Every settings service reads a plugin's rows through `store.read`, the seal
 * at start included, so without this each `ctx.settings.get()` read the table
 * again. In production the rows are followed, as the general settings are
 * (`followValue`):
 * - read at most once every {@link PLUGIN_SETTINGS_READ_INTERVAL_MS} by this
 *   process, on use and never on a timer, the read shared by every caller in
 *   the interval;
 * - read again at once after a write through any store of this process
 *   (`markFollowedChanged`, a repair write included);
 * - kept by the database handle the store was made from, so the seal at start
 *   and the plugin's own service share one read.
 *
 * A save another copy of the app makes is read within the interval. A write
 * still decides from the rows `mutate` reads inside its own transaction, never
 * from a followed read. A development process reads on every call, as before.
 *
 * @module domains/plugins/followed-settings-store
 */
import { isProductionStart } from "../../init/production-start";
import {
  followValue,
  followedState,
  markFollowedChanged,
  type FollowedState,
} from "../../shared/lib/followed-value";

import type { PluginSettingRow, PluginSettingsStore } from "./settings-service";

/**
 * How long this process reuses one read of a plugin's stored settings in
 * production, the bound on how long a save another copy of the app made goes
 * unseen. The general settings' bound (`GENERAL_SETTINGS_READ_INTERVAL_MS`),
 * since both are values every copy reads and this one follows.
 */
const PLUGIN_SETTINGS_READ_INTERVAL_MS = 2000;

/** One plugin's followed stored rows, by owner, shared by every store of this process. */
function followedSettingsOf(owner: string): FollowedState<PluginSettingRow[]> {
  return followedState<PluginSettingRow[]>(`nextly_plugin_settings:${owner}`);
}

/**
 * `store`, its reads followed in production by `database`: the handle the
 * store was made from, which every store of one database shares.
 */
export function followedSettingsStore(
  store: PluginSettingsStore,
  database: object
): PluginSettingsStore {
  return {
    async read(owner) {
      if (!isProductionStart()) return store.read(owner);
      const rows = await followValue(
        followedSettingsOf(owner),
        database,
        () => store.read(owner),
        { intervalMs: PLUGIN_SETTINGS_READ_INTERVAL_MS }
      );
      return rows ?? [];
    },
    async mutate(...args) {
      try {
        await store.mutate(...args);
      } finally {
        // Marked whether the write committed or not: a write that failed part
        // way may still have changed a row on a dialect whose statements commit
        // as they run, and a read again costs one statement.
        markFollowedChanged(followedSettingsOf(args[0]));
      }
    },
  };
}
