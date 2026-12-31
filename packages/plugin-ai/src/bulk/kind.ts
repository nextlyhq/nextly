import {
  defineRunKind,
  describeAITask,
  NextlyError,
  type RunKind,
  type RunPauseReason,
  type RunStepContext,
  type RunStepOutcome,
} from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

import { BULK_NEEDS, mayReadJob, maySteerJob } from "./access";
import { hasRoom } from "./budgets";
import { runEntry, type EntryEnd } from "./entry";
import { mayRunInJob } from "./estimate";
import {
  BULK_KIND,
  firstPosition,
  jobInputOf,
  jobPositionOf,
  type JobInput,
  type JobPosition,
} from "./job";
import { costOf, jobRuns, stillCounted, tallyOf } from "./ledger";
import { entryCostNow, priceBefore } from "./price";
import {
  afterEntry,
  entryNow,
  failedCount,
  heldBack,
  heldPutBack,
} from "./progress";
import { waitsBehind } from "./queue";
import { bulkSiteOf, type BulkSite } from "./started";
import { keptBy } from "./suggestions";
import { ledgerOfJob, progressOf } from "./view";
import {
  budgetPause,
  NOT_FOR_JOBS_PAUSE,
  outagePause,
  pricePause,
  TOO_OLD_PAUSE,
  tooLongPause,
} from "./words";

/** How long a job waits before it asks again whether its turn has come. */
const TURN_RETRY_MS = 30_000;

type Step = RunStepContext<JobInput, JobPosition>;
type Outcome = RunStepOutcome<JobPosition>;

/** The job saved at `position`, going on. */
function at(position: JobPosition, total: number, stage: string): Outcome {
  return {
    position,
    stage,
    counts: {
      entries: { done: position.done + failedCount(position), total },
    },
  };
}

/** The job saved at `position`, paused until somebody resumes it. */
function paused(
  position: JobPosition,
  total: number,
  reason: RunPauseReason
): Outcome {
  return { ...at(position, total, "paused"), pause: { reason } };
}

/** What a step works with. */
interface Work {
  readonly site: BulkSite;
  readonly runtime: AIRuntime;
  readonly step: Step;
  readonly job: JobInput;
}

/**
 * What came of the entry whose turn it is. A step cut off before it was saved
 * may have done the entry: where a run of this job left the suggestion that
 * waits beside it, the entry is done and no model is asked again.
 */
async function entryEnd(
  { site, step: { runId, runAs }, job }: Work,
  entryId: string
): Promise<EntryEnd> {
  if (runAs === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-bulk-step-without-starter" },
    });
  }
  if (await keptBy(site.db, runId, job.target, entryId)) {
    return { end: "done" };
  }
  return runEntry(runAs, job, runId, entryId, error =>
    site.logger.error("An entry of a bulk AI job failed", {
      kind: "ai-bulk-entry-failed",
      runId,
      // Its class alone: a message may quote what was read.
      error: error instanceof Error ? error.name : typeof error,
    })
  );
}

/**
 * The job once an entry is behind it: going on with the next, or at its end.
 * Entries passed over for want of room in a budget are what is left then: they
 * are run after all where there is room again, else the job pauses with them
 * still to do.
 */
async function onFrom(work: Work, position: JobPosition): Promise<Outcome> {
  const { site, runtime, step, job } = work;
  const total = job.entries.length;
  if (entryNow(position, total) !== null) return at(position, total, "running");
  if (position.heldFor === null) {
    return finished(site, step.runId, position, total);
  }
  const back = heldPutBack(position);
  return (await hasRoom(
    site.db,
    runtime,
    job.task,
    step.runAs?.user.id ?? null
  ))
    ? at(back, total, "running")
    : paused(back, total, budgetPause(position.heldFor, step.now));
}

/** Whether an entry with a saved answer may still come: only a task whose answers are kept has any. */
const mayBeSaved = (job: JobInput): boolean =>
  describeAITask(job.task)?.declaration.cacheable === true;

/** Runs the entry whose turn it is, and says how the job goes on. */
async function takeEntry(
  work: Work,
  position: JobPosition,
  index: number,
  entryId: string
): Promise<Outcome> {
  const { site, step, job } = work;
  const total = job.entries.length;
  const end = await entryEnd(work, entryId);
  const rows = await jobRuns(site.db, {
    id: step.runId,
    startedAt: position.startedAt,
  });
  const tally = tallyOf(rows);
  const spent = { tally, costMicroUsd: costOf(rows) };
  if (end.end === "pause") {
    return paused({ ...position, ...spent }, total, end.reason);
  }
  if (end.end === "no-room") {
    return mayBeSaved(job)
      ? onFrom(work, heldBack(position, index, end.budget, spent))
      : paused(
          { ...position, ...spent },
          total,
          budgetPause(end.budget, step.now)
        );
  }
  const { tally: was } = position;
  const after = afterEntry(
    position,
    index,
    end.end === "done"
      ? { end: "done", cached: tally.saved > was.saved }
      : {
          end: "failed",
          code: end.code,
          inARow: end.inARow,
          answered: tally.answered > was.answered,
          unpriced: tally.unpriced > was.unpriced,
        },
    spent
  );
  if (!after.pause) return onFrom(work, after.position);
  return paused(after.position, total, pauseOfRow(end, step.now));
}

