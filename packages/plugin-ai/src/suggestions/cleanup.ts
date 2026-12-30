import {
  defineJob,
  type JobDefinition,
  type PluginContext,
  type PluginSchedule,
} from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

import { suggestionSiteOf } from "./keep";
import { discardLeftBehind, discardOlder, forgetAccepted } from "./store";

/** How many days a suggestion waits for a person before it is taken away. */
export const SUGGESTION_KEEP_DAYS = 30;

/** How many days an accepted one is kept, as the record of who accepted it: thirteen months. */
export const ACCEPTED_KEEP_DAYS = 396;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Suggestions taken away in one batch of the clean-up. */
const BATCH = 200;

/** The clean-up's job, and the schedule that runs it each night. */
const SUGGESTIONS_CLEANUP_JOB = "ai:suggestions-cleanup";
export const SUGGESTIONS_CLEANUP_SCHEDULE: PluginSchedule = {
  slug: "ai-suggestions-cleanup-nightly",
  cron: "@daily",
  job: SUGGESTIONS_CLEANUP_JOB,
};

/**
 * One pass of the clean-up: suggestions that have waited
 * {@link SUGGESTION_KEEP_DAYS} days, and those accepted
 * {@link ACCEPTED_KEEP_DAYS} days ago, taken away, a batch at a time, until none
 * is left or `deadline` comes. At least one batch goes, however late the pass
 * starts, and the next pass carries on from what is left. Then those whose
 * field, or whose entry for good, is gone: what a pass has no time to look at
 * is looked at the next night.
 */
export async function suggestionsPass(
  db: PluginContext["db"],
  now: Date,
  deadline: Date,
  clock: () => number = Date.now
): Promise<"done" | "more"> {
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  for (;;) {
    const waited = await discardOlder(db, ago(SUGGESTION_KEEP_DAYS), BATCH);
    const kept = await forgetAccepted(db, ago(ACCEPTED_KEEP_DAYS), BATCH);
    if (waited < BATCH && kept < BATCH) break;
    if (clock() >= deadline.getTime()) return "more";
  }
  for (let after: string | null = null; clock() < deadline.getTime(); ) {
    after = await discardLeftBehind(db, after, BATCH);
    if (after === null) break;
  }
  return "done";
}

/** The clean-up as a job: a pass that runs out of time queues the next. */
export function suggestionsCleanupJob(runtime: AIRuntime): JobDefinition {
  return defineJob({
    slug: SUGGESTIONS_CLEANUP_JOB,
    handler: async (_input, context) => {
      const { db, jobs } = suggestionSiteOf(runtime);
      const pass = await suggestionsPass(db, context.now, context.deadline);
      if (pass === "more") {
        await jobs.queue({ task: SUGGESTIONS_CLEANUP_JOB, input: {} });
      }
    },
  });
}
