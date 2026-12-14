/**
 * The mark a held copy leaves in its own database, so that what it left
 * waiting is held whichever site starts on that database next.
 *
 * A held site fans its webhook events out and holds the deliveries in its
 * drains, but an event recorded outside a request waits for the next drain.
 * Were a site that is not held, such as a deploy that agrees with the stamp
 * again, to start before that drain, it would fan the event out and send it:
 * held mode would have ended by sending what it kept. The mark outlasts held
 * mode in the database itself, so that start holds the waiting work first,
 * and only then removes the mark.
 *
 * Only a database known to be a copy is marked (`HeldMode.knownCopy`): one
 * that can't be told apart from the stamped database may be it, and a mark
 * there would hold the stamped site's own work at its next start.
 *
 * @module domains/environments/held/copy-mark
 * @experimental
 */

import type { MetaService } from "../../meta/services/meta-service";

/** The meta key the mark is kept under. Its own, never written elsewhere. */
const HELD_COPY_KEY = "site.held-copy";

/** The meta reads and writes the mark takes. */
export type HeldCopyMeta = Pick<
  MetaService,
  "get" | "insertIfAbsent" | "deleteIfEquals"
>;

/** The mark as stored: when a held copy first started on the database. */
export interface HeldCopyMark {
  since: string;
}

/** Mark the database as one a held copy ran on, keeping an earlier mark. */
export async function markHeldCopy(
  meta: HeldCopyMeta,
  at: Date
): Promise<void> {
  const mark: HeldCopyMark = { since: at.toISOString() };
  await meta.insertIfAbsent(HELD_COPY_KEY, mark);
}

/** The database's mark, or null where no held copy has left one. */
export async function readHeldCopyMark(
  meta: HeldCopyMeta
): Promise<HeldCopyMark | null> {
  return meta.get<HeldCopyMark>(HELD_COPY_KEY);
}

/**
 * Remove `mark`, as it was read: compared on the delete, so a mark another
 * start has written since is left in place.
 */
export async function clearHeldCopyMark(
  meta: HeldCopyMeta,
  mark: HeldCopyMark
): Promise<void> {
  await meta.deleteIfEquals(HELD_COPY_KEY, mark);
}