/** Why several failures alike in a row paused a job: entries too long for what a budget has left, or the provider. */
function pauseOfRow(last: EntryEnd, now: Date): RunPauseReason {
  if (last.end !== "failed") return outagePause("");
  return last.budget === undefined
    ? outagePause(last.code)
    : tooLongPause(last.budget, now);
}

/**
 * One step: one entry, run as the starter, and its place saved. The runner
 * works out from the longest step how many fit a pass, so a pass starts no
 * entry it can't finish. What an entry keeps, a suggestion and a ledger row,
 * is written by its own run, before the step is saved.
 *
 * Before the entry, its task is held to being one a job may run, since a
 * deployment can make it save drafts, or answer its caller alone, while a job
 * goes on. Then its cost now is held to what was agreed to: the model a
 * task's role is mapped to and its price can change while a job runs, and a job
 * then asks before it spends more.
 */
async function takeStep(
  site: BulkSite,
  runtime: AIRuntime,
  step: Step
): Promise<Outcome> {
  const job = jobInputOf(step.input);
  const position = jobPositionOf(step.position);
  if (job === null || position === null) {
    throw NextlyError.internal({
      logContext: { reason: "ai-bulk-run-unreadable", runId: step.runId },
    });
  }
  const total = job.entries.length;
  const own = {
    id: step.runId,
    task: job.task,
    startedAt: position.startedAt,
  };
  if (await waitsBehind(site.runs, own)) {
    return {
      ...at({ ...position, turn: "waiting" }, total, "waiting_for_its_turn"),
      retryAt: new Date(step.now.getTime() + TURN_RETRY_MS),
    };
  }
  // Said before any work, so the next step's look at the queue is made with
  // every other job able to read that this one has the turn.
  const taken: JobPosition = { ...position, turn: "taken" };
  if (position.turn === "waiting") return at(taken, total, "running");

  const work: Work = { site, runtime, step, job };
  const index = entryNow(position, total);
  const entryId = index === null ? undefined : job.entries[index];
  if (index === null || entryId === undefined) return onFrom(work, taken);

  // Here as well as in the package's own resume: `nextly jobs resume` asks a
  // kind who may resume its run, and nothing of the run.
  if (!stillCounted(position, step.now)) {
    return paused(taken, total, TOO_OLD_PAUSE);
  }

  // One gone from the site altogether is told by its run's own refusal.
  const task = describeAITask(job.task);
  if (task !== undefined && !mayRunInJob(task.declaration)) {
    return paused(taken, total, NOT_FOR_JOBS_PAUSE);
  }

  const price = priceBefore(
    position.price,
    await entryCostNow(site.db, runtime, job.task, step.now)
  );
  const priced: JobPosition = { ...taken, price };
  return price.asked === null
    ? takeEntry(work, priced, index, entryId)
    : paused(priced, total, pricePause(price.agreed, price.asked.entryCost));
}

/** The job's end, with its summary: what waits, what failed and why, and the whole cost. */
async function finished(
  site: BulkSite,
  id: string,
  position: JobPosition,
  total: number
): Promise<Outcome> {
  return {
    ...at(position, total, "done"),
    finished: {
      result: {
        ...progressOf(position, total),
        ...(await ledgerOfJob(site.db, id, position)),
      },
    },
  };
}

/**
 * {@link takeStep}, its failure safe to show: a job keeps the message of what
 * stopped it, so one that isn't written to be read, as a database's or a
 * driver's isn't, is logged by its class and answered in fixed words.
 */
async function guardedStep(
  site: BulkSite,
  runtime: AIRuntime,
  step: Step
): Promise<Outcome> {
  try {
    return await takeStep(site, runtime, step);
  } catch (error) {
    if (NextlyError.is(error)) throw error;
    site.logger.error("A step of a bulk AI job failed", {
      kind: "ai-bulk-step-failed",
      runId: step.runId,
      error: error instanceof Error ? error.name : typeof error,
    });
    throw NextlyError.serviceUnavailable({
      publicMessage:
        "The job stopped unexpectedly. What's done is kept. Resume it to go on.",
      logContext: { reason: "ai-bulk-step-failed" },
    });
  }
}

/**
 * The run kind of a job over many entries. Every step acts as the person who
 * started the job, or the API key they started it on, judged by core just
 * before it: once they no longer stand, or no longer hold both permissions, the
 * job stops with nothing done for its next entry.
 */
export function bulkRunKind(
  runtime: AIRuntime
): RunKind<JobInput, JobPosition> {
  return defineRunKind<JobInput, JobPosition>({
    kind: BULK_KIND,
    // Nobody whose sign-in carries claims of its own (a tenant, a plan): a
    // step has none, and an access rule could decide otherwise without them.
    runAs: { permissions: BULK_NEEDS },
    start: (input, { now }) =>
      Promise.resolve({
        position: firstPosition(now, input.entryCost),
        stage: "queued",
        counts: { entries: { done: 0, total: input.entries.length } },
      }),
    step: step => guardedStep(bulkSiteOf(runtime), runtime, step),
    maySteer: maySteerJob,
    // What it made is counts, codes and this package's own words for them.
    mayRead: mayReadJob,
  });
}
