/**
 * Whether a change to a release may change what visitors see now, and so has
 * to expire the cached pages of its documents.
 *
 * Reads show a release's effect from its instant on, before any job has
 * performed it. So setting, moving or calling off a release changes nothing a
 * visitor sees while its instant is still to come, and expiring then would
 * only have each page built again as it was. What does change a page is the
 * instant arriving: the job that performs the release expires its documents
 * with its own writes.
 *
 * ## Why both the instant it had and the one it has
 *
 * A release already due and moved to next week stops showing, though its new
 * instant is to come; one to come and moved to an hour ago starts to. Either
 * is a change, so either instant being due is enough.
 *
 * @module domains/releases/release-shown
 */
import { isDueAt } from "./release-due";
import { RELEASES_TABLE } from "./release-tables";
import type { ReleasesTxApi } from "./releases-repository";

/**
 * How long before its instant a release already counts as shown. Servers'
 * clocks differ a little, and a page another server drew with a clock ahead
 * of this one's shows the release early: called off at that moment by this
 * one's clock, it would stay on the page with nothing left to expire it.
 * Expiring too early costs one rebuild.
 */
const CLOCKS_DIFFER_MS = 60_000;

/**
 * Whether a release with any of these instants may be what a visitor sees at
 * `now`. Asked once the change is written, so an instant reached while it was
 * being written counts. No instant is no effect.
 */
export function mayBeShown(
  instants: readonly (Date | null | undefined)[],
  now: Date = new Date()
): boolean {
  const until = new Date(now.getTime() + CLOCKS_DIFFER_MS);
  return instants.some(
    instant =>
      instant !== null &&
      instant !== undefined &&
      isDueAt(new Date(instant), until)
  );
}

/** The instant a release has, read on the transaction that is changing it. */
export async function instantOn(
  tx: Pick<ReleasesTxApi, "select">,
  releaseId: string
): Promise<Date | null | undefined> {
  const [release] = await tx.select<{ scheduledAt: Date | null }>(
    RELEASES_TABLE,
    {
      columns: ["scheduledAt"],
      where: { and: [{ column: "id", op: "=", value: releaseId }] },
    }
  );
  return release?.scheduledAt;
}
