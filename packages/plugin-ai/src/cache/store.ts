import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { asc, eq, inArray, isNotNull, lt } from "@nextlyhq/plugin-sdk/db";

import { allOf } from "../ledger/totals";
import { cache } from "../schema/tables";

type Db = PluginContext["db"];

/**
 * The most bytes a kept answer may take, as JSON. An answer is a short text
 * or a small object (alt text, a title, a description, one translated
 * segment); 64 KiB is about the most text a model writes in one answer
 * (some 16,000 tokens), so only an unusual answer is left out, and the
 * table, and every backup that carries it, stays small.
 */
export const KEPT_ANSWER_MAX_BYTES: number = 64 * 1024;

/** A kept answer as the table holds it: inside an object, so any JSON value fits. */
interface Stored {
  readonly answer: unknown;
}

function isStored(value: unknown): value is Stored {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.prototype.hasOwnProperty.call(value, "answer")
  );
}

/** One answer to keep, under its key, for its task. */
export interface AnswerToKeep {
  readonly key: string;
  readonly owner: string;
  readonly name: string;
  readonly answer: unknown;
}

/** How many bytes `answer` takes as JSON; null when it can't be written as JSON. */
export function answerBytes(answer: unknown): number | null {
  const text = JSON.stringify({ answer });
  return typeof text === "string" ? Buffer.byteLength(text, "utf8") : null;
}

/**
 * The answer kept under `key`, marked as used at `now`, or undefined when
 * none is. A row whose output isn't one this store wrote is no answer.
 */
export async function findKept(
  db: Db,
  key: string,
  now: Date
): Promise<{ readonly answer: unknown } | undefined> {
  const columns = db.table(cache);
  const row = await db.select(cache).where(eq(columns.cacheKey, key)).first();
  if (row === null || !isStored(row.output)) return undefined;
  await db
    .update(cache, { lastUsedAt: now, updatedAt: now })
    .where(eq(columns.cacheKey, key));
  return { answer: row.output.answer };
}

/**
 * Keeps `kept` under its key at `now`: the row there replaced, or one added.
 * Read first rather than inserted and caught, since an update that changes
 * nothing counts no rows on MySQL; two keeps of one key at once both find
 * none, and the one whose insert loses to the unique key replaces the row
 * the other added.
 */
export async function keepAnswer(
  db: Db,
  kept: AnswerToKeep,
  now: Date
): Promise<void> {
  const columns = db.table(cache);
  const output: Stored = { answer: kept.answer };
  const replace = () =>
    db
      .update(cache, { output, lastUsedAt: now, updatedAt: now })
      .where(eq(columns.cacheKey, kept.key));
  const held = await db
    .select(cache)
    .where(eq(columns.cacheKey, kept.key))
    .first();
  if (held !== null) {
    await replace();
    return;
  }
  try {
    await db.insert(cache, {
      cacheKey: kept.key,
      taskOwner: kept.owner,
      taskName: kept.name,
      output,
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  } catch (insertFailed) {
    const raced = await db
      .select(cache)
      .where(eq(columns.cacheKey, kept.key))
      .first();
    if (raced === null) throw insertFailed;
    await replace();
  }
}

/** Drops the answer kept under `key`, if there is one. */
export async function forgetKey(db: Db, key: string): Promise<void> {
  await db.delete(cache).where(eq(db.table(cache).cacheKey, key));
}

/** Drops every answer kept for the task `owner`/`name`; answers how many. */
export function clearTask(
  db: Db,
  owner: string,
  name: string
): Promise<number> {
  const columns = db.table(cache);
  return db
    .delete(cache)
    .where(allOf(eq(columns.taskOwner, owner), eq(columns.taskName, name)));
}

/** Drops every kept answer; answers how many. */
export function clearSite(db: Db): Promise<number> {
  return db.delete(cache).where(isNotNull(db.table(cache).id));
}

/**
 * Drops at most `limit` answers last used before `before`, the longest
 * unused first; answers how many.
 */
export async function removeUnused(
  db: Db,
  before: Date,
  limit: number
): Promise<number> {
  const columns = db.table(cache);
  const rows = await db
    .select(cache)
    .where(lt(columns.lastUsedAt, before))
    .orderBy(asc(columns.lastUsedAt))
    .limit(limit)
    .all();
  if (rows.length === 0) return 0;
  return db.delete(cache).where(
    inArray(
      columns.id,
      rows.map(row => row.id)
    )
  );
}
