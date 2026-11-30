/**
 * Where a release notice points, and who may see one: shared by every kind of
 * notice a release's owner is given, and by the email that copies one, so a
 * notice and its email always lead to the same page.
 *
 * @module domains/releases/release-notice-links
 */
import { container } from "../../di/container";
import { hasPermission } from "../../services/lib/permissions";
import type { VersionsDbApi } from "../versions/db-api";

import { RELEASES_TABLE } from "./release-tables";
import { releaseTabQuery, type ReleaseAttentionReason } from "./release-tabs";
import { RELEASES_RESOURCE } from "./releases-resource";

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
 */
export function mayReadReleaseNotices(userId: string): Promise<boolean> {
  return hasPermission(userId, "read", RELEASES_RESOURCE);
}

/**
 * Of these releases, the ones no longer in Needs attention for `reason`: a
 * stopped release resumed, cancelled or published, or an overdue one run,
 * moved or cancelled. Asked by the Inbox of a page of open release alerts, so
 * an alert is fixed by the very rule the Releases page's Needs attention reads
 * (`releaseTabQuery`), and the two never disagree. A release deleted since is
 * not among them: its alert is closed as gone, by its link.
 */
export async function releasesNoLongerNeedingAttention(
  ids: readonly string[],
  reason: ReleaseAttentionReason
): Promise<Set<string>> {
  if (ids.length === 0 || !container.has("adapter")) return new Set();
  const attention = releaseTabQuery("attention", new Date(), "soonest", reason);
  const adapter = container.get<Pick<VersionsDbApi, "select">>("adapter");
  const [still, existing] = await Promise.all([
    adapter.select<{ id: string }>(RELEASES_TABLE, {
      columns: ["id"],
      where: {
        and: [{ column: "id", op: "IN", value: [...ids] }, ...attention.where],
      },
    }),
    adapter.select<{ id: string }>(RELEASES_TABLE, {
      columns: ["id"],
      where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
    }),
  ]);
  const needing = new Set(still.map(row => row.id));
  return new Set(existing.map(row => row.id).filter(id => !needing.has(id)));
}
