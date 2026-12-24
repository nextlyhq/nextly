/**
 * The notice routes.
 */

import type { OperationType } from "@nextly/services/dispatcher";

import type { ParsedRoute } from "./parsed-route";

/**
 * Parse the notices routes: the signed-in person's own notices.
 *
 *   GET  /api/notices        → getNotices
 *   GET  /api/notices/count  → getNoticeCount
 *   GET  /api/notices/kinds  → getNoticeKinds (experimental)
 *   GET    /api/notices/settings → getNoticeSettings (experimental)
 *   PATCH  /api/notices/settings → updateNoticeSetting (experimental)
 *   DELETE /api/notices/settings → resetNoticeSettings (experimental)
 *   POST /api/notices/read   → markNoticesRead
 *   POST /api/notices/unread → markNoticesUnread
 *   POST /api/notices/done   → markNoticesDone
 *   POST /api/notices/undone → markNoticesUndone
 *
 * The handler owns its own auth: the person is always the signed-in user, so
 * no route carries a user.
 */
export function parseNoticeRoutes(
  id: string | undefined,
  extra: readonly unknown[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Only the documented paths: a trailing segment is a different path,
  // and `POST /api/notices/read/anything` must not mark anything read.
  if (extra.some(segment => segment !== undefined)) return null;
  const routes: Record<string, { operation: OperationType; method: string }> = {
    "GET ": { operation: "list", method: "getNotices" },
    "GET count": { operation: "count", method: "getNoticeCount" },
    // The kinds the person may receive, for the Inbox page's kind filter.
    "GET kinds": { operation: "list", method: "getNoticeKinds" },
    // The person's notification settings: read, change one kind, reset.
    "GET settings": { operation: "list", method: "getNoticeSettings" },
    "PATCH settings": { operation: "update", method: "updateNoticeSetting" },
    "DELETE settings": { operation: "delete", method: "resetNoticeSettings" },
    "POST read": { operation: "update", method: "markNoticesRead" },
    "POST unread": { operation: "update", method: "markNoticesUnread" },
    "POST done": { operation: "update", method: "markNoticesDone" },
    "POST undone": { operation: "update", method: "markNoticesUndone" },
  };
  const route = routes[`${httpMethod} ${id ?? ""}`];
  return route === undefined
    ? null
    : { service: "notices", ...route, routeParams };
}
