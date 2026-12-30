import {
  defineJob,
  type JobDefinition,
  type PluginContext,
  type PluginSchedule,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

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

/** Where a pass that ran out of time stopped. */
interface Stopped {
  /** The last id it looked at, null before the first. */
  after: string | null;
}
const STOPPED: z.ZodType<Stopped> = z.object({
  after: z.string().max(36).nullable(),
});

/**
 * One pass of the clean-up: suggestions that have waited
 * {@link SUGGESTION_KEEP_DAYS} days, and those accepted
 * {@link ACCEPTED_KEEP_DAYS} days ago, taken away, a batch at a time, then
 * those whose field, or whose entry for good, is gone, looked at from the id
 * `from` on. Ends once none is left or `deadline` comes, and answers where it
 * stopped then, for the next pass to go on from. At least one batch is done,
 * however late the pass starts.
 */
export async function suggestionsPass(
  db: PluginContext["db"],
  now: Date,
  deadline: Date,
  from: string | null = null,
  batch: number = BATCH
): Promise<"done" | Stopped> {
  const outOfTime = () => Date.now() >= deadline.getTime();
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  for (;;) {
    const waited = await discardOlder(db, ago(SUGGESTION_KEEP_DAYS), batch);
    const kept = await forgetAccepted(db, ago(ACCEPTED_KEEP_DAYS), batch);
    if (waited < batch && kept < batch) break;
    if (outOfTime()) return { after: from };
  }
  let after = from;
  do {
    after = await discardLeftBehind(db, after, batch);
    if (after === null) return "done";
  } while (!outOfTime());
  return { after };
}

/** The clean-up as a job: a pass that runs out of time queues the next, from where it stopped. */
export function suggestionsCleanupJob(runtime: AIRuntime): JobDefinition {
  return defineJob({
    slug: SUGGESTIONS_CLEANUP_JOB,
    handler: async (input, context) => {
      const { db, jobs } = suggestionSiteOf(runtime);
      const pass = await suggestionsPass(
        db,
        context.now,
        context.deadline,
        STOPPED.safeParse(input).data?.after
      );
      if (pass !== "done") {
        await jobs.queue({ task: SUGGESTIONS_CLEANUP_JOB, input: pass });
      }
    },
  });
}
