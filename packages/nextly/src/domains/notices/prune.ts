/**
 * Retention for notices: the Inbox keeps its own windows, removed after,
 * oldest first, in bounded batches.
 *
 * An item is kept 90 days after it was last recorded, a Done item a year after
 * it was marked Done, and an open alert for as long as it is open (the
 * condition is `deleteExpiredNotices`'s). The windows are fixed: the activity
 * log's `audit.retention` setting governs the activity log alone, so a site
 * that shortens or switches off that setting does not change how long its
 * people keep their Inbox.
 *
 * @module domains/notices/prune
 */
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import type { Logger } from "../../shared/types";
import { warnQuietly } from "../retention/safe-log";

import { deleteExpiredNotices, type NoticesPruneDb } from "./notices-service";

/** Rows removed per statement: small enough to keep each delete short. */
const NOTICE_PRUNE_BATCH = 500;

/** How often a write path or the scheduled drain offers the notices pass. */
export const NOTICES_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** Batches one pass may run, so a backlog is taken in turns. */
export const NOTICES_MAX_BATCHES_PER_RUN = 20;

/**
 * Remove notices past the Inbox's windows, at most `maxBatches` batches.
 *
 * Never throws: a retention pass is offered by ordinary writes, and a failure
 * here must not reach the write that offered it.
 *
 * @returns how many notices were removed, and whether a batch was started:
 *   a pass that started none (its time already spent) did no work, and its
 *   caller should give its turn back.
 */
export async function pruneNoticesSafely(
  deps: {
    db: NoticesPruneDb;
    now?: () => Date;
    logger?: Logger;
    /** Stop between batches once this passes: the drain's wall-clock promise. */
    deadline?: Date;
  },
  maxBatches: number
): Promise<{ removed: number; started: boolean }> {
  const now = deps.now ?? (() => new Date());
  // One reading for the whole pass, so every batch deletes by the same
  // cutoffs.
  const at = now();
  let removed = 0;
  let started = false;
  try {
    // A database from before notices has nothing to prune; passed over
    // without a warning on every pass.
    if (deps.db.tableExists && !(await deps.db.tableExists(NOTICES_TABLE))) {
      return { removed: 0, started: true };
    }
    for (let batch = 0; batch < maxBatches; batch += 1) {
      if (deps.deadline !== undefined && now() >= deps.deadline) break;
      started = true;
      const count = await deleteExpiredNotices(deps.db, at, NOTICE_PRUNE_BATCH);
      removed += count;
      if (count < NOTICE_PRUNE_BATCH) break;
    }
  } catch (error) {
    // A failure is a pass that ran: retrying at once would fail the same way.
    started = true;
    warnQuietly(deps.logger, "Notices retention pass failed", {
      error: error instanceof Error ? error.message : "unknown error",
    });
  }
  return { removed, started };
}
