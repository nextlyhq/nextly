import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";

import { settings } from "../schema/tables";

import { NEVER_SEND_LIST, type NeverSendField } from "./never-send";
import type { CollectionFacts } from "./site";

/** The settings row the never-send list is saved under. */
export const NEVER_SEND_KEY = "never-send";

/** The owner's never-send list, saved in the AI settings. */
export interface NeverSendStore {
  /** The saved list; empty when none was saved. Refuses one it can't read. */
  read(): Promise<NeverSendField[]>;
  /**
   * Replaces the list, refusing one that isn't a list of fields, or that
   * names a collection, or a collection's top-level field, the site doesn't
   * have: a misspelt entry would hold nothing back and look as if it did.
   */
  save(
    list: unknown,
    actorUserId: string | null,
    collectionFacts: (collection: string) => Promise<CollectionFacts>
  ): Promise<NeverSendField[]>;
}

/**
 * Refuses an entry naming a collection or Single, or a top-level field of
 * it, the site doesn't have. A field inside a group, a component or a block is checked by
 * its top-level field only, which is where the site lists fields; a
 * collection whose fields the site doesn't list (people's accounts) is
 * checked by name alone.
 */
async function checkExists(
  entry: NeverSendField,
  collectionFacts: (collection: string) => Promise<CollectionFacts>
): Promise<void> {
  // Matched whatever its case, as a run matches it: slugs are lower case.
  const facts = await collectionFacts(entry.collection.toLowerCase());
  if (facts.kind === "none") {
    throw NextlyError.invalidInput({
      message: `The site has no collection or Single "${entry.collection}", so nothing in it can be held back. Check its name.`,
      logContext: { reason: "ai-never-send-collection-unknown" },
    });
  }
  const top = entry.field.split(".")[0]?.toLowerCase() ?? "";
  if (facts.fieldNames !== null && !facts.fieldNames.has(top)) {
    throw NextlyError.invalidInput({
      message: `"${entry.collection}" has no field "${entry.field.split(".")[0] ?? ""}", so nothing would be held back. Check the field's name.`,
      logContext: { reason: "ai-never-send-field-unknown" },
    });
  }
}

/** The never-send store over the package's `ai__settings` table. */
export function createNeverSendStore(db: PluginContext["db"]): NeverSendStore {
  const table = db.table(settings);
  return {
    read: async () => {
      const row = await db
        .select(settings)
        .where(eq(table.key, NEVER_SEND_KEY))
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

    save: async (list, actorUserId, collectionFacts) => {
      const parsed = NEVER_SEND_LIST.safeParse(list);
      if (!parsed.success) {
        throw NextlyError.invalidInput({
          message:
            'Send the never-send list as { "fields": [{ "collection": "...", "field": "..." }] }, at most 500 fields, each field a name or a dotted path such as "profile.phone".',
          logContext: { reason: "ai-never-send-invalid" },
        });
      }
      const value = parsed.data;
      for (const entry of value) await checkExists(entry, collectionFacts);
      // The row is replaced when there is one, else added; two first saves
      // at once both find none, and the one whose insert loses to the unique
      // key replaces the row the other added, so neither request fails.
      const replace = () =>
        db
          .update(settings, { value, updatedBy: actorUserId })
          .where(eq(table.key, NEVER_SEND_KEY));
      if ((await replace()) === 0) {
        try {
          await db.insert(settings, {
            key: NEVER_SEND_KEY,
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
