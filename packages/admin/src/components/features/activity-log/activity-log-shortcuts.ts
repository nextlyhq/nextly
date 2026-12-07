/**
 * The ways into the Activity log from elsewhere in the admin, each opening
 * the page already filtered: the dashboard's Team activity card, a person's
 * profile, an API key, and a document's History.
 *
 * What each one filters is worked out here, and its address is made by the
 * page's own `activityLogHref`, so a shortcut and the page never read one
 * address two ways. Each is offered only to a reader who may open the page.
 *
 * @module components/features/activity-log/activity-log-shortcuts
 */

import { useAIStatus } from "@admin/hooks/queries/useAIStatus";
import { useHasPermission } from "@admin/hooks/useHasPermission";

import {
  activityLogHref,
  type ActivityLogFilters,
} from "./activity-log-address";

/** The grant that opens the page, as its route and its read ask it. */
const ACTIVITY_LOG_PERMISSION = "read-activity-log";

/** Filters a shortcut opens the page with; the rest are left unset. */
export type ShortcutFilters = Partial<ActivityLogFilters>;

/**
 * What the Team activity card shows: content and settings changes made by
 * people and by the agents working for them. While AI is turned off for the
 * site the Agents choice isn't offered, so the card opens Source People.
 */
export function teamActivityFilters(aiOff: boolean): ShortcutFilters {
  return {
    types: ["content", "settings"],
    sources: aiOff ? ["people"] : ["people", "agents"],
  };
}

/** What a person did, an agent acting for them included, as the read's "Who" filter takes it. */
export function personFilters(userId: string): ShortcutFilters {
  return { who: `user:${userId}` };
}

/** What was done with an API key, in the "Who" filter. */
export function apiKeyFilters(keyId: string): ShortcutFilters {
  return { who: `key:${keyId}` };
}

/** The document a History is about: an entry of a collection, or a Single. */
export type HistoryDocument =
  | { kind: "collection"; slug: string; entryId: string }
  | { kind: "single"; slug: string };

/** Every row about one entry, or one Single. */
export function documentFilters(document: HistoryDocument): ShortcutFilters {
  return {
    target:
      document.kind === "collection"
        ? `entry:${document.slug}:${document.entryId}`
        : `single:${document.slug}`,
  };
}

/**
 * How to address the page with filters chosen, for a reader who may open it,
 * and undefined for anyone else, so no shortcut is drawn. A list with a
 * shortcut on every row asks once and builds each row's address from it.
 *
 * Asked of the signed-in reader's permissions answer, the one the page's own
 * route reads, through the light hook rather than the router-bound one: a
 * shortcut sits inside other screens, the History panel among them, and needs
 * the grant alone. Super admins hold it, as they hold every grant.
 */
export function useActivityLogHrefs():
  | ((filters: ShortcutFilters) => string)
  | undefined {
  const hasPermission = useHasPermission();
  return hasPermission(ACTIVITY_LOG_PERMISSION) ? activityLogHref : undefined;
}

/**
 * The page's address with `filters` chosen, for a reader who may open the
 * page, and undefined for anyone else, so the shortcut isn't drawn.
 */
export function useActivityLogShortcut(
  filters: ShortcutFilters
): string | undefined {
  return useActivityLogHrefs()?.(filters);
}

/**
 * The Team activity card's "View all". Whether AI is turned off is asked as
 * every AI control asks it; until the answer arrives the agents are offered,
 * and the page drops the choice itself if the read refuses it.
 */
export function useTeamActivityShortcut(): string | undefined {
  const status = useAIStatus();
  return useActivityLogShortcut(
    teamActivityFilters(status.data?.reason === "turned-off")
  );
}
