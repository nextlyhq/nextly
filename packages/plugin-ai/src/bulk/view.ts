import type { PluginContext, RunView } from "@nextlyhq/plugin-sdk";

import {
  jobInputOf,
  jobPositionOf,
  type JobInput,
  type JobPosition,
  type JobTarget,
  type JobTask,
} from "./job";
import { costOf, hasUnpriced, jobRuns } from "./ledger";
import { failedCount } from "./progress";
import { waitingOf } from "./suggestions";
import { failureWords } from "./words";

/** Why some entries failed: how many, what they cost, and the reason in plain words. */
export type JobFailure = {
  code: string;
  why: string;
  entries: number;
  costMicroUsd: number;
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
  /** Why it stopped before its end, where it did. */
  error: string | null;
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

/** `job` as a list answers it. */
export function jobView({ run, input, position }: Job): JobView {
  return {
    id: run.id,
    task: input.task,
    target: input.target,
    state: run.state,
    stopping: run.cancelRequested && run.state === "running",
    waitsForTurn:
      position.turn === "waiting" &&
      (run.state === "queued" || run.state === "running"),
    pause: pauseOf(run),
    error: run.state === "failed" ? run.error : null,
    noRunner: run.noRunner?.docs ?? null,
    startedBy: run.startedBy,
    startedAt: position.startedAt,
    endedAt: run.endedAt?.toISOString() ?? null,
    ...progressOf(position, input.entries.length),
  };
}

/** A job read by its id: with what waits for a person, and its cost as the ledger has it now. */
export type JobDetail = JobView & {
  /** The suggestions it made that wait for a person now. */
  waitingForReview: number;
  /** Whether a model answered at a cost nobody knows, having no price. */
  unpriced: boolean;
  /** What the caller may do about it: cancel and resume it, and change budgets, keys and models. */
  maySteer: boolean;
  managesSettings: boolean;
};

/** What the ledger says of a job now. */
export async function ledgerOfJob(
  db: PluginContext["db"],
  job: { readonly id: string; readonly startedAt: string }
): Promise<Pick<JobDetail, "costMicroUsd" | "waitingForReview" | "unpriced">> {
  const rows = await jobRuns(db, job);
  return {
    costMicroUsd: costOf(rows),
    waitingForReview: await waitingOf(db, rows),
    unpriced: hasUnpriced(rows),
  };
}

/** `job` as its own route answers it. */
export async function jobDetail(
  db: PluginContext["db"],
  job: Job,
  may: Pick<JobDetail, "maySteer" | "managesSettings">
): Promise<JobDetail> {
  const { startedAt } = job.position;
  return {
    ...jobView(job),
    ...(await ledgerOfJob(db, { id: job.run.id, startedAt })),
    ...may,
  };
}
