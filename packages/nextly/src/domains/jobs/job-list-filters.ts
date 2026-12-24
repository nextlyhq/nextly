/**
 * Which rows the job queue's list reads ask the database for: the filters of the recent-jobs
 * read a monitor uses and of the paged read `nextly jobs list` uses, built here so the two agree
 * on what a Stuck job is. The reads themselves, their columns, order and limit, are the
 * repository's (`jobs-repository.ts`).
 *
 * @module domains/jobs/job-list-filters
 */
import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";

import type { JobState } from "../../schemas/jobs/types";

/** One condition of a where clause. */
type Condition = NonNullable<WhereClause["and"]>[number];

/**
 * A Stuck job: still queued with the mark set. A discarded Stuck job keeps its mark once
 * cancelled, and must not count: newer discarded rows would otherwise fill a window and push out
 * the jobs a reader asked for.
 */
const IS_STUCK: Condition = {
  and: [
    { column: "state", op: "=", value: "pending" },
    { column: "stuckSince", op: "IS NOT NULL" },
  ],
};

/** The conditions as a select's `where`, or none where there are none. */
function whereOf(conditions: Condition[]): { where?: WhereClause } {
  return conditions.length === 0 ? {} : { where: { and: conditions } };
}

/**
 * The recent-jobs read's filter: the states asked for (an empty list asks for no state filter),
 * Stuck jobs only or added to those states, and one job type.
 */
export function recentJobsFilter(input: {
  states?: readonly JobState[];
  slug?: string;
  stuck?: "only" | "also";
}): { where?: WhereClause } {
  const conditions: Condition[] = [];
  if (input.states !== undefined && input.states.length > 0) {
    const inStates: Condition = {
      column: "state",
      op: "IN",
      value: [...input.states],
    };
    conditions.push(
      input.stuck === "also" ? { or: [inStates, IS_STUCK] } : inStates
    );
  }
  if (input.stuck === "only") conditions.push(IS_STUCK);
  if (input.slug !== undefined) {
    conditions.push({ column: "slug", op: "=", value: input.slug });
  }
  return whereOf(conditions);
}

/**
 * The paged read's filter, or null where it asks for no job at all (an empty list of states):
 * the states asked for, Stuck jobs only, jobs running at an instant only, job types left out,
 * and only jobs queued before the last of the page before, by when each was queued and then its
 * ID.
 */
export function jobsPageFilter(input: {
  states?: readonly JobState[];
  stuck?: "only";
  runningAt?: Date;
  exceptSlugs?: readonly string[];
  before?: { createdAt: Date; id: string };
}): { where?: WhereClause } | null {
  const conditions: Condition[] = [];
  if (input.states !== undefined) {
    // No state asked for means no job, never every job.
    if (input.states.length === 0) return null;
    conditions.push({ column: "state", op: "IN", value: [...input.states] });
  }
  if (input.stuck === "only") conditions.push(IS_STUCK);
  // A job shows as running while its lease is live, in any stored state, or when it is stored
  // `running` (`jobDisplayStatus`). Every stored state can show as running, so the states alone
  // narrow nothing, and a page of running jobs read without this would read past every finished
  // job to find the few in flight.
  if (input.runningAt !== undefined) {
    conditions.push({
      or: [
        { column: "lockedUntil", op: ">", value: input.runningAt },
        { column: "state", op: "=", value: "running" },
      ],
    });
  }
  if (input.exceptSlugs !== undefined && input.exceptSlugs.length > 0) {
    conditions.push({
      column: "slug",
      op: "NOT IN",
      value: [...input.exceptSlugs],
    });
  }
  if (input.before !== undefined) {
    conditions.push({
      or: [
        { column: "createdAt", op: "<", value: input.before.createdAt },
        {
          and: [
            { column: "createdAt", op: "=", value: input.before.createdAt },
            { column: "id", op: "<", value: input.before.id },
          ],
        },
      ],
    });
  }
  return whereOf(conditions);
}
