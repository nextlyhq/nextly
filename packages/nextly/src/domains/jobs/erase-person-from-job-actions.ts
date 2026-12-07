/**
 * Erasing a deleted person from the background jobs they retried or
 * cancelled.
 *
 * A job keeps who acted on it (`person_actions`) for its screen. When a
 * person's account is deleted, each entry naming them loses their id and
 * name and is marked erased; the action, its time and its kind stay, so the
 * job's history still says that it was retried or cancelled, and when. An API
 * key's entries are a key's, not a person's, and stay as they are.
 *
 * Called by the user deletion, inside its transaction, so the erasure stands
 * or falls with the deletion.
 *
 * @module domains/jobs/erase-person-from-job-actions
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { and, eq, isNotNull, isNull, like, type Column } from "drizzle-orm";

import { NextlyError } from "../../errors";
import { jobsTables } from "../../schemas/jobs";

import { erasedPersonActions } from "./job-person-action-record";

/** A select as the transaction builds one; `for` exists where locks do. */
interface ErasureSelect extends PromiseLike<Array<Record<string, unknown>>> {
  for?: (strength: "update") => PromiseLike<Array<Record<string, unknown>>>;
}

/** The transaction surface the erasure needs: a select and an update. */
export interface JobActionsErasureDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): ErasureSelect;
    };
  };
  update(table: unknown): {
    set(data: Record<string, unknown>): {
      where(condition: unknown): PromiseLike<unknown>;
    };
  };
}

/** How often one job's rewrite is tried again when its list keeps changing. */
const ERASURE_ATTEMPTS = 3;

/**
 * Erase the person `userId` from every job's person actions, in `tx`. Reads
 * only the jobs whose actions could name them (a coarse text match on their
 * id as the stored JSON spells it), then parses each and rewrites the ones
 * that do. How many jobs were rewritten.
 *
 * Each rewrite is a compare-and-set on the list it parsed, as a person's
 * Retry or Cancel is: a person acting on the job between the read and the
 * write changes the list, the write then matches nothing, and the list is
 * read again (a locking read where the database has one, so it sees what was
 * committed meanwhile) and erased anew, a few times at most. Everything runs
 * on `tx`; nothing opens another connection.
 */
export async function erasePersonFromJobActions(
  tx: JobActionsErasureDb,
  userId: string,
  dialect: SupportedDialect
): Promise<number> {
  const jobs = jobsTables(dialect).nextlyJobs as unknown as {
    id: Column;
    personActions: Column;
  };
  // The id as the stored JSON writes it, quotes included. A wildcard inside
  // an id only widens the match, and each row is parsed below, so a row that
  // only looks like it names them is left unchanged.
  const query = tx
    .select({ id: jobs.id, personActions: jobs.personActions })
    .from(jobs)
    .where(
      and(
        isNotNull(jobs.personActions),
        like(jobs.personActions, `%${JSON.stringify(userId)}%`)
      )
    );
  // A locking read where the database has one: the deletion's transaction
  // may already have read something, and on MySQL a plain read then sees
  // that moment's snapshot, missing a person's first action committed since.
  // A locking read sees what is committed. On MySQL it locks the rows it
  // scans until the deletion commits, so runners writing a job wait for it.
  const candidates = await (query.for === undefined
    ? query
    : query.for("update"));
  let rewritten = 0;
  for (const row of candidates) {
    if (await eraseFromJob(tx, jobs, String(row.id), textOf(row), userId)) {
      rewritten += 1;
    }
  }
  return rewritten;
}

/** A row's person actions as stored text, or `null`. */
function textOf(row: Record<string, unknown> | undefined): string | null {
  return typeof row?.personActions === "string" ? row.personActions : null;
}

/**
 * Erase the person from one job's list, read as `read`: written only while
 * the list is still that text, and read again when it is not. Whether the
 * job's list now names them no longer and was rewritten.
 */
async function eraseFromJob(
  tx: JobActionsErasureDb,
  jobs: { id: Column; personActions: Column },
  jobId: string,
  read: string | null,
  userId: string
): Promise<boolean> {
  let current = read;
  for (let attempt = 0; attempt < ERASURE_ATTEMPTS; attempt += 1) {
    const erased = erasedPersonActions(current, userId);
    if (erased === null) return false;
    await tx
      .update(jobs)
      .set({ personActions: erased })
      .where(
        and(
          eq(jobs.id, jobId),
          current === null
            ? isNull(jobs.personActions)
            : eq(jobs.personActions, current)
        )
      );
    // Whether the write landed is read back rather than counted, since each
    // dialect reports affected rows its own way: the list is now what was
    // written, or someone changed it first.
    const now = textOf((await lockingRead(tx, jobs, jobId))[0]);
    if (now === erased) return true;
    current = now;
  }
  throw NextlyError.conflict({
    reason: "state",
    logContext: { jobId, reason: "job-actions-changed-during-erasure" },
  });
}

/**
 * One job's list, read with a row lock where the database has one: inside
 * the deletion's transaction a plain read on MySQL sees the transaction's
 * snapshot, not a person's action committed since, and a locking read sees
 * it. SQLite has no row locks, and its transaction sees every write anyway.
 */
async function lockingRead(
  tx: JobActionsErasureDb,
  jobs: { id: Column; personActions: Column },
  jobId: string
): Promise<Array<Record<string, unknown>>> {
  const query = tx
    .select({ personActions: jobs.personActions })
    .from(jobs)
    .where(eq(jobs.id, jobId));
  return query.for === undefined ? query : query.for("update");
}
