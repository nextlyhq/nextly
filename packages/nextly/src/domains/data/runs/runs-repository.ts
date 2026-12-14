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
 * Each such write also changes a column the WHERE clause names, so MySQL,
 * which counts changed rows rather than matched ones, counts a matched row.
 *
 * ## One holder at a time
 *
 * Work on a run (its steps, or cancelling it) is done by whoever HOLDS it:
 * `runner_id` and `runner_attempt` name the holder, and `held_until` says
 * until when, renewed by every saved step. A holder is one attempt of a jobs
 * pass (its job id and attempt number), a CLI process, or a person's cancel.
 * Every write a holder makes is fenced on holding it, so two of them never
 * both work one run:
 *
 * - A later attempt of the job that holds a run may take it back ({@link
 *   RunsRepository.retake}): the jobs runner gives a job a new attempt only
 *   once the earlier one stopped holding the job's own lease. The earlier
 *   attempt, if it is still going, finds its next save refused.
 * - A pass hands the run to the next pass in the transaction that queues it
 *   ({@link RunsRepository.passOn}); a pass run again after that finds the
 *   run held by another job and leaves it.
 * - A run whose hold lapsed (its holder stopped for good: a CLI process that
 *   was killed, a pass whose job ran out of attempts) can be cancelled or
 *   resumed by anyone.
 *
 * @module domains/data/runs/runs-repository
 */

