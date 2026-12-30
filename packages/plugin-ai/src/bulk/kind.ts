import {
  defineRunKind,
  NextlyError,
  type RunKind,
  type RunStepContext,
  type RunStepOutcome,
} from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

import { BULK_NEEDS, mayReadJob, maySteerJob } from "./access";
import { runEntry, type EntryEnd } from "./entry";
import {
  BULK_KIND,
  firstPosition,
  jobInputOf,
  jobPositionOf,
  type JobInput,
  type JobPosition,
} from "./job";
import { costOf, jobRunCount, jobRuns, modelAnswered } from "./ledger";
import { afterEntry, entryNow, failedCount } from "./progress";
import { waitsBehind } from "./queue";
import { bulkSiteOf, type BulkSite } from "./started";
import { keptBy } from "./suggestions";
import { ledgerOfJob, progressOf } from "./view";
import { outagePause } from "./words";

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

/**
 * What came of the entry whose turn it is. A step cut off before it was saved
 * may have done the entry: its run is then in the ledger beyond those counted,
 * and where it left a suggestion that still waits, the entry is done and no
 * model is asked again.
 */
async function entryEnd(
  site: BulkSite,
  { runId, runAs }: Step,
  job: JobInput,
  position: JobPosition,
  entryId: string
): Promise<EntryEnd> {
  if (runAs === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-bulk-step-without-starter" },
    });
  }
  const ofJob = { id: runId, startedAt: position.startedAt };
  if ((await jobRunCount(site.db, ofJob)) > position.runs) {
    const uncounted = (await jobRuns(site.db, ofJob)).slice(position.runs);
    if (await keptBy(site.db, uncounted, job.target, entryId)) {
      return { end: "done" };
    }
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
 * One step: one entry, run as the starter, and its place saved. The runner
 * works out from the longest step how many fit a pass, so a pass starts no
 * entry it can't finish. What an entry keeps, a suggestion and a ledger row,
 * is written by its own run, before the step is saved.
 */
async function takeStep(site: BulkSite, step: Step): Promise<Outcome> {
  const job = jobInputOf(step.input);
  const position = jobPositionOf(step.position);
  if (job === null || position === null) {
    throw NextlyError.internal({
      logContext: { reason: "ai-bulk-run-unreadable", runId: step.runId },
    });
  }
  const { startedAt } = position;
  const total = job.entries.length;

  if (
    await waitsBehind(site.runs, {
      id: step.runId,
      task: job.task,
      startedAt,
    })
  ) {
    return {
      ...at({ ...position, turn: "waiting" }, total, "waiting_for_its_turn"),
      retryAt: new Date(step.now.getTime() + TURN_RETRY_MS),
    };
  }
  // Said before any work, so the next step's look at the queue is made with
  // every other job able to read that this one has the turn.
  if (position.turn === "waiting") {
    return at({ ...position, turn: "taken" }, total, "running");
  }

  const index = entryNow(position, total);
  const entryId = index === null ? undefined : job.entries[index];
  if (index === null || entryId === undefined) {
    return finished(site, step.runId, position, total);
  }

  const end = await entryEnd(site, step, job, position, entryId);
  const rows = await jobRuns(site.db, { id: step.runId, startedAt });
  const spent = { runs: rows.length, costMicroUsd: costOf(rows) };
  const turn = "taken" as const;
  if (end.end === "pause") {
    return {
      ...at({ ...position, ...spent, turn }, total, "paused"),
      pause: { reason: end.reason },
    };
  }
  const own = rows.slice(position.runs);
  const after = afterEntry(
    { ...position, turn },
    index,
    end.end === "done"
      ? { end: "done", cached: own.at(-1)?.result === "cached" }
      : { ...end, answered: modelAnswered(own) },
    spent
  );
  if (after.outage) {
    return {
      ...at(after.position, total, "paused"),
      pause: {
        reason: outagePause(end.end === "failed" ? end.code : ""),
      },
    };
  }
  return entryNow(after.position, total) === null
    ? finished(site, step.runId, after.position, total)
    : at(after.position, total, "running");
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
        ...(await ledgerOfJob(site.db, { id, startedAt: position.startedAt })),
      },
    },
  };
}

/**
 * {@link takeStep}, its failure safe to show: a job keeps the message of what
 * stopped it, so one that isn't written to be read, as a database's or a
 * driver's isn't, is logged by its class and answered in fixed words.
 */
async function guardedStep(site: BulkSite, step: Step): Promise<Outcome> {
  try {
    return await takeStep(site, step);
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
        position: firstPosition(now),
        stage: "queued",
        counts: { entries: { done: 0, total: input.entries.length } },
      }),
    step: step => guardedStep(bulkSiteOf(runtime), step),
    maySteer: maySteerJob,
    // What it made is counts, codes and this package's own words for them.
    mayRead: mayReadJob,
  });
}
