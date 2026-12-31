/**
 * A background run as every door reports it: the one shape a long operation's start answers with,
 * and `jobs get`, `jobs cancel` and `jobs resume` answer, read from the run record's row.
 *
 * The record keeps a run's counts by name (`entries`, `media`); a door that shows one line of
 * progress reads `progress`, which sums them, and the command line's fraction is worked out from
 * that sum (`progressFraction`), so the three never disagree. Once a run is done its result is
 * checked against the output schema of the long operation that started it, so a reader is given
 * the operation's own output shape or nothing. A run no long operation started, one of a plugin's
 * own kinds, answers its result and the names of what it counts only on the person's own machine,
 * or where its kind says the person may read them.
 *
 * @module operations/long/job
 * @experimental
 */
import type { DataRunView, NoRunner } from "../../domains/data/runs/data-runs";
import {
  countsByName,
  type RunCounts,
} from "../../domains/data/runs/run-kinds";
import {
  STARTED_WITH_UNKNOWN_ERROR,
  STARTER_FELL_ERROR,
} from "../../domains/data/runs/starter-fell";
import { NextlyError } from "../../errors/nextly-error";
import type { DataRunState } from "../../schemas/data-runs/types";
import type { Door } from "../definition";
import type { ListedOperation } from "../list";

/** One thing a run counts: how many are done, and how many there are, where it knows. */
export interface OperationJobCount {
  readonly name: string;
  readonly done: number;
  readonly total: number | null;
}

/** How far a run has got, in one line: what it is doing, and its counts summed. */
export interface OperationJobProgress {
  readonly stage?: string;
  readonly done?: number;
  /** Left out while any count's total is unknown. */
  readonly total?: number;
}

/**
 * A background run, as the doors report it.
 *
 * @experimental
 */
export interface OperationJob {
  readonly id: string;
  /** The long operation that started it: the run's kind. */
  readonly operation: string;
  readonly state: DataRunState;
  readonly stage: string | null;
  /**
   * Each count, in name order: the same on every dialect. Empty where the person may not read
   * what the run counts (see {@link jobOf}).
   */
  readonly counts: readonly OperationJobCount[];
  readonly progress?: OperationJobProgress;
  /** Whether a cancel was asked for and the run has not stopped yet. */
  readonly cancelRequested: boolean;
  /** Whether its runner stopped part-way, so it can be resumed or cancelled at once. */
  readonly runnerStopped: boolean;
  /** Set while it waits on a jobs runner the site's scheduled work says is not running. */
  readonly noRunner: NoRunner | null;
  /** Who started it, by account ID, where a person did. */
  readonly startedBy: string | null;
  /** When it was started, or first queued where it has not started, as ISO 8601. */
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly updatedAt: string;
  /** Once `done`: the long operation's own output, where the person may read it. */
  readonly result?: unknown;
  /** Once `failed`: why, as the step that failed said it. */
  readonly failure?: { readonly code: string; readonly message: string };
}

/** The code a failed run's `failure` carries. */
const BACKGROUND_RUN_FAILED_CODE = "BACKGROUND_RUN_FAILED";

function iso(date: Date | null): string | null {
  return date === null ? null : date.toISOString();
}

function countsOf(counts: RunCounts | null): OperationJobCount[] {
  if (counts === null) return [];
  return countsByName(counts).map(([name, { done, total }]) => ({
    name,
    done,
    total,
  }));
}

/** The counts summed, with the stage: the one line of progress every door shows. */
function progressOf(
  stage: string | null,
  counts: readonly OperationJobCount[]
): OperationJobProgress | undefined {
  const done = counts.reduce((sum, count) => sum + count.done, 0);
  const known = counts.every(count => count.total !== null);
  const total = counts.reduce((sum, count) => sum + (count.total ?? 0), 0);
  const progress: OperationJobProgress = {
    ...(stage === null ? {} : { stage }),
    ...(counts.length === 0 ? {} : { done }),
    ...(counts.length === 0 || !known ? {} : { total }),
  };
  return Object.keys(progress).length === 0 ? undefined : progress;
}

/**
 * How far along `job` is, from 0 to 1, or null where it can't tell: its summed done of its summed
 * total, and 1 once it is done. Derived from `progress`, so every door's progress agrees.
 */
