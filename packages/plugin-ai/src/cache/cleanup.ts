import {
  defineJob,
  NextlyError,
  type JobDefinition,
  type PluginContext,
  type PluginSchedule,
} from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

import { cacheOf } from "./started";
import { removeUnused } from "./store";

/** How many days a kept answer stays after it was last used. */
export const CACHE_KEEP_DAYS = 90;

/** The clean-up's job, and the schedule that runs it each night. */
export const CACHE_CLEANUP_JOB = "ai:cache-cleanup";
export const CACHE_CLEANUP_SCHEDULE: PluginSchedule = {
  slug: "ai-cache-cleanup-nightly",
  cron: "@daily",
  job: CACHE_CLEANUP_JOB,
};

/** Answers removed in one batch of the clean-up. */
const BATCH = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The time before which an answer last used is removed at `now`. */
export function unusedBefore(now: Date): Date {
  return new Date(now.getTime() - CACHE_KEEP_DAYS * DAY_MS);
}

/**
 * One pass of the clean-up: answers not used in the last
 * {@link CACHE_KEEP_DAYS} days removed, a batch at a time, until none is
 * left or `deadline` comes. At least one batch is removed, however late the
 * pass starts, so passes always move on. Answers "more" when the deadline
 * came first; the next pass carries on from what is left, so it needs no
 * cursor. `clock` answers the time, the wall clock's unless given.
 */
export async function cleanupPass(
  db: PluginContext["db"],
  now: Date,
  deadline: Date,
  clock: () => number = Date.now
): Promise<"done" | "more"> {
  const before = unusedBefore(now);
  for (;;) {
    const removed = await removeUnused(db, before, BATCH);
    if (removed < BATCH) return "done";
    if (clock() >= deadline.getTime()) return "more";
  }
}

/**
 * The clean-up as a job: each night's pass does what it can before the
 * deadline its run gives it, and queues the next pass for the rest. Refused
 * before the plugin has started, so a pass that couldn't run fails and is
 * retried rather than read as done.
 */
export function cacheCleanupJob(runtime: AIRuntime): JobDefinition {
  return defineJob({
    slug: CACHE_CLEANUP_JOB,
    handler: async (_input, context) => {
      const site = cacheOf(runtime);
      if (site === undefined) {
        throw NextlyError.serviceUnavailable({
          publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
          logContext: { reason: "ai-cache-not-started" },
        });
      }
      const pass = await cleanupPass(site.db, context.now, context.deadline);
      if (pass === "more") {
        await site.jobs.queue({ task: CACHE_CLEANUP_JOB, input: {} });
      }
    },
  });
}
