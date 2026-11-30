/**
 * Carry the notices written before the Inbox had tabs over to them, once,
 * as `nextly migrate`'s core step adds the columns.
 *
 * - Release notices become alerts, and critical ones: the release kinds are
 *   the site problems recorded before alerts existed. Whether each is still
 *   open is not decided here, which would mean reading release state from the
 *   migration: an alert is checked against its release the first time its
 *   person's open alerts are read, and fixed then if the release has been
 *   sorted since (the kinds' `resolve`).
 * - Every other notice is already right: the column's default lists it in
 *   For you, which is where workflow notices belong, with its read state as
 *   it was.
 * - `updated_at`, the order the Inbox pages in, starts as each notice's
 *   `created_at`. The column's database default (the epoch) marks the rows
 *   the column was added to, since no notice is ever written at the epoch.
 *
 * Idempotent: each statement touches only rows not yet carried over, so a
 * second run changes nothing, and no row a current write made is touched.
 *
 * @module domains/notices/fill-existing-notices
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { and, inArray, lt, ne, or, eq } from "drizzle-orm";

import { noticesTables } from "../../schemas/notices";
import { affectedRowCount } from "../../shared/lib/affected-row-count";

/**
 * The kinds that reported site problems before notices had an intent. Their
 * rows, and only theirs, were written as alerts' would be now. Fixed history:
 * a kind added since writes its intent itself.
 */
const KINDS_WRITTEN_AS_ALERTS = ["releases.stopped", "releases.overdue"];

/** The slice of a Drizzle handle the fill uses. */
interface UpdateCapable {
  update(table: unknown): {
    set(data: unknown): { where(condition: unknown): Promise<unknown> };
  };
}

/**
 * Carry existing notices over to the Inbox's tabs and order.
 *
 * @returns how many rows changed
 */
export async function fillExistingNotices(
  db: unknown,
  dialect: SupportedDialect
): Promise<number> {
  const { nextlyNotices: t } = noticesTables(dialect);
  const handle = db as UpdateCapable;
  const alerts = await handle
    .update(t)
    .set({ intent: "operational", critical: true })
    .where(
      and(
        inArray(t.kind, KINDS_WRITTEN_AS_ALERTS),
        or(ne(t.intent, "operational"), eq(t.critical, false))
      )
    );
  const ordered = await handle
    .update(t)
    .set({ updatedAt: t.createdAt })
    .where(lt(t.updatedAt, t.createdAt));
  return affectedRowCount(alerts, dialect) + affectedRowCount(ordered, dialect);
}