export function progressFraction(
  job: Pick<OperationJob, "state" | "progress">
): number | null {
  if (job.state === "done") return 1;
  const { done, total } = job.progress ?? {};
  if (done === undefined || total === undefined || total <= 0) return null;
  return Math.min(1, done / total);
}

/**
 * The run's stored result in `long`'s own output shape: parsed by its output schema. A run whose
 * kind no listed long operation has keeps its result as stored; who is shown it is
 * {@link jobOf}'s question. A result the schema refuses is a
 * defect of the run's kind, answered as an internal error rather than handed on as if it were the
 * operation's output.
 */
async function resultOf(
  run: DataRunView,
  long: ListedOperation | undefined
): Promise<unknown> {
  if (long === undefined) return run.result;
  const parsed = await long.output["~standard"].validate(run.result);
  if (parsed.issues === undefined) return parsed.value;
  throw NextlyError.internal({
    logContext: {
      reason: "background-run-result-shape",
      runId: run.id,
      operation: long.id,
    },
  });
}

/** What a failed run's job says of its failure on any door but the person's own machine. */
const BACKGROUND_RUN_FAILED_MESSAGE = "The background run failed.";

/**
 * What a failed run's job says of its failure through `door`. A run's stored failure is the
 * thrown message of its step, which can carry a driver's words, table names or rejected values:
 * it is told on the person's own machine, whose site and logs they already hold, and kept on the
 * site's record for every other door, which is told a fixed message. The two sentences core itself
 * stops a run with hold nothing of a step's, and are told everywhere: they say what to do next.
 */
function failureMessageOf(run: DataRunView, door: Door): string {
  return run.error !== null && (door === "local" || CORES_OWN.has(run.error))
    ? run.error
    : BACKGROUND_RUN_FAILED_MESSAGE;
}

/** What core itself stops a run with, compared whole: a step's own text is never one of them. */
const CORES_OWN: ReadonlySet<string> = new Set([
  STARTER_FELL_ERROR,
  STARTED_WITH_UNKNOWN_ERROR,
]);

/**
 * `run` as `door` reports it, its result in the output shape of `long`, the long operation that
 * started it, where the door's list has it. Whoever follows a long operation's run holds the
 * operation's permission, or manages every run; a run of a kind no long operation has says nothing
 * of who may read what it was made from. So what it made is left out beyond the person's own
 * machine, unless `mayRead`: that they may, by its kind's own check. How far it got is still told.
 *
 * @experimental
 */
export async function jobOf(
  run: DataRunView,
  long: ListedOperation | undefined,
  door: Door,
  mayRead = false
): Promise<OperationJob> {
  const shown = door === "local" || long !== undefined || mayRead;
  const counts = countsOf(run.counts);
  const progress = progressOf(run.stage, counts);
  return {
    id: run.id,
    operation: run.kind,
    state: run.state,
    stage: run.stage,
    counts: shown ? counts : [],
    ...(progress === undefined ? {} : { progress }),
    cancelRequested: run.cancelRequestedAt !== null && run.endedAt === null,
    runnerStopped: run.runnerStopped,
    noRunner: run.noRunner,
    startedBy: run.startedBy,
    createdAt: (run.startedAt ?? run.queuedAt).toISOString(),
    startedAt: iso(run.startedAt),
    endedAt: iso(run.endedAt),
    updatedAt: run.updatedAt.toISOString(),
    ...(run.state === "done" && shown
      ? { result: await resultOf(run, long) }
      : {}),
    ...(run.state === "failed"
      ? {
          failure: {
            code: BACKGROUND_RUN_FAILED_CODE,
            message: failureMessageOf(run, door),
          },
        }
      : {}),
  };
}

/** Whether `value` is a job as `jobOf` makes one: what the run path hands on as an outcome's `job`. */
export function isOperationJob(value: unknown): value is OperationJob {
  if (typeof value !== "object" || value === null) return false;
  const job = value as Record<string, unknown>;
  return (
    typeof job.id === "string" &&
    typeof job.operation === "string" &&
    typeof job.state === "string" &&
    Array.isArray(job.counts) &&
    typeof job.createdAt === "string" &&
    typeof job.updatedAt === "string"
  );
}
