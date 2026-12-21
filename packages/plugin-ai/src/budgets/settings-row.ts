import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";

import { settings } from "../schema/tables";

/** The value saved in the AI settings under `key`, or undefined when none is. */
export async function readSetting(
  db: PluginContext["db"],
  key: string
): Promise<unknown> {
  const table = db.table(settings);
  const row = await db.select(settings).where(eq(table.key, key)).first();
  return row === null ? undefined : row.value;
}

/**
 * Saves `value` in the AI settings under `key`, replacing what was there, by
 * the person `updatedBy` names. The row is replaced when there is one, else
 * added; two first saves at once both find none, and the one whose insert
 * loses to the unique key replaces the row the other added, so neither fails.
 */
export async function writeSetting(
  db: PluginContext["db"],
  key: string,
  value: unknown,
  updatedBy: string | null
): Promise<void> {
  const table = db.table(settings);
  const replace = () =>
    db.update(settings, { value, updatedBy }).where(eq(table.key, key));
  if ((await replace()) > 0) return;
  try {
    await db.insert(settings, { key, value, updatedBy });
  } catch (insertFailed) {
    if ((await replace()) === 0) throw insertFailed;
  }
}
