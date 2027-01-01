/**
 * Repository for `nextly_data_runs`.
 *
 * The only place in the runs domain that writes SQL. Reads name the Drizzle
 * property names (camelCase), which the adapter maps; writes name the
 * snake_case columns, as `nextly_jobs`' repository does.
 *
 * ## Every move is a compare-and-set
 *
 * Each write that moves a run names, in its WHERE clause, the state it moves
 * from and the step number it read. So two writers cannot both move one run:
 * a runner that lost its turn, a cancel racing a runner's start, a resume
 * racing another resume. The loser's write matches no row and it is told so.
 * Each such write also changes a column the WHERE clause names (`state`,
 * `step` or `runner_id`), so MySQL, which counts changed rows rather than
 * matched ones, counts a matched row.
 *
 * ## One holder at a time
 *
 * A running run names the runner that holds it (`runner_id`), unique to one
 * attempt at its steps, and until when it holds it (`held_until`, see
 * `run-hold`). Taking the run up, taking it over, handing it to the next
 * pass and saving a step each name the holder they found, and renew the
 * hold.
 *
 * @module domains/data/runs/runs-repository
 */

import type {
  InsertOptions,
  SelectOptions,
  TransactionContext,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";

import { isMissingNamedColumnError } from "../../../database/missing-column";
import { NextlyError } from "../../../errors/nextly-error";
import { DATA_RUNS_TABLE } from "../../../schemas/data-runs/table-name";
import type {
  DataRunRunner,
  DataRunState,
} from "../../../schemas/data-runs/types";

import type { RunStartedWith } from "./run-credential";
import { holdUntil } from "./run-hold";
import type { RunCounts, RunJson } from "./run-kinds";

/** The database surface the repository needs; the adapter satisfies it. */
export interface RunsDatabase {
  insert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options?: InsertOptions
  ): Promise<T>;
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<number>;
  transaction<T>(fn: (tx: TransactionContext) => Promise<T>): Promise<T>;
}

/** One stored run, as the runner and the readers see it. */
export interface DataRunRow {
  id: string;
  kind: string;
  state: DataRunState;
  stage: string | null;
  counts: RunCounts | null;
  position: RunJson | null;
  input: RunJson | null;
  step: number;
  planDigest: string | null;
  startedBy: string | null;
  /**
   * What the person started it with, as stored: read through
   * `startedWithOf`, never as it is. Null where no person's credential did.
   */
  startedWith: unknown;
  onBehalfOf: string | null;
  siteRole: string | null;
  backupId: string | null;
  runsIn: DataRunRunner;
  /** The runner allowed to take its steps while it runs; see `passOn`. */
  runnerId: string | null;
  /** Until when that runner holds it; see `run-hold`. */
  heldUntil: Date | null;
  cancelRequestedAt: Date | null;
  error: string | null;
  result: RunJson | null;
  queuedAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  updatedAt: Date;
}

/** A run as it is first recorded. */
export interface NewDataRun {
  id: string;
  kind: string;
  input: RunJson;
  position: RunJson;
  stage: string;
  counts: RunCounts;
  runsIn: DataRunRunner;
  planDigest: string | null;
  startedBy: string | null;
  /** What that person started it with; `null` where nobody did. */
  startedWith: RunStartedWith | null;
  onBehalfOf: string | null;
  siteRole: string | null;
  backupId: string | null;
  /** The pass queued with it, which it is handed to; `null` for the CLI. */
  handedTo: string | null;
  /**
   * `waiting_for_approval` for a run recorded before a person approved what
   * it will do, which no pass is queued for until they do; else `queued`.
   */
  state?: Extract<DataRunState, "queued" | "waiting_for_approval">;
  now: Date;
}

/** What one saved step records. */
export interface SavedStep {
  position: RunJson;
  stage: string;
  counts: RunCounts;
  /** Set on the last step: the run is done, with this result. */
  finished?: { result: RunJson };
  /**
   * Set on a step that pauses its run: it moves to `paused`, held by no
   * runner, until someone resumes it. Never with `finished`.
   */
  paused?: true;
}

/**
 * `work` on the whole row, its failure on a database that doesn't hold what a
 * run was started with yet told as what to do: `nextly migrate` adds the
 * column. Never read without it: a run whose start can't be read would look
 * like one an earlier version recorded, and be stopped for good.
 */