import type {
  InsertOptions,
  SelectOptions,
  TransactionContext,
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";

import { DATA_RUNS_TABLE } from "../../../schemas/data-runs/table-name";
import type {
  DataRunRunner,
  DataRunState,
} from "../../../schemas/data-runs/types";

import type { RunCounts, RunJson } from "./run-kinds";
import { CANCEL_AT_ONCE_STATES } from "./run-states";

/**
 * How long a hold lasts past its holder's last saved step. Long against any
 * step (steps end in seconds), so a live holder never loses its run; once it
 * passes, the holder is taken to have stopped for good.
 */
export const RUN_HOLD_MS = 10 * 60_000;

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

/**
 * Who works on a run: a jobs pass (its job id and attempt), a CLI process or
 * a person's cancel (an id of its own and attempt 0).
 */
export interface RunHolder {
  runnerId: string;
  attempt: number;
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
  onBehalfOf: string | null;
  siteRole: string | null;
  backupId: string | null;
  runsIn: DataRunRunner;
  /** Who holds it, and until when; see the module note. */
  runnerId: string | null;
  runnerAttempt: number | null;
  heldUntil: Date | null;
  cancelRequestedAt: Date | null;
  noRunnerAt: Date | null;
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
  onBehalfOf: string | null;
  siteRole: string | null;
  backupId: string | null;
  now: Date;
}

/** What one saved step records. */
export interface SavedStep {
  position: RunJson;
  stage: string;
  counts: RunCounts;
  /** Set on the last step: the run is done, with this result. */
  finished?: { result: RunJson };
}

const byId = (id: string): WhereCondition => ({
  column: "id",
  op: "=",
  value: id,
});

/** This run, at this step, in one of these states. */
function fence(
  id: string,
  step: number,
  states: readonly DataRunState[]
): WhereClause {
  return {
    and: [
      byId(id),
      { column: "step", op: "=", value: step },
      { column: "state", op: "IN", value: [...states] },
    ],
  };
}

/** Held by exactly this holder. */
function heldBy(holder: RunHolder): WhereClause {
  return {
    and: [
      { column: "runnerId", op: "=", value: holder.runnerId },
      { column: "runnerAttempt", op: "=", value: holder.attempt },
    ],
  };
}

/** Held by nobody, or by a holder whose hold has lapsed. */
function free(now: Date): WhereClause {
  return {
    or: [
      { column: "runnerId", op: "IS NULL", value: null },
      { column: "heldUntil", op: "<", value: now },
    ],
  };
}

/** The columns that record `holder` holding a run from `now`. */
function hold(holder: RunHolder, now: Date): Record<string, unknown> {
  return {
    runner_id: holder.runnerId,
    runner_attempt: holder.attempt,
    held_until: new Date(now.getTime() + RUN_HOLD_MS),
  };
}

export class RunsRepository {
  constructor(private readonly db: RunsDatabase) {}

  /**
   * Record a new run, queued. Takes the writer so a caller can record the
   * run and enqueue its first pass in one transaction: neither exists without
   * the other.
   */
  async create(
    writer: Pick<TransactionContext, "insert">,
    run: NewDataRun
  ): Promise<void> {
    await writer.insert(
      DATA_RUNS_TABLE,
      {
        id: run.id,
        kind: run.kind,
        state: "queued" satisfies DataRunState,
        stage: run.stage,
        counts: run.counts,
        position: run.position,
        input: run.input,
        step: 0,
        plan_digest: run.planDigest,
        started_by: run.startedBy,
        on_behalf_of: run.onBehalfOf,
        site_role: run.siteRole,
        backup_id: run.backupId,
        runs_in: run.runsIn,
        runner_id: null,
        runner_attempt: null,
        held_until: null,
        cancel_requested_at: null,
        no_runner_at: null,
        error: null,
        result: null,
        queued_at: run.now,
        started_at: null,
        ended_at: null,
        updated_at: run.now,
      },
      { returning: [] }
    );
  }

  async get(id: string): Promise<DataRunRow | null> {
    const rows = await this.db.select<DataRunRow>(DATA_RUNS_TABLE, {
      where: { and: [byId(id)] },
      limit: 1,
    });
    return rows[0] ?? null;
  }

  /** Runs, newest first, optionally of some states or one kind. */
  async list(input: {
    limit: number;
    states?: readonly DataRunState[];
    kind?: string;
  }): Promise<DataRunRow[]> {
    const conditions: WhereClause["and"] = [];
    if (input.states !== undefined && input.states.length > 0) {
      conditions.push({ column: "state", op: "IN", value: [...input.states] });
    }
    if (input.kind !== undefined) {
      conditions.push({ column: "kind", op: "=", value: input.kind });
    }
    return this.db.select<DataRunRow>(DATA_RUNS_TABLE, {
      ...(conditions.length === 0 ? {} : { where: { and: conditions } }),
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit: input.limit,
    });
  }

  /**
   * Start a queued run, held by `holder`. Clears the no-runner mark: a runner
   * has now picked it up.
   *
   * Fenced on no cancel having been asked for: a cancel recorded after the
   * runner read the run must stop it before its first step, not after. And
   * on nobody else holding it (a person's cancel holds a queued run while it
   * ends what the run held).
   */
  async start(run: DataRunRow, holder: RunHolder, now: Date): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "running" satisfies DataRunState,
        ...hold(holder, now),
        started_at: run.startedAt ?? now,
        no_runner_at: null,
        updated_at: now,
      },
      {
        and: [
          fence(run.id, run.step, ["queued"]),
          { column: "cancelRequestedAt", op: "IS NULL", value: null },
          free(now),
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Take a running run back for a later attempt of the job that holds it:
   * the jobs runner gave the job this attempt because the earlier one
   * stopped holding the job.
   */
  async retake(
    run: DataRunRow,
    holder: RunHolder,
    now: Date
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      { ...hold(holder, now), updated_at: now },
      {
        and: [
          fence(run.id, run.step, ["running"]),
          { column: "runnerId", op: "=", value: holder.runnerId },
          { column: "runnerAttempt", op: "<", value: holder.attempt },
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Hold a run to cancel it, when no step can be in flight: it is queued,
   * paused or waiting for approval with nobody holding it, or it is running
   * but its holder stopped for good (its hold lapsed). A cancel must have
   * been asked for. Only the holder then ends what the run held and marks
   * it cancelled, so effects are never let go while a step is in flight.
   */
  async holdToCancel(
    run: DataRunRow,
    holder: RunHolder,
    now: Date
  ): Promise<boolean> {
    const noStepInFlight: WhereClause =
      run.state === "running"
        ? { and: [{ column: "heldUntil", op: "<", value: now }] }
        : free(now);
    if (run.state !== "running" && !CANCEL_AT_ONCE_STATES.includes(run.state)) {
      return false;
    }
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      { ...hold(holder, now), updated_at: now },
      {
        and: [
          fence(run.id, run.step, [run.state]),
          { column: "cancelRequestedAt", op: "IS NOT NULL", value: null },
          noStepInFlight,
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Hand a running run `from` holds to the pass queued after it, in the
   * transaction that queues that pass. False when `from` no longer holds it.
   *
   * The next pass holds it as attempt 0, so its first attempt (1) takes it
   * up as a later attempt of the job that holds it.
   */
  async passOn(
    writer: Pick<TransactionContext, "updateCount">,
    id: string,
    from: RunHolder,
    toJobId: string,
    now: Date
  ): Promise<boolean> {
    const moved = await writer.updateCount(
      DATA_RUNS_TABLE,
      { ...hold({ runnerId: toJobId, attempt: 0 }, now), updated_at: now },
      {
        and: [
          byId(id),
          { column: "state", op: "=", value: "running" },
          heldBy(from),
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Commit a step: its database writes and its new position, in one
   * transaction, so they land together or not at all.
   *
   * The position is saved FIRST, fenced on `fromStep` and on `holder`
   * holding the run, renewing the hold. When the run is no longer there
   * (another holder has it, or it was cancelled or failed meanwhile), nothing
   * is written and the answer is false. When the step's writes then fail,
   * the transaction rolls the position back with them, and the error goes to
   * the caller.
   */
  async commitStep(
    id: string,
    fromStep: number,
    holder: RunHolder,
    saved: SavedStep,
    write: ((tx: TransactionContext) => Promise<void>) | undefined,
    now: Date
  ): Promise<boolean> {
    return this.db.transaction(async tx => {
      const at = { id, fromStep, holder };
      if (!(await this.saveStep(tx, at, saved, now))) return false;
      if (write !== undefined) await write(tx);
      return true;
    });
  }

  /** The fenced position write {@link commitStep} makes. */
  private async saveStep(
    tx: Pick<TransactionContext, "updateCount">,
    at: { id: string; fromStep: number; holder: RunHolder },
    saved: SavedStep,
    now: Date
  ): Promise<boolean> {
    const moved = await tx.updateCount(
      DATA_RUNS_TABLE,
      {
        step: at.fromStep + 1,
        position: saved.position,
        stage: saved.stage,
        counts: saved.counts,
        ...hold(at.holder, now),
        updated_at: now,
        ...(saved.finished === undefined
          ? {}
          : {
              state: "done" satisfies DataRunState,
              result: saved.finished.result,
              held_until: null,
              ended_at: now,
            }),
      },
      { and: [fence(at.id, at.fromStep, ["running"]), heldBy(at.holder)] }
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
          { column: "cancelRequestedAt", op: "IS NULL", value: null },
          { column: "state", op: "NOT IN", value: ["cancelled", "done"] },
        ],
      }
    );
    return asked > 0;
  }

  /** Mark a run `holder` holds cancelled, at `step`. */
  async markCancelled(
    id: string,
    step: number,
    holder: RunHolder,
    now: Date
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "cancelled" satisfies DataRunState,
        held_until: null,
        ended_at: now,
        updated_at: now,
      },
      {
        and: [
          fence(id, step, ["running", ...CANCEL_AT_ONCE_STATES]),
          heldBy(holder),
        ],
      }
    );
    return moved > 0;
  }

  /** Mark a running run `holder` holds failed at `step`, with why. */
  async markFailed(
    id: string,
    step: number,
    holder: RunHolder,
    error: string,
    now: Date
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "failed" satisfies DataRunState,
        error,
        held_until: null,
        ended_at: now,
        updated_at: now,
      },
      { and: [fence(id, step, ["running"]), heldBy(holder)] }
    );
    return moved > 0;
  }

  /**
   * Queue a run again at its stored position: a resume. From the state and
   * step read, and, for a run still marked running, only once its holder
   * stopped for good (its hold lapsed). Takes the writer so the resume and
   * its next pass commit together.
   *
   * Clears a cancel asked for before it stopped (a run can fail with one
   * pending): resuming is the later word, and a request left set would
   * cancel the run on its next pass instead of going on. Clears its holder
   * too: the next one to take it up holds it.
   */
  async requeue(
    writer: Pick<TransactionContext, "updateCount">,
    run: DataRunRow,
    now: Date
  ): Promise<boolean> {
    const moved = await writer.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "queued" satisfies DataRunState,
        queued_at: now,
        error: null,
        ended_at: null,
        no_runner_at: null,
        cancel_requested_at: null,
        runner_id: null,
        runner_attempt: null,
        held_until: null,
        updated_at: now,
      },
      {
        and: [
          fence(run.id, run.step, [run.state]),
          ...(run.state === "running"
            ? [{ column: "heldUntil", op: "<", value: now } as const]
            : []),
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Mark every run the jobs runner should have started by `cutoff` and has
   * not: queued then or earlier, and not marked yet. How many were marked.
   */
  async markNoRunner(cutoff: Date, now: Date): Promise<number> {
    return this.db.updateCount(
      DATA_RUNS_TABLE,
      { no_runner_at: now, updated_at: now },
      {
        and: [
          { column: "state", op: "=", value: "queued" },
          { column: "runsIn", op: "=", value: "jobs" },
          { column: "noRunnerAt", op: "IS NULL", value: null },
          { column: "queuedAt", op: "<=", value: cutoff },
        ],
      }
    );
  }
}
