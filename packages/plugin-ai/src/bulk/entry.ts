import {
  aiTaskStatusAs,
  NextlyError,
  runAITaskAs,
  type RunAsCaller,
  type RunPauseReason,
} from "@nextlyhq/plugin-sdk";

import type { BudgetNamed } from "../pipeline/errors";

import type { JobInput } from "./job";
import {
  ANSWER_UNUSABLE,
  FAILED_UNEXPECTEDLY,
  PRICE_PAUSE,
  TOO_LONG,
  UNAVAILABLE_PAUSE,
} from "./words";

/**
 * The most one entry's run may take. A step is given a minute at most, a
 * fifth of the shortest time limit a serverless host has, so this leaves it a
 * quarter of that to read the entry and to keep the result.
 */
const ENTRY_MOST_MS = 45_000;

/** What came of one entry's run. */
export type EntryEnd =
  | { readonly end: "done" }
  | {
      readonly end: "failed";
      readonly code: string;
      /** Whether several in a row say it is no fault of their entries. */
      readonly inARow: boolean;
      /** The budget it was too long for, where that is why. */
      readonly budget?: BudgetNamed;
    }
  /** A budget has no room for an entry, whatever its length. */
  | { readonly end: "no-room"; readonly budget: BudgetNamed }
  | { readonly end: "pause"; readonly reason: RunPauseReason };

/** The codes of a run whose caller no longer stands. */
const CALLER_FELL: ReadonlySet<string> = new Set([
  "AUTH_REQUIRED",
  "TOKEN_EXPIRED",
  "AI_CALLER_NO_LONGER_STANDS",
]);

/** The codes of a run its provider failed. */
const PROVIDER_FAILED: ReadonlySet<string> = new Set([
  "AI_PROVIDER_REFUSED",
  "AI_PROVIDER_TIMED_OUT",
  "AI_PROVIDER_UNREACHABLE",
  "AI_PROVIDER_FAILED",
]);

/** The codes of an entry the caller may not have, or of a right they lost. */
const NOT_THEIRS: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NOT_FOUND",
  "AI_TARGET_NOT_FOUND",
]);

/**
 * Whether the site still has the job's task. Refuses to go on where `caller`
 * may no longer run it on the job's collection at all: every entry left would
 * be refused the same way.
 */
async function taskStillTheirs(
  caller: RunAsCaller,
  { task, target }: Pick<JobInput, "task" | "target">
): Promise<boolean> {
  const status = await aiTaskStatusAs(caller, task, {
    collection: target.collection,
  });
  if (status?.reason !== "missing-permission") return status !== undefined;
  throw new NextlyError({
    code: "FORBIDDEN",
    publicMessage: `This job stopped: the person who started it, or the API key they started it on, no longer holds "${status.permission ?? "the permission it needs"}".`,
    logContext: { reason: "ai-bulk-starter-lost-a-right" },
  });
}

/** The stop of a job whose starter no longer stands. */
function starterFell(): NextlyError {
  return new NextlyError({
    code: "AI_CALLER_NO_LONGER_STANDS",
    statusCode: 401,
    publicMessage:
      "This job stopped: the person who started it, or the API key they started it on, can no longer run it. What's done is kept.",
    logContext: { reason: "ai-bulk-starter-no-longer-stands" },
  });
}

/** Whose budget a used-up refusal names: the site's where it says none. */
function budgetOf(error: NextlyError): BudgetNamed {
  const budget = error.logContext?.["budget"];
  return budget === "person" || budget === "task" ? budget : "site";
}

/**
 * What a run's failure means to its job. Some are of the one entry, which
 * fails while the job goes on: one too long for what a budget has left is,
 * where one of the task's usual length still fits. Some are of the whole job,
 * where every entry left would end alike: it pauses, for somebody to put right
 * and resume, and the entry is still to do. One whose caller no longer stands,
 * or lost a right the job needs, is thrown: the job stops, and says so in
 * words of its own, since a run's refusal of its caller says nothing of why.
 */
export async function endOfFailure(
  error: unknown,
  caller: RunAsCaller,
  job: Pick<JobInput, "task" | "target">
): Promise<Exclude<EntryEnd, { end: "done" }>> {
  const failed = (code: string, inARow = false) =>
    ({ end: "failed", code, inARow }) as const;
  if (!NextlyError.is(error)) return failed(FAILED_UNEXPECTEDLY);
  const code = String(error.code);
  if (CALLER_FELL.has(code)) throw starterFell();
  if (PROVIDER_FAILED.has(code)) return failed(code, true);
  if (code === "AI_BUDGET_USED_UP") {
    const budget = budgetOf(error);
    return error.logContext?.["measured"] === true
      ? { ...failed(TOO_LONG, true), budget }
      : { end: "no-room", budget };
  }
  if (code === "AI_MODEL_NOT_PRICED") {
    return { end: "pause", reason: PRICE_PAUSE };
  }
  if (NOT_THEIRS.has(code)) {
    // With the task gone from the site, every entry would seem to be missing.
    return (await taskStillTheirs(caller, job))
      ? failed(code)
      : { end: "pause", reason: UNAVAILABLE_PAUSE };
  }
  // Core's own check of the answer: the run was paid for, and nothing kept.
  if (code === "EXTERNAL_SERVICE_ERROR") return failed(ANSWER_UNUSABLE);
  // The site can't do what the task asks yet: no model for its role, AI
  // turned off, or settings that can't be read.
  if (error.statusCode === 503) {
    return { end: "pause", reason: UNAVAILABLE_PAUSE };
  }
  return error.statusCode >= 500 ? failed(FAILED_UNEXPECTEDLY) : failed(code);
}

/** Runs the job's task on one entry, as its starter, for the job `jobId`. */
export async function runEntry(
  caller: RunAsCaller,
  job: JobInput,
  jobId: string,
  entryId: string,
  told: (error: unknown) => void
): Promise<EntryEnd> {
  try {
    await runAITaskAs(caller, {
      task: job.task,
      // None: see `JobInput`.
      input: {},
      target: { ...job.target, id: entryId },
      jobId,
      deadlineMs: ENTRY_MOST_MS,
    });
    return { end: "done" };
  } catch (error) {
    const end = await endOfFailure(error, caller, job);
    if (end.end === "failed" && end.code === FAILED_UNEXPECTEDLY) told(error);
    return end;
  }
}
