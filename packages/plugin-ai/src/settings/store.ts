import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { and, asc, desc, eq, like, lt } from "@nextlyhq/plugin-sdk/db";

import { settings } from "../schema/tables";

import {
  noticeKey,
  noticeOfKey,
  type OwedNotice,
  type OwedNoticeStore,
} from "./owed-notices";
import {
  generationKey,
  generationOf,
  type SeenSet,
  type SeenSetStore,
} from "./provider-changes";

/**
 * What every generation's key starts with. Matched as a prefix, never as a
 * range of keys: databases sort punctuation each their own way, so a range
 * that ends in it holds the keys on one and none of them on another. Past the
 * prefix, keys are digits of one width, which every database sorts alike.
 */
const GENERATIONS = "provider-set:%";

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
  const generations = like(table.key, GENERATIONS);
  return {
    latest: async () => {
      const row = await db
        .select(settings)
        .where(generations)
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
      const older = lt(table.key, generationKey(generation));
      // `and` of two conditions is never empty; the fallback only satisfies
      // its type.
      await db.delete(settings).where(and(generations, older) ?? older);
    },
  };
}

/** What every owed notice's key starts with, matched as `GENERATIONS` is. */
const NOTICES = "provider-notice:%";

/** What an owed notice's row holds; its generation and tries are its key's. */
type NoticeValue = Omit<OwedNotice, "generation" | "tries">;

/** Whether a stored value is an owed notice's. */
function isNoticeValue(value: unknown): value is NoticeValue {
  if (typeof value !== "object" || value === null) return false;
  const { triedAt, change, now } = value as Record<string, unknown>;
  const lists = change as Record<string, unknown> | null | undefined;
  return (
    typeof triedAt === "number" &&
    typeof lists === "object" &&
    lists !== null &&
    [lists.added, lists.readdressed, lists.removed].every(Array.isArray) &&
    isSeenSet(now)
  );
}

/**
 * The notices the site's owners are owed, kept as rows of the AI settings.
 * A try is taken by moving the row to its next key where it still has the one
 * it was read under: one update, which changes a row for one start alone.
 */
export function owedNoticeStore(db: PluginContext["db"]): OwedNoticeStore {
  const table = db.table(settings);
  const at = ({
    generation,
    tries,
  }: Pick<OwedNotice, "generation" | "tries">) =>
    eq(table.key, noticeKey(generation, tries));
  const valueOf = ({ triedAt, change, now }: OwedNotice): NoticeValue => ({
    triedAt,
    change,
    now,
  });
  return {
    all: async () => {
      const rows = await db
        .select(settings)
        .where(like(table.key, NOTICES))
        .orderBy(asc(table.key))
        .all();
      return rows.flatMap(row => {
        const named = noticeOfKey(row.key);
        return named === null || !isNoticeValue(row.value)
          ? []
          : [{ ...named, ...row.value }];
      });
    },
    owe: async notice => {
      await db.insert(settings, {
        key: noticeKey(notice.generation, notice.tries),
        value: valueOf(notice),
        updatedBy: null,
      });
    },
    take: async (notice, triedAt) => {
      const taken = { ...notice, tries: notice.tries + 1, triedAt };
      const moved = await db
        .update(settings, {
          key: noticeKey(taken.generation, taken.tries),
          value: valueOf(taken),
        })
        .where(at(notice));
      return moved > 0 ? taken : null;
    },
    settle: async notice => (await db.delete(settings).where(at(notice))) > 0,
    forget: async generation => {
      // Its key whatever its tries: the generation's, up to the tries' digits.
      const key = noticeKey(generation, 0).slice(0, -2);
      await db.delete(settings).where(like(table.key, `${key}%`));
    },
  };
}
