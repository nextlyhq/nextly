/**
 * What a run's provider request says of how the run was asked, beside its
 * task and input: how it started and the bulk job it belongs to, as core
 * derived them at admission, and whether the caller asked for a new result
 * rather than a reused one. Core decides nothing on any of it: the first two
 * are attribution only, never authority, and the third is passed on as asked.
 *
 * @module domains/ai/run-asked
 */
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

/**
 * The provider request's account of how a run was asked: its attribution as
 * admitted, and `fresh` only when the caller asked for a new result, so a
 * request that didn't ask carries no such key.
 */
export function askedOfRun(
  args: AIRunFreshness,
  attribution: RunAttribution
): Pick<AIProviderRunRequest, "startedBy" | "jobId" | "fresh"> {
  return {
    // Derived by core at admission, never the caller's claim as given.
    startedBy: attribution.startedBy,
    jobId: attribution.jobId,
    // Passed on as asked, and only when asked: core acts on it nowhere.
    ...(args.fresh === true ? { fresh: true } : {}),
  };
}
