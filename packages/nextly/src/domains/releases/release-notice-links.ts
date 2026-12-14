/**
 * Where a release notice points, and who may see one: shared by every kind of
 * notice a release's owner is given, and by the email that copies one, so a
 * notice and its email always lead to the same page.
 *
 * @module domains/releases/release-notice-links
 */
import { container } from "../../di/container";
import type { VersionsDbApi } from "../versions/db-api";

import { RELEASES_TABLE } from "./release-tables";
import { releaseTabQuery, type ReleaseAttentionReason } from "./release-tabs";
import type { ReleasesService } from "./services/releases-service";

/** A release's page in the admin, as a path. */
function releaseAdminPath(id: string): string {
  return `/admin/releases/${id}`;
}

/**
 * The releases that still exist, each with its page in the admin: one read for
 * a page of notices. A release deleted since has none, and its notice says so.
 */
export async function releaseNoticeLinks(
  ids: readonly string[]
): Promise<Map<string, string>> {
  if (ids.length === 0 || !container.has("adapter")) return new Map();
  const rows = await container
    .get<Pick<VersionsDbApi, "select">>("adapter")
    .select<{ id: string }>(RELEASES_TABLE, {
      columns: ["id"],
      where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
    });
  return new Map(rows.map(row => [row.id, releaseAdminPath(row.id)]));
}

/**
 * Whether a person may see release notices: a person who may no longer read
 * releases stops seeing them, as the releases themselves are hidden from them.
 * Asked of the releases service's own read decision (`mayRead`), so a person
 * who may create or publish releases, which lets them read releases, sees
 * them too, and the notices and the Releases page never disagree. Without
 * the service, nobody: a notice is never shown on a guess.
 */
export async function mayReadReleaseNotices(userId: string): Promise<boolean> {
  if (!container.has("releasesService")) return false;
  return container.get<ReleasesService>("releasesService").mayRead({ userId });
}

/**
 * Of these releases, the ones no longer in Needs attention for `reason`: a
 * stopped release resumed, cancelled or published, an overdue one run, moved
 * or cancelled, or one deleted since. Asked by the Inbox of a page of open
 * release alerts, so an alert is fixed by the very rule the Releases page's
 * Needs attention reads (`releaseTabQuery`), and the two never disagree.
 * Without a database to ask, none: an alert is never closed on a guess.
 */
export async function releasesNoLongerNeedingAttention(
  ids: readonly string[],
  reason: ReleaseAttentionReason
): Promise<Set<string>> {
  if (ids.length === 0 || !container.has("adapter")) return new Set();
  const attention = releaseTabQuery("attention", new Date(), "soonest", reason);
  const still = await container
    .get<Pick<VersionsDbApi, "select">>("adapter")
    .select<{ id: string }>(RELEASES_TABLE, {
      columns: ["id"],
      where: {
        and: [{ column: "id", op: "IN", value: [...ids] }, ...attention.where],
      },
    });
  // Every release not still in the tab: one sorted since, or one gone.
  const needing = new Set(still.map(row => row.id));
  return new Set(ids.filter(id => !needing.has(id)));
}
