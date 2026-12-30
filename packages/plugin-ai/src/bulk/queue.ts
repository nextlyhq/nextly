import type { PluginContext, RunView } from "@nextlyhq/plugin-sdk";

import {
  BULK_KIND,
  jobInputOf,
  jobPositionOf,
  type JobPosition,
  type JobTask,
} from "./job";

/** The runs a job's queue is read from. */
export type Runs = Pick<PluginContext["services"]["runs"], "list">;

/** A page of runs, the most one read answers. */
const PAGE = 100;

/** A job that isn't over, as its queue is worked out from. */
export interface LiveJob {
  readonly run: RunView;
  readonly task: JobTask;
  readonly position: JobPosition;
}

const sameTask = (a: JobTask, b: JobTask): boolean =>
  a.owner === b.owner && a.name === b.name;

/** The jobs of `task` that aren't over: queued, running or paused. */
export async function liveJobs(
  runs: Runs,
  task: JobTask
): Promise<readonly LiveJob[]> {
  const live: LiveJob[] = [];
  for (let last: RunView | undefined; ; ) {
    const page = await runs.list({
      kind: BULK_KIND,
      states: ["queued", "running", "paused"],
      limit: PAGE,
      ...(last === undefined
        ? {}
        : { after: { queuedAt: last.queuedAt, id: last.id } }),
    });
    for (const run of page) {
      const input = jobInputOf(run.input);
      const position = jobPositionOf(run.position);
      if (input !== null && position !== null && sameTask(input.task, task)) {
        live.push({ run, task: input.task, position });
      }
    }
    last = page.at(-1);
    if (last === undefined || page.length < PAGE) return live;
  }
}

/** Whether `a` was started before `b`; of two at one instant, the lower id. */
export function startedBefore(
  a: { readonly id: string; readonly startedAt: string },
  b: { readonly id: string; readonly startedAt: string }
): boolean {
  return a.startedAt === b.startedAt
    ? a.id < b.id
    : a.startedAt < b.startedAt;
}

/**
 * Whether a job has its task's turn, as another job reads it: it was given
 * the turn, or a runner took it up and it hasn't said that it waits.
 */
function hasTurn({ run, position }: LiveJob): boolean {
  return (
    position.turn === "taken" ||
    (position.turn === "new" && run.state !== "queued")
  );
}

/**
 * Whether the job `own` waits behind another of its task: one started before
 * it that isn't over, or one started after it that already has the turn. A
 * paused job keeps its turn until it is resumed or cancelled.
 *
 * One job of a task works at a time with no lock of its own, because a runner
 * marks a run as running before its first step reads this. Of two jobs that
 * come at once, each finds the other: the later one waits, and the earlier
 * one waits too until the later has said that it does.
 */
export async function waitsBehind(
  runs: Runs,
  own: Queued
): Promise<boolean> {
  return (await jobInFront(runs, own)) !== null;
}

/** A job's place in its task's queue. */
interface Queued {
  readonly id: string;
  readonly task: JobTask;
  readonly startedAt: string;
}

/** The job `own` waits behind, or null where it waits for none: the one with the turn, else the first of those before it. */
export async function jobInFront(
  runs: Runs,
  own: Queued
): Promise<LiveJob | null> {
  return frontOf(await liveJobs(runs, own.task), own);
}

/** The job of `live`, its task's jobs that aren't over, that `own` waits behind, or null. */
export function frontOf(
  live: readonly LiveJob[],
  own: Omit<Queued, "task">
): LiveJob | null {
  const place = ({ run, position }: LiveJob) => ({
    id: run.id,
    startedAt: position.startedAt,
  });
  const before = live
    .filter(
      each =>
        each.run.id !== own.id &&
        (startedBefore(place(each), own) || hasTurn(each))
    )
    .sort((a, b) => (startedBefore(place(a), place(b)) ? -1 : 1));
  return before.find(hasTurn) ?? before[0] ?? null;
}
