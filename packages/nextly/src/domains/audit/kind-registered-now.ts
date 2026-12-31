/**
 * Whether a slug is registered now as another kind of content than a record
 * states it was about: the one rule the dashboard's feed, the Activity log
 * and the history of a deleted document all read a slug's past by.
 *
 * A leaf, so the access checks that read it import nothing that reads them.
 *
 * @module domains/audit/kind-registered-now
 */

import { isSettingsNamespace } from "../../services/dashboard/activity-changes";

/**
 * Whether `slug` is registered now as the other kind than `stated`. Nothing
 * stated is a collection's, or a settings change's under a settings area's
 * name; a slug nothing registers now names no other kind. So a removed
 * collection's records under a Single that took its slug, or a Single's under
 * a collection that did, are about something gone, and no read rule the slug
 * answers to now may judge them.
 */
export function namesAnotherKindNow(
  slug: string,
  stated: "collection" | "single" | "settings" | undefined,
  kinds: ReadonlyMap<string, "collection" | "single">
): boolean {
  const registered = kinds.get(slug);
  if (registered === undefined) return false;
  if (stated === "settings") return false;
  // A record that states nothing under a settings area's name is that area's.
  if (stated === undefined && isSettingsNamespace(slug)) return false;
  return (stated ?? "collection") !== registered;
}
