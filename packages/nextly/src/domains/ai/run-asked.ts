/**
 * What a run's provider request says of how the run was asked, beside its
 * task and input: how it started and the bulk job it belongs to, as core
 * derived them at admission, and whether the caller asked for a new result
 * rather than a reused one. Core decides nothing on any of it: the first two
 * are attribution only, never authority, and the third is passed on as asked.
 *
 * @module domains/ai/run-asked
 */
import { NextlyError } from "../../errors/nextly-error";

import type { AIProviderRunRequest } from "./ai-contract";
import type { RunAttribution } from "./run-attribution";

/** @experimental What a run's caller may ask beyond its task. */
export interface AIRunFreshness {
  /**
   * @experimental Ask for a new result rather than a reused one. Optional,
   * false when left out. Core passes it to the provider as it is and decides
   * nothing on it; whether a provider reuses results at all is its own.
   */
  fresh?: boolean;
}

/** @experimental How far a run goes, and how long it may take. */
export interface AIRunBounds {
  /**
   * @experimental Ask only whether a saved answer exists for this run, and
   * call no model. The run is admitted exactly as a real one is (the same
   * permission, the same read and edit checks on the target, the same input
   * check, and its reads made as the caller), so a probe learns nothing a
   * run couldn't. Nothing is spent and nothing is recorded: no model call,
   * no usage event, and the provider writes no ledger row and no result.
   * The output is `{ cached: boolean }`. Not on a stream.
   */
  probe?: boolean;
  /**
   * @experimental The most the run may take, in milliseconds: a whole number
   * from 1 to {@link AI_RUN_DEADLINE_MOST_MS}. The provider holds its own
   * call to the lesser of this and its own limit, never more.
   */
  deadlineMs?: number;
}

/**
 * The most a caller may ask a run's `deadlineMs` to be: the longest a run's
 * reader stays open, past which nothing the run reads could be answered
 * anyway.
 */
const AI_RUN_DEADLINE_MOST_MS = 10 * 60_000;

/**
 * Refuse bounds a run can't be held to: a `probe` that isn't true or false,
 * or a `deadlineMs` that isn't a whole number of milliseconds within
 * {@link AI_RUN_DEADLINE_MOST_MS}. A precondition, asked at admission.
 */
export function checkRunBounds(args: AIRunBounds): void {
  if (args.probe !== undefined && typeof args.probe !== "boolean") {
    throw NextlyError.invalidInput({
      message: "An AI run's probe is true or false.",
    });
  }
  const deadline: unknown = args.deadlineMs;
  if (
    deadline !== undefined &&
    !(
      Number.isInteger(deadline) &&
      (deadline as number) >= 1 &&
      (deadline as number) <= AI_RUN_DEADLINE_MOST_MS
    )
  ) {
    throw NextlyError.invalidInput({
      message: `An AI run's deadlineMs is a whole number of milliseconds from 1 to ${AI_RUN_DEADLINE_MOST_MS}.`,
    });
  }
}

/**
 * The provider request's account of how a run was asked: its attribution as
 * admitted, `fresh` only when the caller asked for a new result, `probe`
 * only for a probe, and `deadlineMs` only where one was asked, so a request
 * that didn't ask carries no such key.
 */
export function askedOfRun(
  args: AIRunFreshness & AIRunBounds,
  attribution: RunAttribution
): Pick<
  AIProviderRunRequest,
  "startedBy" | "jobId" | "fresh" | "probe" | "deadlineMs"
> {
  return {
    // Derived by core at admission, never the caller's claim as given.
    startedBy: attribution.startedBy,
    jobId: attribution.jobId,
    // Passed on as asked, and only when asked: core acts on it nowhere.
    ...(args.fresh === true ? { fresh: true } : {}),
    // Checked at admission (`checkRunBounds`).
    ...(args.probe === true ? { probe: true } : {}),
    ...(args.deadlineMs === undefined ? {} : { deadlineMs: args.deadlineMs }),
  };
}
