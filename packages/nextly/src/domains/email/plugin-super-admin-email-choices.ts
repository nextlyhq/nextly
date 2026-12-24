/**
 * The owners' choice, per plugin and event, to turn a plugin's email to them
 * off: kept in the site's meta store, one key per event turned off, so two
 * owners changing two events at once never undo each other. An event with no
 * key is on, which is the default.
 *
 * @module domains/email/plugin-super-admin-email-choices
 * @experimental
 */
import { createHash, randomUUID } from "node:crypto";

import type { MetaService } from "../meta/services/meta-service";

/** What begins every turned-off event's key. */
const TURNED_OFF_PREFIX = "plugin-super-admin-email-off:";

/**
 * The key for a plugin's event: a digest of the two, so a long plugin name
 * still fits the key column, and the plugin and event are kept in the value.
 */
export function turnedOffKey(plugin: string, event: string): string {
  return `${TURNED_OFF_PREFIX}${createHash("sha256")
    .update(`${plugin}\u241f${event}`, "utf8")
    .digest("hex")}`;
}

/**
 * Whether the owners turned `plugin`'s `event` off.
 *
 * @experimental
 */
export async function superAdminEmailTurnedOff(
  meta: Pick<MetaService, "getEntry">,
  plugin: string,
  event: string
): Promise<boolean> {
  return (await meta.getEntry(turnedOffKey(plugin, event))).present;
}

/**
 * Turn `plugin`'s `event` on or off, in `executor` (a transaction's Drizzle
 * handle) where given. Says whether this call changed it: decided by the
 * database, so of two owners making the same choice at once, exactly one is
 * told it changed.
 *
 * @experimental
 */
export async function setSuperAdminEmailEnabled(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "deleteIfEquals">,
  choice: { plugin: string; event: string; enabled: boolean },
  executor?: unknown
): Promise<boolean> {
  const key = turnedOffKey(choice.plugin, choice.event);
  if (choice.enabled) {
    // On: remove the key, and only the delete that matched it changed it.
    const entry = await meta.getEntry(key, executor);
    return entry.present
      ? meta.deleteIfEquals(key, entry.value, executor)
      : false;
  }
  // Off: write a key that is this call's own, and only the call whose key
  // landed changed it; any other found it off already.
  const mine = { plugin: choice.plugin, event: choice.event, by: randomUUID() };
  await meta.insertIfAbsent(key, mine, executor);
  const landed = await meta.getEntry<{ by?: unknown }>(key, executor, {
    lock: true,
  });
  return landed.present && landed.value?.by === mine.by;
}