async function onMigrated<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isMissingNamedColumnError(error, "started_with")) throw error;
    throw new NextlyError({
      code: "NEXTLY_DATABASE_NOT_MIGRATED",
      publicMessage:
        "This site's database has not been migrated for background runs. Run `nextly migrate`, then try again.",
      logMessage:
        "nextly_data_runs.started_with is missing; nextly migrate adds it",
      logContext: { reason: "data-runs-not-migrated" },
      ...(error instanceof Error ? { cause: error } : {}),
    });
  }
}

const byId = (id: string) => ({ column: "id", op: "=", value: id }) as const;

/** Held by `runnerId`, or by nobody when it is `null`. */
function heldBy(runnerId: string | null): WhereClause {
  return runnerId === null
    ? { and: [{ column: "runnerId", op: "IS NULL" }] }
    : { and: [{ column: "runnerId", op: "=", value: runnerId }] };
}

/**
 * The row a fenced write may move: this run, at this step, in one of these
 * states, and, where `holder` is given, held by that runner (`null`: by
 * nobody).
 */
export interface RunFence {
  id: string;
  step: number;
  states: readonly DataRunState[];
  holder?: string | null;
}

/** The WHERE clause of a {@link RunFence}. */
function fenced(at: RunFence): WhereClause {
  return {
    and: [
      byId(at.id),
      { column: "step", op: "=", value: at.step },
      { column: "state", op: "IN", value: [...at.states] },
      ...(at.holder === undefined ? [] : [heldBy(at.holder)]),
    ],
  };
}

/** Where a page of runs ended: the last run's queue time and id. */
export interface RunListCursor {
  queuedAt: Date;
  id: string;
}

/** The runs listed after `cursor`, newest first: queued earlier, or at that instant with a lower id. */
function olderThan(cursor: RunListCursor): WhereClause {
  return {
    or: [
      { column: "queuedAt", op: "<", value: cursor.queuedAt },
      {
        and: [
          { column: "queuedAt", op: "=", value: cursor.queuedAt },
          { column: "id", op: "<", value: cursor.id },
        ],
      },
    ],
  };
}

/** A running run at `step`, held by `runnerId`: a write only its runner may make. */
function runnersFence(id: string, step: number, runnerId: string): WhereClause {
  return fenced({ id, step, states: ["running"], holder: runnerId });
}

export class RunsRepository {
  constructor(private readonly db: RunsDatabase) {}

  /**
   * Record a new run, queued, handed to the pass queued with it (with a
   * hold, as every hand-over has, so a pass that never comes lets it lapse),
   * or waiting for approval, handed to nobody.
   * Takes the writer so a caller can record the run and enqueue its first
   * pass in one transaction: neither exists without the other.
   */
  async create(
    writer: Pick<TransactionContext, "insert">,
    run: NewDataRun
  ): Promise<void> {
    const values = {
      id: run.id,
      kind: run.kind,
      state: run.state ?? ("queued" satisfies DataRunState),
      stage: run.stage,
      counts: run.counts,
      position: run.position,
      input: run.input,
      step: 0,
      plan_digest: run.planDigest,
      started_by: run.startedBy,
      started_with: run.startedWith,
      on_behalf_of: run.onBehalfOf,
      site_role: run.siteRole,
      backup_id: run.backupId,
      runs_in: run.runsIn,
      runner_id: run.handedTo,
      held_until: run.handedTo === null ? null : holdUntil(run.now),
      cancel_requested_at: null,
      error: null,
      result: null,
      queued_at: run.now,
      started_at: null,
      ended_at: null,
      updated_at: run.now,
    };
    await onMigrated(() =>
      writer.insert(DATA_RUNS_TABLE, values, { returning: [] })
    );
  }

  async get(id: string): Promise<DataRunRow | null> {
    const rows = await onMigrated(() =>
      this.db.select<DataRunRow>(DATA_RUNS_TABLE, {
        where: { and: [byId(id)] },
        limit: 1,
      })
    );
    return rows[0] ?? null;
  }

  /**
   * Runs, newest first (by when each was last queued, then by id, so two
   * queued in the same instant keep one order), optionally of some states,
   * of one kind or of any of some kinds, and after a run a page before ended
   * on. An empty `kinds` matches no run.
   */
  async list(input: {
    limit: number;
    states?: readonly DataRunState[];
    kind?: string;
    kinds?: readonly string[];
    after?: RunListCursor;
  }): Promise<DataRunRow[]> {
    if (input.kinds !== undefined && input.kinds.length === 0) return [];
    const conditions: WhereClause["and"] = [];
    if (input.states !== undefined && input.states.length > 0) {
      conditions.push({ column: "state", op: "IN", value: [...input.states] });
    }
    if (input.kind !== undefined) {
      conditions.push({ column: "kind", op: "=", value: input.kind });
    }
    if (input.kinds !== undefined) {
      conditions.push({ column: "kind", op: "IN", value: [...input.kinds] });
    }
    if (input.after !== undefined) conditions.push(olderThan(input.after));
    return onMigrated(() =>
      this.db.select<DataRunRow>(DATA_RUNS_TABLE, {
        ...(conditions.length === 0 ? {} : { where: { and: conditions } }),
        orderBy: [
          { column: "queuedAt", direction: "desc" },
          { column: "id", direction: "desc" },
        ],
        limit: input.limit,
      })
    );
  }

