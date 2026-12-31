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
 *   `created_at`. It is empty only on the rows the column was added to, since
 *   every write sets it.
 *
 * Idempotent: each statement touches only rows not yet carried over, so a
 * second run changes nothing, and no row a current write made is touched.
 *
 * @module domains/notices/fill-existing-notices
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { and, count, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";

import { noticesTables } from "../../schemas/notices";

/**
 * The kinds that reported site problems before notices had an intent. Their
 * rows, and only theirs, were written as alerts' would be now. Fixed history:
 * a kind added since writes its intent itself.
 */
const KINDS_WRITTEN_AS_ALERTS = ["releases.stopped", "releases.overdue"];

/** The slice of a Drizzle handle the fill uses. */
interface FillCapable {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): Promise<Array<{ rows: unknown }>>;
    };
  };
  update(table: unknown): {
    set(data: unknown): { where(condition: unknown): Promise<unknown> };
  };
}

/**
 * Carry existing notices over to the Inbox's tabs and order.
 *
 * @returns how many notices were carried over, each once though a release
 *   notice is changed by both statements
 */
export async function fillExistingNotices(
  db: unknown,
  dialect: SupportedDialect
): Promise<number> {
  const { t, notYetAlerts, unordered } = fromBeforeTheTabs(dialect);
  const handle = db as FillCapable;
  // Counted before the writes, as rows either statement will change.
  const carried = await countNoticesToCarry(db, dialect);
  await handle
    .update(t)
    .set({ intent: "operational", critical: true })
    .where(notYetAlerts);
  // SQLite keeps `created_at` in seconds and `updated_at` in milliseconds.
  const createdAt =
    dialect === "sqlite" ? sql`${t.createdAt} * 1000` : t.createdAt;
  await handle.update(t).set({ updatedAt: createdAt }).where(unordered);
  return carried;
}

/** How many notices `fillExistingNotices` would carry over. */
export async function countNoticesToCarry(
  db: unknown,
  dialect: SupportedDialect
): Promise<number> {
  const { t, notYetAlerts, unordered } = fromBeforeTheTabs(dialect);
  const [found] = await (db as FillCapable)
    .select({ rows: count() })
    .from(t)
    .where(or(notYetAlerts, unordered));
  return Number(found?.rows ?? 0);
}

/** The notices table, and the two conditions a notice from before the tabs meets. */
function fromBeforeTheTabs(dialect: SupportedDialect) {
  const { nextlyNotices: t } = noticesTables(dialect);
  return {
    t,
    notYetAlerts: and(
      inArray(t.kind, KINDS_WRITTEN_AS_ALERTS),
      or(ne(t.intent, "operational"), eq(t.critical, false))
    ),
    unordered: isNull(t.updatedAt),
  };
}
