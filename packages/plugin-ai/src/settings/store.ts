import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { and, desc, eq, gte, lt } from "@nextlyhq/plugin-sdk/db";

import { settings } from "../schema/tables";

import {
  generationKey,
  generationOf,
  type SeenSet,
  type SeenSetStore,
} from "./provider-changes";

/** The keys of every generation lie between these two, as text sorts. */
const FIRST = generationKey(0);
const PAST_LAST = "provider-set;";

/** Whether a stored value is a seen set. */
function isSeenSet(value: unknown): value is SeenSet {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { providers?: unknown }).providers)
  );
}

/**
 * The generations of providers the site's starts saw, kept as rows of the AI
 * settings. A claim is an insert, which the settings' unique key lets only
 * one start make for a generation; a failed insert whose key is there reads
 * as another start having made it, so a start never records a change it
 * didn't claim, and any other failure is thrown.
 */
export function seenSetStore(db: PluginContext["db"]): SeenSetStore {
  const table = db.table(settings);
  // The generations' keys from the first up to `end`, not including it. `and`
  // of two conditions is never empty; the fallback only satisfies its type.
  const keysBefore = (end: string) => {
    const from = gte(table.key, FIRST);
    return and(from, lt(table.key, end)) ?? from;
  };
  const inRange = keysBefore(PAST_LAST);
  return {
    latest: async () => {
      const row = await db
        .select(settings)
        .where(inRange)
        .orderBy(desc(table.key))
        .first();
      if (row === null) return null;
      const generation = generationOf(row.key);
      if (generation === null || !isSeenSet(row.value)) return null;
      return { generation, set: row.value };
    },
    claim: async (generation, set) => {
      try {
        await db.insert(settings, {
          key: generationKey(generation),
          value: set,
          updatedBy: null,
        });
        return true;
      } catch (error) {
        // Another start added it first, under the settings' unique key: told
        // apart from any other failure by reading the key back, which works
        // on every database alike. Anything else is thrown, to be reported.
        const there = await db
          .select(settings)
          .where(eq(table.key, generationKey(generation)))
          .first();
        if (there !== null) return false;
        throw error;
      }
    },
    release: async generation => {
      await db.delete(settings).where(eq(table.key, generationKey(generation)));
    },
    prune: async generation => {
      await db.delete(settings).where(keysBefore(generationKey(generation)));
    },
  };
}