  /** A run's kind, or `null` when there is no such run: the one fact a reader is judged by. */
  async kindOf(id: string): Promise<string | null> {
    const rows = await this.db.select<Pick<DataRunRow, "kind">>(
      DATA_RUNS_TABLE,
      { columns: ["kind"], where: { and: [byId(id)] }, limit: 1 }
    );
    return rows[0]?.kind ?? null;
  }

  /**
   * The runner that holds a run, or the pass it was handed to; `null` where
   * nobody does or there is no such run. Reads that one column, so it answers
   * on a database that doesn't hold what a run was started with yet.
   */
  async holderOf(id: string): Promise<string | null> {
    const rows = await this.db.select<Pick<DataRunRow, "runnerId">>(
      DATA_RUNS_TABLE,
      { columns: ["runnerId"], where: { and: [byId(id)] }, limit: 1 }
    );
    return rows[0]?.runnerId ?? null;
  }

  /**
   * Move a queued run to running, held by `runnerId`, as a runner takes it
   * up. Fenced on the holder read too (nobody, or the pass it was handed to),
   * so a hand-over to another pass meanwhile defeats it.
   *
   * Fenced on no cancel having been asked for too: a cancel recorded after
   * the runner read the run must stop it before its first step, not after.
   */
  async markRunning(
    run: DataRunRow,
    runnerId: string,
    now: Date
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "running" satisfies DataRunState,
        runner_id: runnerId,
        held_until: holdUntil(now),
        started_at: run.startedAt ?? now,
        updated_at: now,
      },
      {
        and: [
          fenced({
            id: run.id,
            step: run.step,
            states: ["queued"],
            holder: run.runnerId,
          }),
          { column: "cancelRequestedAt", op: "IS NULL" },
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Take a running run over from the runner that holds it, as read: the
   * write names that holder and the step it read, so it lands only if
   * neither moved since. Whether this runner may take it over at all is the
   * caller's question (`run-steps`), asked before this is called.
   */
  async takeOver(
    run: DataRunRow,
    runnerId: string,
    now: Date
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      { runner_id: runnerId, held_until: holdUntil(now), updated_at: now },
      fenced({
        id: run.id,
        step: run.step,
        states: ["running"],
        holder: run.runnerId,
      })
    );
    return moved > 0;
  }

  /**
   * Hand a run to the pass queued after this one, in the transaction that
   * queues it: from a running run `from.holder` holds, or from a queued run
   * nobody has taken up that no pass has been handed, or that was handed to
   * `from.job`. False when neither holds: another runner has it, it was
   * handed to another pass, or it ended meanwhile.
   *
   * A pass that queued its successor and then died before its own job was
   * marked done is run again by the jobs runner; it then finds the run held
   * by the successor and leaves it, so the two never take the same step, and
   * it queues no second successor beside the first.
   */
  async passOn(
    writer: Pick<TransactionContext, "updateCount">,
    id: string,
    from: { holder: string; job: string },
    to: string,
    now: Date,
    /**
     * When the next pass is due, where a step put the run off: the hold runs
     * from then, so a run waiting for a later pass is never taken for one
     * whose runner stopped.
     */
    dueAt: Date | null = null
  ): Promise<boolean> {
    const holdFrom =
      dueAt !== null && dueAt.getTime() > now.getTime() ? dueAt : now;
    const moved = await writer.updateCount(
      DATA_RUNS_TABLE,
      { runner_id: to, held_until: holdUntil(holdFrom), updated_at: now },
      {
        and: [
          byId(id),
          {
            or: [
              {
                and: [
                  { column: "state", op: "=", value: "running" },
                  heldBy(from.holder),
                ],
              },
              {
                and: [
                  { column: "state", op: "=", value: "queued" },
                  { or: [heldBy(null), heldBy(from.job)] },
                ],
              },
            ],
          },
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Commit a step: its database writes and its new position, in one
   * transaction, so they land together or not at all.
   *
   * The position is saved FIRST, fenced on `fromStep` and on `runnerId`
   * holding the run, renewing its hold. When the run is no longer there (another runner holds
   * it, or it was cancelled or failed meanwhile), nothing is written and the
   * answer is false. When the step's writes then fail, the transaction rolls
   * the position back with them, and the error goes to the caller.
   */
  async commitStep(
    id: string,
    fromStep: number,
    runnerId: string,
    saved: SavedStep,
    write: ((tx: TransactionContext) => Promise<void>) | undefined,
    now: Date
  ): Promise<boolean> {
    return this.db.transaction(async tx => {
      const at = { id, fromStep, runnerId };
      if (!(await this.saveStep(tx, at, saved, now))) return false;
      if (write !== undefined) await write(tx);
      return true;
    });
  }

  /** The fenced position write {@link commitStep} makes. */
  private async saveStep(
    tx: Pick<TransactionContext, "updateCount">,
    at: { id: string; fromStep: number; runnerId: string },
    saved: SavedStep,
    now: Date
  ): Promise<boolean> {
    const { id, fromStep } = at;
    const moved = await tx.updateCount(
      DATA_RUNS_TABLE,
      {
        step: fromStep + 1,
        position: saved.position,
        stage: saved.stage,
        counts: saved.counts,
        held_until: holdUntil(now),
        updated_at: now,
        ...(saved.finished === undefined
          ? {}
          : {
              state: "done" satisfies DataRunState,
              result: saved.finished.result,
              ended_at: now,
            }),
        // A pause leaves the run held by nobody: no pass is coming, and a
        // resume hands it to the one it queues.
        ...(saved.paused === true
          ? {
              state: "paused" satisfies DataRunState,
              runner_id: null,
              held_until: null,
            }
          : {}),
      },
      runnersFence(id, fromStep, at.runnerId)
    );
    return moved > 0;
  }

  /**
   * Ask a run to stop. Only the first request is recorded, and never on a
   * run that is already over.
   */
  async requestCancel(id: string, now: Date): Promise<boolean> {
    const asked = await this.db.updateCount(
      DATA_RUNS_TABLE,
      { cancel_requested_at: now, updated_at: now },
      {
        and: [
          byId(id),
          { column: "cancelRequestedAt", op: "IS NULL" },
          { column: "state", op: "NOT IN", value: ["cancelled", "done"] },
        ],
      }
    );
    return asked > 0;
  }

  /**
   * Mark a run cancelled where `at` still holds, and only then call
   * `release` in the same transaction: the run's held side effects are
   * handed over exactly when it ends, never while a step may still be
   * writing. When the fence matches nothing (a runner took the run up, or
   * another cancel ended it), `release` is not called and the answer is
   * false. When `release` throws, the mark rolls back with it.
   */
  async markCancelled(
    at: RunFence,
    now: Date,
    release: (tx: TransactionContext) => Promise<void>
  ): Promise<boolean> {
    return this.db.transaction(async tx => {
      const moved = await tx.updateCount(
        DATA_RUNS_TABLE,
        {
          state: "cancelled" satisfies DataRunState,
          ended_at: now,
          updated_at: now,
        },
        fenced(at)
      );
      if (moved === 0) return false;
      await release(tx);
      return true;
    });
  }

  /** Mark a running run `runnerId` holds failed at `step`, with why. */
  async markFailed(
    id: string,
    step: number,
    runnerId: string,
    error: string,
    now: Date
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "failed" satisfies DataRunState,
        error,
        ended_at: now,
        updated_at: now,
      },
      runnersFence(id, step, runnerId)
    );
    return moved > 0;
  }

  /**
   * Queue a run again at its stored position, where `at` still holds: a
   * resume. Takes the writer so the resume and its next pass commit
   * together.
   *
   * Clears a cancel asked for before it stopped (a run can fail with one
   * pending): resuming is the later word, and a request left set would
   * cancel the run on its next pass instead of going on. Hands it to
   * `handedTo`, the pass queued with the resume (`null` for the CLI, which
   * takes it up itself), with a fresh hold.
   */
  async requeue(
    writer: Pick<TransactionContext, "updateCount">,
    at: RunFence,
    handedTo: string | null,
    now: Date
  ): Promise<boolean> {
    const moved = await writer.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "queued" satisfies DataRunState,
        queued_at: now,
        error: null,
        ended_at: null,
        cancel_requested_at: null,
        runner_id: handedTo,
        held_until: handedTo === null ? null : holdUntil(now),
        updated_at: now,
      },
      fenced(at)
    );
    return moved > 0;
  }
}
