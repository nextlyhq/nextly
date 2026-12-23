/**
 * The trash's clean-up: removes for good every trashed item past its purge
 * date, thirty days after it was trashed.
 *
 * A sweep: an item comes due at an instant with no request attached, so
 * nothing is in a position to enqueue the removal; a queued sweep runs on
 * every pass of the jobs runner instead. When nothing is due it is one
 * indexed read. It is safe to run twice: a record already removed is not
 * there to remove again.
 *
 * @module domains/trash/trash-purge-job
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { defineJob, type JobDefinition } from "../jobs/job-registry";

import { purgeExpiredTrash } from "./trash-records";

const TRASH_PURGE_JOB = "trash:purge";

export function createTrashPurgeJob(deps: {
  adapter: () => Pick<DrizzleAdapter, "select" | "transaction" | "tableExists">;
  now?: () => Date;
}): JobDefinition {
  return defineJob({
    slug: TRASH_PURGE_JOB,
    sweep: true,
    // Bounded by the pass's deadline: a backlog larger than one pass is
    // removed a batch at a time across sweeps, and never holds up the jobs
    // queued behind it.
    handler: async (_input, context) => {
      await purgeExpiredTrash(
        deps.adapter(),
        (deps.now ?? (() => new Date()))(),
        context?.deadline
      );
    },
  });
}
