import {
  defineJob,
  NextlyError,
  type JobDefinition,
  type PluginSchedule,
} from "@nextlyhq/plugin-sdk";

import { updateRunResult } from "../ledger/record";
import type { AIRuntime } from "../runtime";

import { suggestionsOf, type SuggestionSite } from "./started";
import { acceptedExpiredBefore, openExpiredBefore } from "./states";
import {
  expiredSuggestions,
  isOpenNow,
  removeStillOpen,
  removeSuggestionsIn,
  type SuggestionRow,
} from "./store";

/** The clean-up job, and its nightly schedule. */
const SUGGESTIONS_CLEANUP_JOB = "ai:suggestions-cleanup";
export const SUGGESTIONS_CLEANUP_SCHEDULE: PluginSchedule = {
  slug: "ai-suggestions-cleanup-nightly",
  cron: "@daily",
  job: SUGGESTIONS_CLEANUP_JOB,
};

/** Suggestions read for one batch of the clean-up. */
const BATCH = 500;

/**
 * Removes one batch of expired suggestions, each guarded by the state it was
 * read in, and marks discarded the runs of the open ones it removed, in the
 * same transaction: a removal whose runs couldn't be settled is undone, so
 * the next pass finds those suggestions again and settles them then.
 */
async function removeExpired(
  db: SuggestionSite["db"],
  page: readonly SuggestionRow[]
): Promise<void> {
  // Open now includes a claim whose accept stopped mid-save: settled as
  // open, never as accepted.
  const open = page.filter(row => isOpenNow(row));
  const accepted = page.filter(row => row.state === "accepted");
  // Only the runs of the suggestions it removed: one a person accepted after
  // it was read stays, and its run is theirs to settle.
  await db.transaction(async tx => {
    const removed = new Set(
      await removeStillOpen(
        tx,
        open.map(row => row.id)
      )
    );
    for (const row of open) {
      if (row.runId !== null && removed.has(row.id)) {
        await updateRunResult(tx, row.runId, "discarded");
      }
    }
  });
  await removeSuggestionsIn(
    db,
    accepted.map(row => row.id),
    ["accepted"]
  );
}

/**
 * One clean-up pass: suggestions still open 30 days after they were made are
 * removed, their runs marked discarded, since nobody took them; accepted ones
 * are removed 13 months after they were accepted. A batch at a time, until
 * none is left ("done") or `deadline` passes ("more"). Each removal is
 * guarded by the state it was read in, so a suggestion accepted meanwhile is
 * kept, and a pass run twice removes nothing twice. `clock` answers the time,
 * the wall clock's unless given.
 */
export async function cleanUpSuggestions(
  site: Pick<SuggestionSite, "db">,
  now: Date,
  deadline: Date,
  batch: number = BATCH,
  clock: () => number = Date.now
): Promise<"done" | "more"> {
  const openBefore = openExpiredBefore(now);
  const acceptedBefore = acceptedExpiredBefore(now);
  for (;;) {
    if (clock() >= deadline.getTime()) return "more";
    const page = await expiredSuggestions(
      site.db,
      openBefore,
      acceptedBefore,
      batch
    );
    if (page.length === 0) return "done";
    await removeExpired(site.db, page);
    if (page.length < batch) return "done";
  }
}

/**
 * The clean-up as a job: each night's pass does what it can before the
 * deadline its run gives it, and queues the next pass for the rest. Refused
 * before the plugin has started, so a pass that couldn't run fails and is
 * retried rather than read as done.
 */
export function suggestionsCleanupJob(runtime: AIRuntime): JobDefinition {
  return defineJob({
    slug: SUGGESTIONS_CLEANUP_JOB,
    handler: async (_input, context) => {
      const site = suggestionsOf(runtime);
      if (site === undefined) {
        throw NextlyError.serviceUnavailable({
          publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
          logContext: { reason: "ai-suggestions-not-started" },
        });
      }
      const pass = await cleanUpSuggestions(
        site,
        context.now,
        context.deadline
      );
      if (pass === "more") {
        await site.jobs.queue({ task: SUGGESTIONS_CLEANUP_JOB, input: {} });
      }
    },
  });
}
