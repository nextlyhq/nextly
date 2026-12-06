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
import { and, eq, isNotNull, like, type Column } from "drizzle-orm";

import { jobsTables } from "../../schemas/jobs";

import { erasedPersonActions } from "./job-person-action-record";

/** The transaction surface the erasure needs: a select and an update. */
export interface JobActionsErasureDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): Promise<Array<Record<string, unknown>>>;
    };
  };
  update(table: unknown): {
    set(data: Record<string, unknown>): {
      where(condition: unknown): Promise<unknown>;
    };
  };
}

/**
 * Erase the person `userId` from every job's person actions, in `tx`. Reads
 * only the jobs whose actions could name them (a coarse text match on their
 * id as the stored JSON spells it), then parses each and rewrites the ones
 * that do. How many jobs were rewritten.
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
  const candidates = await tx
    .select({ id: jobs.id, personActions: jobs.personActions })
    .from(jobs)
    .where(
      and(
        isNotNull(jobs.personActions),
        like(jobs.personActions, `%${JSON.stringify(userId)}%`)
      )
    );
  let rewritten = 0;
  for (const row of candidates) {
    const stored =
      typeof row.personActions === "string" ? row.personActions : null;
    const erased = erasedPersonActions(stored, userId);
    if (erased === null) continue;
    await tx
      .update(jobs)
      .set({ personActions: erased })
      .where(eq(jobs.id, String(row.id)));
    rewritten += 1;
  }
  return rewritten;
}
