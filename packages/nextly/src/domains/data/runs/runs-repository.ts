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
 * Each such write also changes a column the WHERE clause names (`state` or
 * `step`), so MySQL, which counts changed rows rather than matched ones,
 * counts a matched row.
 *
 * @module domains/data/runs/runs-repository
 */

import type {
  InsertOptions,
  SelectOptions,
  TransactionContext,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";

import { DATA_RUNS_TABLE } from "../../../schemas/data-runs/table-name";
import type {
  DataRunRunner,
  DataRunState,
} from "../../../schemas/data-runs/types";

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
  onBehalfOf: string | null;
  siteRole: string | null;
  backupId: string | null;
  runsIn: DataRunRunner;
  /** The runner allowed to take its steps while it runs; see `passOn`. */
  runnerId: string | null;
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

const byId = (id: string) => ({ column: "id", op: "=", value: id }) as const;
const heldBy = (runnerId: string) =>
  ({ column: "runnerId", op: "=", value: runnerId }) as const;

/** A fenced write: this run, at this step, in one of these states. */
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

/** {@link fence}, and held by `runnerId`: a write only its runner may make. */
function runnersFence(id: string, step: number, runnerId: string): WhereClause {
  return { and: [fence(id, step, ["running"]), heldBy(runnerId)] };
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
   * Move a queued run to running, held by `runnerId`, as a runner takes it
   * up. Clears the no-runner mark: a runner has now picked it up.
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
        started_at: run.startedAt ?? now,
        no_runner_at: null,
        updated_at: now,
      },
      {
        and: [
          fence(run.id, run.step, ["queued"]),
          { column: "cancelRequestedAt", op: "IS NULL", value: null },
        ],
      }
    );
    return moved > 0;
  }

  /**
   * Hand a run to the pass queued after this one, in the transaction that
   * queues it: from a running run `from` holds, or a queued run nobody has
   * taken up yet. False when neither holds: another runner has it, or it
   * ended meanwhile.
   *
   * A pass that queued its successor and then died before its own job was
   * marked done is run again by the jobs runner; it then finds the run held
   * by the successor and leaves it, so the two never take the same step.
   */
  async passOn(
    writer: Pick<TransactionContext, "updateCount">,
    id: string,
    from: string,
    to: string,
    now: Date
  ): Promise<boolean> {
    const moved = await writer.updateCount(
      DATA_RUNS_TABLE,
      { runner_id: to, updated_at: now },
      {
        and: [
          byId(id),
          {
            or: [
              {
                and: [
                  { column: "state", op: "=", value: "running" },
                  heldBy(from),
                ],
              },
              { column: "state", op: "=", value: "queued" },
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
   * holding the run. When the run is no longer there (another runner holds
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
        updated_at: now,
        ...(saved.finished === undefined
          ? {}
          : {
              state: "done" satisfies DataRunState,
              result: saved.finished.result,
              ended_at: now,
            }),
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
          { column: "cancelRequestedAt", op: "IS NULL", value: null },
          { column: "state", op: "NOT IN", value: ["cancelled", "done"] },
        ],
      }
    );
    return asked > 0;
  }

  /** Mark a run cancelled, from one of `from` at `step`. */
  async markCancelled(
    id: string,
    step: number,
    from: readonly DataRunState[],
    now: Date
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      DATA_RUNS_TABLE,
      {
        state: "cancelled" satisfies DataRunState,
        ended_at: now,
        updated_at: now,
      },
      fence(id, step, from)
    );
    return moved > 0;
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
   * Queue a run again at its stored position, from `from` at `step`: a
   * resume. Takes the writer so the resume and its next pass commit together.
   *
   * Clears a cancel asked for before it stopped (a run can fail with one
   * pending): resuming is the later word, and a request left set would
   * cancel the run on its next pass instead of going on. Clears its runner
   * too: the next one to take it up holds it.
   */
  async requeue(
    writer: Pick<TransactionContext, "updateCount">,
    id: string,
    step: number,
    from: DataRunState,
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
        updated_at: now,
      },
      fence(id, step, [from])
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
