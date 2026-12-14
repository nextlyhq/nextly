import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";

import { settings } from "../schema/tables";

import { NEVER_SEND_LIST, type NeverSendField } from "./never-send";

/** The settings row the never-send list is saved under. */
const SETTING_KEY = "never-send";

/** The owner's never-send list, saved in the AI settings. */
export interface NeverSendStore {
  /** The saved list; empty when none was saved. Refuses one it can't read. */
  read(): Promise<NeverSendField[]>;
  /** Replaces the list, refusing one that isn't a list of fields. */
  save(list: unknown, actorUserId: string | null): Promise<NeverSendField[]>;
}

/** The never-send store over the package's `ai__settings` table. */
export function createNeverSendStore(db: PluginContext["db"]): NeverSendStore {
  const table = db.table(settings);
  return {
    read: async () => {
      const row = await db
        .select(settings)
        .where(eq(table.key, SETTING_KEY))
        .first();
      if (row === null) return [];
      const parsed = NEVER_SEND_LIST.safeParse(row.value);
      // A list that no longer parses (edited by hand) can't say what to hold
      // back, so a run is refused rather than sending as if it were empty.
      if (!parsed.success) {
        throw NextlyError.serviceUnavailable({
          publicMessage:
            "The AI settings' never-send list can't be read, so nothing was sent to a model. Save the list again in the AI settings.",
          logContext: { reason: "ai-never-send-unreadable" },
        });
      }
      return parsed.data;
    },

    save: async (list, actorUserId) => {
      const parsed = NEVER_SEND_LIST.safeParse(list);
      if (!parsed.success) {
        throw NextlyError.invalidInput({
          message:
            'Send the never-send list as { "fields": [{ "collection": "...", "field": "..." }] }, at most 500 fields.',
          logContext: { reason: "ai-never-send-invalid" },
        });
      }
      const value = parsed.data;
      // The row is replaced when there is one, else added; two first saves
      // at once both find none, and the one whose insert loses to the unique
      // key replaces the row the other added, so neither request fails.
      const replace = () =>
        db
          .update(settings, { value, updatedBy: actorUserId })
          .where(eq(table.key, SETTING_KEY));
      if ((await replace()) === 0) {
        try {
          await db.insert(settings, {
            key: SETTING_KEY,
            value,
            updatedBy: actorUserId,
          });
        } catch (insertFailed) {
          if ((await replace()) === 0) throw insertFailed;
        }
      }
      return value;
    },
  };
}
