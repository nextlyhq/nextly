/**
 * The activity log routes.
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * GET /api/activity-log → one page of the Activity log.
 * GET /api/activity-log/filters → the filters its reader may use.
 * POST /api/activity-log/export → the filtered log as a CSV or JSON file. Its
 * address is matched under every method, so the handler refuses any other
 * as a method not allowed rather than the address reading as missing.
 * GET /api/activity-log/:record/:id → one row, `record` being `activity` or
 * `security`.
 *
 * `filters` and `export` take one segment and a row's address two, so they
 * never meet. Any other shape, or any other method, is no route here.
 */
export function parseActivityLogRoutes(
  resource: string | undefined,
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (resource !== "activity-log") return null;
  if (id === "export" && subresource === undefined) {
    return {
      service: "activityLogRead",
      operation: "single",
      method: "exportActivityLog",
      routeParams,
    };
  }
  if (httpMethod !== "GET") return null;
  if (id === undefined) {
    return {
      service: "activityLogRead",
      operation: "list",
      method: "listActivityLog",
      routeParams,
    };
  }
  if (id === "filters" && subresource === undefined) {
    return {
      service: "activityLogRead",
      operation: "single",
      method: "getActivityLogFilters",
      routeParams,
    };
  }
  if (subresource !== undefined && subId === undefined) {
    return {
      service: "activityLogRead",
      operation: "single",
      method: "getActivityLogRow",
      routeParams: { ...routeParams, record: id, id: subresource },
    };
  }
  return null;
}
