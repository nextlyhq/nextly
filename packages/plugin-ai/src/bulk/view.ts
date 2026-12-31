import type { PluginContext, RunView } from "@nextlyhq/plugin-sdk";

import {
  jobInputOf,
  jobPositionOf,
  type JobInput,
  type JobPosition,
  type JobTarget,
  type JobTask,
} from "./job";
import { costOf, jobRuns, tallyOf } from "./ledger";
import { failedCount } from "./progress";
import type { LiveJob } from "./queue";
import { waitingOf } from "./suggestions";
import { failureWords } from "./words";

/** Why some entries failed: how many, what they cost, and the reason in plain words. */
export type JobFailure = {
  code: string;
  why: string;
  entries: number;
  costMicroUsd: number;
  /** Of `entries`, how many a model answered at a cost nobody knows. */
  unpriced: number;
};

/** How far a job is: `done`, `failed` and `left` always add up to `entries`. */
export type JobProgress = {
  entries: number;
  done: number;
  /** Of `done`, how many used a saved answer and cost nothing. */
  saved: number;
  failed: number;
  left: number;
  failures: JobFailure[];
  /** What it cost so far, estimated, in micro-dollars. */
  costMicroUsd: number;
};

/** A job's progress, from where it stands. */
export function progressOf(
  position: JobPosition,
  entries: number
): JobProgress {
  const failed = failedCount(position);
  return {
    entries,
    done: position.done,
    saved: position.cached,
    failed,
    left: entries - position.done - failed,
    failures: Object.entries(position.failed)
      .map(([code, each]) => ({ code, why: failureWords(code), ...each }))
      .sort((a, b) => b.entries - a.entries || (a.code < b.code ? -1 : 1)),
    costMicroUsd: position.costMicroUsd,
  };
}

/** A run that is a job, with what it was started with and where it stands. */
export interface Job {
  readonly run: RunView;
  readonly input: JobInput;
  readonly position: JobPosition;
}

/** `run` as a job, or null where what it holds can't be read as one. */
export function jobOf(run: RunView): Job | null {
  const input = jobInputOf(run.input);
  const position = jobPositionOf(run.position);
  return input === null || position === null ? null : { run, input, position };
}

/**
 * A job as a route answers it: counts, codes and this package's own words for
 * them. Nothing an entry holds is in it, nor in what the run keeps, since who
 * may see a job isn't who may read its entries.
 */
export type JobView = JobProgress & {
  id: string;
  task: JobTask;
  target: JobTarget;
  state: RunView["state"];
  /** Whether a cancel was asked for, and stops it once the entry under way ends. */
  stopping: boolean;
  /** Whether it waits for another job of its task to end. */
  waitsForTurn: boolean;
  /** Why it is paused, while it is. */
  pause: { code: string; text: string } | null;
  /**
   * What it asks before it goes on, where it paused because the price
   * changed: an entry's cost now and as it was agreed to, and what the entries
   * left come to. Null for a price nobody knows. A resume says `entryMicroUsd`
   * back.
   */
  newPrice: {
    entryMicroUsd: number | null;
    wasMicroUsd: number | null;
    leftMicroUsd: number | null;
  } | null;
  /** Why it stopped before its end, where it did. */
  error: string | null;
  /** Whether what ran it stopped part-way: it can be resumed or cancelled. */
  runnerStopped: boolean;
  /** The page that says how to set a jobs runner up, where the site has none running. */
  noRunner: string | null;
  startedBy: string | null;
  startedAt: string;
  endedAt: string | null;
};

/** A paused run's reason, which it keeps as its stage: `<code>: <text>`. */
function pauseOf({ state, stage }: RunView): JobView["pause"] {
  if (state !== "paused" || stage === null) return null;
  const end = stage.indexOf(": ");
  return end === -1
    ? null
    : { code: stage.slice(0, end), text: stage.slice(end + 2) };
}

/** What a job paused over a changed price asks, or null for any other. */
function newPriceOf({ run, position }: Job, left: number): JobView["newPrice"] {
  const { agreed, asked } = position.price;
  if (run.state !== "paused" || asked === null) return null;
  const { entryCost } = asked;
  return {
    entryMicroUsd: entryCost,
    wasMicroUsd: agreed,
    leftMicroUsd: entryCost === null ? null : entryCost * left,
  };
}

/**
 * Whether another job of its task may be in front of `job`: it moves, and
 * hasn't been given the turn.
 */
export const mayWait = ({ run, position }: Job): boolean =>
  position.turn !== "taken" &&
  (run.state === "queued" || run.state === "running");

/**
 * `job` as a list answers it, with the job `inFront` of it where there is one.
 * One that found another in front waits until it has looked again; one that
 * hasn't looked yet waits where it will find one.
 */
export function jobView(job: Job, inFront: LiveJob | null): JobView {
  const { run, input, position } = job;
  const progress = progressOf(position, input.entries.length);
  return {
    id: run.id,
    task: input.task,
    target: input.target,
    state: run.state,
    stopping: run.cancelRequested && run.state === "running",
    waitsForTurn:
      mayWait(job) && (position.turn === "waiting" || inFront !== null),
    pause: pauseOf(run),
    newPrice: newPriceOf(job, progress.left),
    error: run.state === "failed" ? run.error : null,
    runnerStopped: run.runnerStopped,
    noRunner: run.noRunner?.docs ?? null,
    startedBy: run.startedBy,
    startedAt: position.startedAt,
    endedAt: run.endedAt?.toISOString() ?? null,
    ...progress,
  };
}

/** A job read by its id: with what waits for a person, and its cost as the ledger has it now. */
export type JobDetail = JobView & {
  /** The suggestions it made that wait for a person now. */
  waitingForReview: number;
  /** Whether a model answered at a cost nobody knows, having no price. */
  unpriced: boolean;
  /**
   * What the caller may do about it: cancel it and, signed in, resume it; and
   * change budgets, keys and models.
   */
  maySteer: boolean;
  managesSettings: boolean;
  /** Whether the caller started it, so that its results are theirs to review. */
  startedByYou: boolean;
  /** Whether the job it waits behind is paused, so that both stand until that one is resumed or cancelled. */
  behindPaused: boolean;
};

/** What a job's detail says of whoever reads it. */
export type JobReader = Pick<
  JobDetail,
  "maySteer" | "managesSettings" | "startedByYou"
>;

/**
 * What the ledger says of the job `id` now, and never less than was saved with
 * its last entry: a job's rows are rolled up into the monthly totals in time
 * (`ledger/rollup.ts`), which name no job.
 */
export async function ledgerOfJob(
  db: PluginContext["db"],
  id: string,
  { startedAt, tally, costMicroUsd }: JobPosition
): Promise<Pick<JobDetail, "costMicroUsd" | "waitingForReview" | "unpriced">> {
  const rows = await jobRuns(db, { id, startedAt });
  return {
    costMicroUsd: Math.max(costMicroUsd, costOf(rows)),
    waitingForReview: await waitingOf(db, id, rows),
    unpriced: tally.unpriced > 0 || tallyOf(rows).unpriced > 0,
  };
}

/** `job` as its own route answers it. */
export async function jobDetail(
  db: PluginContext["db"],
  job: Job,
  inFront: LiveJob | null,
  reader: JobReader
): Promise<JobDetail> {
  return {
    ...jobView(job, inFront),
    ...(await ledgerOfJob(db, job.run.id, job.position)),
    ...reader,
    // Whose job is in front isn't said, only whether both stand until it moves.
    behindPaused: inFront?.run.state === "paused",
  };
}
