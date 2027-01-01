/**
 * Remove audit rows that have aged past their window.
 *
 * Two tables, pruned independently: content activity is written on every
 * mutation and is the one that actually grows, while auth events are written
 * per sign-in and are kept longer because the questions asked of them are asked
 * later. Agents' reads are rows of the first with a shorter window of their
 * own, so they are pruned after it, by that window.
 *
 * Batched, and that is not a detail. Neither table has ever been pruned, so the
 * first pass on an existing install faces every row ever written, and this runs
 * off a user's content write. An unbounded `DELETE` there takes a long lock on
 * the largest table at the worst moment.
 *
 * Absorbs its own failures. Retention is housekeeping offered by a write path,
 * and a write that succeeded must not report failure because pruning could not
 * run.
 *
 * @module domains/audit/prune
 * @since 1.0.0
 */

import type {
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";

import type { Logger } from "../../shared/types";

import { AGENT_READ_ROWS } from "./agent-read-rows";
import {
  agentReadsMaxAgeMs,
  AUDIT_PRUNE_BATCH_SIZE,
  type ResolvedAuditRetentionConfig,
} from "./retention-config";

const ACTIVITY_TABLE = "activity_log";
const AUTH_TABLE = "audit_log";

/** The slice of the adapter a prune needs, so tests can supply a double. */
export interface AuditPruneAdapter {
  select<T = unknown>(
    table: string,
    options?: {
      where?: { and: (WhereCondition | WhereClause)[] };
      orderBy?: { column: string; direction: "asc" | "desc" }[];
      limit?: number;
      columns?: string[];
    }
  ): Promise<T[]>;
  delete(table: string, where: { and: WhereCondition[] }): Promise<number>;
}

export interface AuditPruneDeps {
  adapter: AuditPruneAdapter;
  /** Injectable so tests can pin the cutoff instead of sleeping. */
  now?: () => Date;
  /**
   * Stop between batches once this passes.
   *
   * A budget bounds the WORK a pass does; this bounds the TIME it takes, and
   * only the second is what a serverless invocation is killed for. Checked
   * between batches so a pass started with little left does that little and
   * stops, rather than either overrunning or being skipped entirely.
   */
  deadline?: Date;
  logger?: Logger;
}

export interface AuditPruneResult {
  /** Rows of `activity_log`, agents' reads among them. */
  activity: number;
  auth: number;
}

/**
 * Delete rows older than `cutoff`, a batch at a time: every row of `table`, or
 * only those `rows` names.
 *
 * Reads ids and deletes by id rather than issuing one ranged DELETE: it bounds
 * each statement, and it keeps the read on an index that ends in `created_at`
 * (the plain one, or the one on `action` for agents' reads) while the write
 * touches a known set of primary keys.
 *
 * No offset cursor is needed, unlike the webhook prune — nothing here is ever
 * skipped, so deleted rows leave the table and the next read starts at the
 * oldest remaining row by itself.
 */
async function pruneTable(
  deps: AuditPruneDeps,
  table: string,
  cutoff: Date,
  budget: { batchesLeft: number },
  rows?: WhereClause
): Promise<number> {
  let deleted = 0;

  const clock = deps.now ?? (() => new Date());
  while (budget.batchesLeft > 0) {
    if (deps.deadline && clock() >= deps.deadline) return deleted;

    const candidates = await deps.adapter.select<{ id: string }>(table, {
      where: {
        and: [
          { column: "createdAt", op: "<", value: cutoff },
          ...(rows ? [rows] : []),
        ],
      },
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: AUDIT_PRUNE_BATCH_SIZE,
      columns: ["id"],
    });

    // The steady state is "nothing to prune", which costs one index probe and
    // takes no write lock.
    if (candidates.length === 0) return deleted;

    budget.batchesLeft -= 1;
    const removed = await deps.adapter.delete(table, {
      and: [{ column: "id", op: "IN", value: candidates.map(row => row.id) }],
    });
    deleted += removed;

    // Nothing deleted: another instance took these rows, or the database keeps
    // them longer than the site does (a delete policy, which answers without an
    // error). The next read would find the same ones, so the pass ends here.
    if (removed === 0) return deleted;
    // A short read means nothing older remains; a full one may have more.
    if (candidates.length < AUDIT_PRUNE_BATCH_SIZE) return deleted;
  }

  return deleted;
}

/**
 * Delete agents' reads past their own window (`agentReadsMaxAgeMs`), once the
 * activity log's pass is over: rows past both windows are then deleted by that
 * one, never by two deletes at the same moment. Where the two windows are the
 * same, that pass has covered these rows and this one does nothing.
 */
async function pruneAgentReads(
  deps: AuditPruneDeps,
  policy: ResolvedAuditRetentionConfig,
  now: Date,
  budget: { batchesLeft: number }
): Promise<number> {
  const maxAge = agentReadsMaxAgeMs(policy);
  if (maxAge === false || maxAge === policy.activityMaxAgeMs) return 0;
  return pruneTable(
    deps,
    ACTIVITY_TABLE,
    new Date(now.getTime() - maxAge),
    budget,
    AGENT_READ_ROWS
  );
}

/**
 * Run one retention pass over both audit trails.
 *
 * Each trail gets its OWN budget rather than a shared one. Sharing starves the
 * smaller trail permanently: the write paths offer a two-batch pass, activity
 * ages far faster than auth, and an install retiring a batch-worth of activity
 * per interval would consume the whole allowance before the auth trail was
 * reached — every time, so `audit_log` would never be pruned at all while
 * appearing to be configured. The first pass after an upgrade makes this worse,
 * since the activity backlog is the entire history. Agents' reads, the most
 * numerous rows, have a budget apart from the rest of the activity log's for
 * the same reason.
 *
 * A pass is therefore bounded per trail rather than overall, which is the
 * bound that matters: what must stay small is the work any single write waits
 * on, and each trail's own cap already ensures that.
 */
export async function pruneAuditData(
  deps: AuditPruneDeps,
  policy: ResolvedAuditRetentionConfig,
  maxBatches?: number
): Promise<AuditPruneResult> {
  const now = (deps.now ?? (() => new Date()))();
  const perTrail = maxBatches ?? policy.maxBatchesPerRun;
  const result: AuditPruneResult = { activity: 0, auth: 0 };

  if (policy.activityMaxAgeMs !== false) {
    result.activity = await pruneTable(
      deps,
      ACTIVITY_TABLE,
      new Date(now.getTime() - policy.activityMaxAgeMs),
      { batchesLeft: perTrail }
    );
    result.activity += await pruneAgentReads(deps, policy, now, {
      batchesLeft: perTrail,
    });
  }

  if (policy.authMaxAgeMs !== false) {
    result.auth = await pruneTable(
      deps,
      AUTH_TABLE,
      new Date(now.getTime() - policy.authMaxAgeMs),
      { batchesLeft: perTrail }
    );
  }

  return result;
}

/**
 * {@link pruneAuditData}, with failures absorbed and reported.
 *
 * A missing table is the ordinary case on an older database rather than an
 * error: `audit_log` is absent from some bootstrap paths, and a pass that
 * cannot find it should leave the other table's pruning alone.
 */
/**
 * One trail's pass, with its own failure absorbed and reported. Agents' reads
 * are a trail of their own here: a database that refuses to delete them yet
 * must not stop the rest of the activity log from being pruned.
 */
async function pruneTrailSafely(
  deps: AuditPruneDeps,
  trail: "activity" | "agent-reads" | "auth",
  policy: ResolvedAuditRetentionConfig,
  maxBatches: number | undefined,
  now: () => Date
): Promise<number> {
  const budget = { batchesLeft: maxBatches ?? policy.maxBatchesPerRun };
  const maxAge =
    trail === "auth" ? policy.authMaxAgeMs : policy.activityMaxAgeMs;
  if (maxAge === false) return 0;

  try {
    if (trail === "agent-reads") {
      return await pruneAgentReads(deps, policy, now(), budget);
    }
    return await pruneTable(
      deps,
      trail === "activity" ? ACTIVITY_TABLE : AUTH_TABLE,
      new Date(now().getTime() - maxAge),
      budget
    );
  } catch (error) {
    deps.logger?.warn?.("audit retention pass failed", {
      trail,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}

export async function pruneAuditDataSafely(
  deps: AuditPruneDeps,
  policy: ResolvedAuditRetentionConfig,
  maxBatches?: number
): Promise<AuditPruneResult> {
  // Per trail, not per pass. One try around both meant a failure on the trail
  // pruned first stopped the other from being attempted at all — so a role
  // holding DELETE on one table and not the other, or a database carrying one
  // and not the other, lost retention on BOTH, every interval, silently. They
  // have independent windows and independent budgets; they need independent
  // failures too, or the independence is only nominal.
  const now = deps.now ?? (() => new Date());
  const activityLog = async () => {
    const aged = await pruneTrailSafely(
      deps,
      "activity",
      policy,
      maxBatches,
      now
    );
    const reads = await pruneTrailSafely(
      deps,
      "agent-reads",
      policy,
      maxBatches,
      now
    );
    return aged + reads;
  };
  const [activity, auth] = await Promise.all([
    activityLog(),
    pruneTrailSafely(deps, "auth", policy, maxBatches, now),
  ]);
  return { activity, auth };
}
