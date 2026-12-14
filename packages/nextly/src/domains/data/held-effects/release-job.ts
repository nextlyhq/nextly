/**
 * The job a data run's end queues: what the run's writes held back, done
 * once.
 *
 * 1. Every cached read the run's writes made stale is expired in ONE flush:
 *    the union of what each write would have expired on its own commit.
 * 2. The run's rows are removed.
 * 3. `data.imported` is announced in process, once, with the run's id, kind,
 *    outcome and counts, and its handlers are waited for: this is the event
 *    plugins that keep bookkeeping in hooks (address claims, usage counts,
 *    problem lists) rebuild it from, the hooks themselves never having run
 *    for the run's entries.
 *
 * Queued in the transaction that marks the run's end, so it is owed exactly
 * when the run ends, and is done by the next jobs run even when the process
 * that ended the run is gone. Each step is safe to repeat, so a retried job
 * does no harm: expiring a tag twice only refreshes a page again, a removed
 * row is not there to remove, and a rebuild makes the same bookkeeping again.
 * Once the rows are removed a retry has nothing left to expire, and still
 * announces, which it must: the announcement is the last thing it does, and
 * the job is done only once every handler it set off has finished.
 *
 * @module domains/data/held-effects/release-job
 */
import { z } from "zod";

import { NextlyError } from "../../../errors";
import { getEventBus } from "../../../events/event-bus";
import type { CacheRevalidator } from "../../../revalidation/types";
import { defineJob, type JobDefinition } from "../../jobs/job-registry";

import { HELD_RELEASE_JOB, type DataImported } from "./end-held-run";
import {
  forgetHeldWrites,
  heldExpiries,
  type HeldDeleteDb,
  type HeldReadDb,
} from "./held-writes";

/**
 * The in-process event a run's end announces, once, after the cached reads
 * its writes made stale are expired. Its payload is {@link DataImported}.
 */
export const DATA_IMPORTED_EVENT = "data.imported";

/** The longest the job waits for the announcement's handlers. */
const MOST_HANDLER_WAIT_MS = 60_000;

/** Time kept before the job's deadline for it to return. */
const DEADLINE_MARGIN_MS = 2_000;

const count = z.object({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
});

/** The job's input, parsed at the boundary: a job's input is whatever its row holds. */
const releaseInput = z.object({
  runId: z.string().min(1),
  kind: z.string(),
  outcome: z.enum(["finished", "cancelled"]),
  collections: z.record(z.string(), count),
  singles: z.record(z.string(), count),
});

export interface HeldReleaseJobDeps {
  /** The site's database, asked for when the job runs. */
  db: () => HeldReadDb & HeldDeleteDb;
  /** The revalidator the app registered, or none (the CLI, a script). */
  revalidator: () => CacheRevalidator | undefined;
}

export function createHeldReleaseJob(
  deps: HeldReleaseJobDeps
): JobDefinition<DataImported> {
  return defineJob<DataImported>({
    slug: HELD_RELEASE_JOB,
    handler: async (stored, context) => {
      const imported = releaseInput.parse(stored);
      const db = deps.db();
      await expireOnce(db, imported.runId, deps.revalidator());
      await forgetHeldWrites(db, imported.runId);
      await announce(imported, context.deadline);
    },
  });
}

/**
 * Expire every cached read the run's writes made stale, in one flush, and
 * reject unless each tag expired or was recorded where every instance reads
 * it: one this process only kept is lost if it stops, so the job is tried
 * again until the expiry lands for good. Nothing where no revalidator is
 * registered, as for every other write.
 */
async function expireOnce(
  db: HeldReadDb,
  runId: string,
  revalidator: CacheRevalidator | undefined
): Promise<void> {
  if (revalidator === undefined) return;
  const intent = await heldExpiries(db, runId);
  if (intent === undefined) return;
  const kept = (await revalidator.flush([intent]))?.keptInProcess ?? [];
  if (kept.length > 0) {
    throw NextlyError.internal({
      logContext: {
        reason: "held-writes-expiry-kept-in-process",
        runId,
        kept: kept.length,
      },
    });
  }
}

/**
 * Announce the run in process, and wait for the handlers it set off, for at
 * most a minute and never past the job's deadline: the job is what keeps the
 * process alive for them on a host that stops it once the job returns.
 *
 * A handler still running when the wait ends refuses the job, so it is tried
 * again and announces again: reported done, it could be cut off with the
 * process, and nothing would be left owing the rebuild it was making. The
 * rows are gone by then, so a retry does nothing but announce.
 */
async function announce(imported: DataImported, deadline: Date): Promise<void> {
  const bus = getEventBus();
  const cause = Symbol(DATA_IMPORTED_EVENT);
  bus.runCaused(cause, () => bus.emit(DATA_IMPORTED_EVENT, imported));
  const left = deadline.getTime() - Date.now() - DEADLINE_MARGIN_MS;
  const settled = await bus.settleCaused(
    cause,
    Math.max(0, Math.min(MOST_HANDLER_WAIT_MS, left))
  );
  if (!settled) {
    throw NextlyError.internal({
      logContext: {
        reason: "data-imported-handlers-unfinished",
        runId: imported.runId,
      },
    });
  }
}
