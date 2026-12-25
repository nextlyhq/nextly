import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { and, asc, desc, eq, like, lt, or } from "@nextlyhq/plugin-sdk/db";

import { settings } from "../schema/tables";

import {
  newClaimId,
  noticeKey,
  noticeKeyPrefix,
  noticeOfKey,
  type NoticeName,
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
    claim: async (generation, set, owed) => {
      const claim = newClaimId();
      try {
        return await db.transaction(async tx => {
          // Looked for first, so a start that finds it taken ends in a commit:
          // on SQLite's one connection a rollback would also undo what
          // another flow wrote meanwhile. Elsewhere two starts can both pass
          // this, and the key's uniqueness decides.
          const taken = await tx
            .select(settings)
            .where(eq(table.key, generationKey(generation)))
            .first();
          if (taken !== null) return null;
          await tx.insert(settings, {
            key: generationKey(generation),
            value: set,
            updatedBy: null,
          });
          if (owed === undefined) return claim;
          const { change, at } = owed;
          await tx.insert(settings, {
            key: noticeKey({ generation, claim, tries: 0 }),
            value: { dueAt: at, change, now: set } satisfies NoticeValue,
            updatedBy: null,
          });
          return claim;
        });
      } catch (error) {
        // Another start added it first, under the settings' unique key: told
        // apart from any other failure by reading the key back, which works
        // on every database alike. Anything else is thrown, to be reported.
        const there = await db
          .select(settings)
          .where(eq(table.key, generationKey(generation)))
          .first();
        if (there !== null) return null;
        throw error;
      }
    },
    release: async (generation, claim) => {
      // This claim's notice alone, whatever its tries: a start that claimed
      // the generation before it was pruned may still owe one of its own.
      const notice = noticeKeyPrefix({ generation, claim });
      const its = eq(table.key, generationKey(generation));
      await db
        .delete(settings)
        .where(or(its, like(table.key, `${notice}%`)) ?? its);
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

/** What an owed notice's row holds; the rest of it is its key's. */
type NoticeValue = Omit<OwedNotice, keyof NoticeName>;

/** Whether a stored value is an owed notice's. */
function isNoticeValue(value: unknown): value is NoticeValue {
  if (typeof value !== "object" || value === null) return false;
  const { dueAt, change, now } = value as Record<string, unknown>;
  const lists = change as Record<string, unknown> | null | undefined;
  return (
    typeof dueAt === "number" &&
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
  const at = (notice: NoticeName) => eq(table.key, noticeKey(notice));
  const valueDue = (
    { change, now }: OwedNotice,
    dueAt: number
  ): NoticeValue => ({
    dueAt,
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
    take: async (notice, dueAt) => {
      const taken = { ...notice, tries: notice.tries + 1, dueAt };
      const moved = await db
        .update(settings, {
          key: noticeKey(taken),
          value: valueDue(notice, dueAt),
        })
        .where(at(notice));
      return moved > 0 ? taken : null;
    },
    postpone: async (notice, dueAt) => {
      await db
        .update(settings, { value: valueDue(notice, dueAt) })
        .where(at(notice));
    },
    settle: async notice => (await db.delete(settings).where(at(notice))) > 0,
  };
}
