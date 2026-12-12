/**
 * The two stored times the scheduled-work rule reads, and their writers.
 *
 * Both live in the `nextly_meta` key/value table, as the retention passes'
 * last-run times do (`domains/retention/gate.ts`), so they need no table of
 * their own. Each value is the instant as ISO text, stored as every other
 * meta value is (`JSON.stringify` through the table's own columns).
 *
 * - When the last jobs pass started: written by `runJobsPass` as it starts,
 *   whichever trigger called it, before it claims anything.
 * - When the site first started: written once, by the first start, and kept;
 *   a site that existed before this was recorded writes it on its next start.
 *
 * A leaf: it imports nothing from the jobs domain, so the runner can import it
 * without a cycle.
 *
 * @module domains/health/scheduled-work-times
 */

import type {
  SelectOptions,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";

import { getNextlyLogger } from "../../observability/logger";
import type { MetaService } from "../meta/services/meta-service";

/** The `nextly_meta` key holding when the last jobs pass started. */
export const JOBS_LAST_PASS_STARTED_AT_KEY = "jobs.lastPassStartedAt";

/** The `nextly_meta` key holding when the site first started. */
export const SITE_FIRST_STARTED_AT_KEY = "site.firstStartedAt";

const META_TABLE = "nextly_meta";

/**
 * The statements recording a pass's start needs: the jobs pass's own database
 * surface (`JobsPassDatabase`) satisfies it, so the runner hands over the
 * handle it already has.
 */
export interface PassStartWriter {
  select(table: string, options?: SelectOptions): Promise<unknown[]>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<number>;
  insert(table: string, data: Record<string, unknown>): Promise<unknown>;
}

const PASS_START_ROW: WhereClause = {
  and: [{ column: "key", op: "=", value: JOBS_LAST_PASS_STARTED_AT_KEY }],
};

/**
 * Write that a jobs pass started at `now`.
 *
 * One update on every pass but the first; the first finds no row and inserts
 * it. Two passes inserting it at once both mean "a pass started now", so the
 * one the primary key refuses has nothing left to record. Any other failure
 * is thrown.
 */
async function writeJobsPassStarted(
  db: PassStartWriter,
  now: Date
): Promise<void> {
  // The value is the instant to the millisecond, so it differs on every pass:
  // MySQL counts changed rows rather than matched ones, and a value that did
  // not change would read as no row updated.
  const stamp = { value: JSON.stringify(now.toISOString()), updated_at: now };
  if ((await db.updateCount(META_TABLE, stamp, PASS_START_ROW)) > 0) return;
  try {
    await db.insert(META_TABLE, {
      key: JOBS_LAST_PASS_STARTED_AT_KEY,
      ...stamp,
    });
  } catch (error) {
    // Refused because another pass inserted the row since the update above:
    // its time is as recent as this one, and stands. Without that row, the
    // insert failed for another reason, which is passed on.
    const rows = await db.select(META_TABLE, {
      columns: ["key"],
      where: PASS_START_ROW,
      limit: 1,
    });
    if (rows.length === 0) throw error;
  }
}

/** Whether this process has already said that a pass start went unrecorded. */
let passStartFailureLogged = false;

/**
 * Record that a jobs pass started, at the pass's own clock (`options.now`,
 * as `runJobsPass` takes it), else now. Never throws.
 *
 * A record that fails never stops the pass: refusing the work over it would
 * stop the very runner the record watches. It is said once per process in the
 * server log, through Nextly's logger (which masks what it writes), since
 * until it is recorded the health read may call a running trigger late. Once,
 * because every pass would otherwise repeat it.
 */
export async function recordJobsPassStarted(
  db: PassStartWriter,
  options?: { now?: () => Date }
): Promise<void> {
  try {
    await writeJobsPassStarted(db, options?.now?.() ?? new Date());
  } catch (error) {
    if (passStartFailureLogged) return;
    passStartFailureLogged = true;
    try {
      getNextlyLogger().warn({
        kind: "jobs-pass-start-not-recorded",
        message:
          "A jobs pass could not record when it started; it ran anyway, but the scheduled-work check may call the jobs trigger late until a pass records it",
        error: error instanceof Error ? error.message : String(error),
      });
    } catch {
      // A logger that fails cannot be reported through itself, and must not
      // fail the pass.
    }
  }
}

/**
 * Record when the site first started, unless a start already has.
 *
 * Read first, so every start after the first writes nothing; the write is a
 * conditional insert, so two servers making the first start at once keep one
 * time, the first to land.
 */
export async function recordSiteFirstStarted(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  now: Date
): Promise<void> {
  const entry = await meta.getEntry(SITE_FIRST_STARTED_AT_KEY);
  if (entry.present) return;
  await meta.insertIfAbsent(SITE_FIRST_STARTED_AT_KEY, now.toISOString());
}

/**
 * A stored time read back as an instant, or `null` when it is absent or not
 * one: a value nothing here wrote is treated as never recorded rather than
 * trusted.
 */
export function storedInstant(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}
