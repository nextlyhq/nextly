import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { asc, eq, gt, inArray, isNotNull, lt } from "@nextlyhq/plugin-sdk/db";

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

/**
 * How many bytes `answer` takes as JSON, as the table would hold it. Throws
 * where it can't be written as JSON at all (nested too deep, or holding a
 * value JSON has no form for), which the caller handles as its own case.
 */
export function answerBytes(answer: unknown): number {
  return Buffer.byteLength(JSON.stringify({ answer }), "utf8");
}

/** A kept answer as found: the answer, and the row's output as it was read. */
export interface FoundAnswer {
  readonly answer: unknown;
  /** What the row held when it was read, so a later drop can tell it was replaced. */
  readonly stored: unknown;
}

/**
 * The answer kept under `key`, marked as used at `now`, or undefined when
 * none is. A row whose output isn't one this store wrote is no answer.
 */
export async function findKept(
  db: Db,
  key: string,
  now: Date,
  /**
   * Whether the find counts as a use, moving the entry's last use to `now`.
   * A probe only asks whether an answer is kept, uses none, and so writes
   * nothing.
   */
  use: "use" | "peek" = "use"
): Promise<FoundAnswer | undefined> {
  const columns = db.table(cache);
  const row = await db.select(cache).where(eq(columns.cacheKey, key)).first();
  if (row === null || !isStored(row.output)) return undefined;
  if (use === "use") {
    await db
      .update(cache, { lastUsedAt: now, updatedAt: now })
      .where(eq(columns.cacheKey, key));
  }
  return { answer: row.output.answer, stored: row.output };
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

/**
 * Drops the answer kept under `key`, but only while the row still holds what
 * was read (`stored`, as {@link findKept} gave it): a run that kept a new
 * answer under the key since, a fresh one, keeps its answer. Read and dropped
 * in one transaction, the row locked where the database locks rows, and
 * compared as this database gives the output back both times.
 */
export async function forgetIfUnchanged(
  db: Db,
  key: string,
  stored: unknown
): Promise<void> {
  await db.transaction(async tx => {
    const columns = tx.table(cache);
    const row = await tx
      .select(cache)
      .where(eq(columns.cacheKey, key))
      .lock("update")
      .first();
    if (row === null) return;
    if (JSON.stringify(row.output) !== JSON.stringify(stored)) return;
    await tx.delete(cache).where(eq(columns.cacheKey, key));
  });
}

/** How many kept answers {@link clearTask} reads and drops at a time. */
const CLEAR_PAGE = 500;

/**
 * Drops every answer kept for the task `owner`/`name`; answers how many.
 *
 * The database only narrows the rows: its comparison may ignore case and
 * accents (MySQL's default collation), which would take `Summarize`'s
 * answers for `summarize`'s. So each page of candidates is matched exactly in
 * code, as the ledger matches a task, and only those rows are dropped, by id.
 */
export async function clearTask(
  db: Db,
  owner: string,
  name: string
): Promise<number> {
  const columns = db.table(cache);
  const named = allOf(eq(columns.taskOwner, owner), eq(columns.taskName, name));
  let removed = 0;
  for (let after: string | null = null; ; ) {
    const page = await db
      .select(cache)
      .where(after === null ? named : allOf(named, gt(columns.id, after)))
      .orderBy(asc(columns.id))
      .limit(CLEAR_PAGE)
      .all();
    const exact = page
      .filter(row => row.taskOwner === owner && row.taskName === name)
      .map(row => row.id);
    if (exact.length > 0) {
      removed += await db.delete(cache).where(inArray(columns.id, exact));
    }
    if (page.length < CLEAR_PAGE) return removed;
    after = page[page.length - 1]?.id ?? null;
  }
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
  // Still unused when dropped: an answer a run used, or a fresh run replaced,
  // since the select has a later last use and stays.
  return db.delete(cache).where(
    allOf(
      inArray(
        columns.id,
        rows.map(row => row.id)
      ),
      lt(columns.lastUsedAt, before)
    )
  );
}
