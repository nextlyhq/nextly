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

import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";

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
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<number>;
  insert(table: string, data: Record<string, unknown>): Promise<unknown>;
}

/**
 * Record that a jobs pass started, at the pass's own clock (`options.now`,
 * as `runJobsPass` takes it), else now.
 *
 * One update on every pass but the first; the first finds no row and inserts
 * it. Two passes inserting it at once both mean "a pass started now", so the
 * one the primary key refuses has nothing left to record. A failed update
 * (no table, no connection) is the caller's to handle.
 */
export async function recordJobsPassStarted(
  db: PassStartWriter,
  options?: { now?: () => Date }
): Promise<void> {
  const now = options?.now?.() ?? new Date();
  // `updated_at` moves with every write, so MySQL, which counts changed rows
  // rather than matched ones, still counts the row as updated.
  const stamp = { value: JSON.stringify(now.toISOString()), updated_at: now };
  const updated = await db.updateCount(META_TABLE, stamp, {
    and: [{ column: "key", op: "=", value: JOBS_LAST_PASS_STARTED_AT_KEY }],
  });
  if (updated > 0) return;
  try {
    await db.insert(META_TABLE, {
      key: JOBS_LAST_PASS_STARTED_AT_KEY,
      ...stamp,
    });
  } catch {
    // The update above reached the table and matched nothing, so a refused
    // insert is another pass that inserted the row in between: its time is
    // as recent as this one, and stands.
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
