/**
 * The dashboard routes, as a table.
 */

import type { ParsedRoute } from "./parsed-route";

// ============================================================================
// Dashboard Routes
// ============================================================================

/**
 * Every `/api/dashboard` route, as a table keyed by verb and then by id.
 *
 * A table rather than a ladder of `if`s. The ladder's cyclomatic complexity
 * grew with the route count and tripped the repository's threshold at the
 * sixth route, and each new arm restated four lines of the same object literal
 * — so a route added under the wrong `operation` looked exactly like one added
 * under the right one.
 */
const DASHBOARD_ROUTES: Readonly<
  Record<
    string,
    Readonly<
      Record<
        string,
        { operation: NonNullable<ParsedRoute["operation"]>; method: string }
      >
    >
  >
> = {
  GET: {
    stats: { operation: "list", method: "getDashboardStats" },
    content: { operation: "list", method: "getDashboardContent" },
    "recent-entries": {
      operation: "list",
      method: "getDashboardRecentEntries",
    },
    activity: { operation: "list", method: "getDashboardActivity" },
    layout: { operation: "list", method: "getWidgetLayout" },
    gallery: { operation: "list", method: "getDashboardGallery" },
    pins: { operation: "list", method: "getDashboardPins" },
    summary: { operation: "list", method: "getDashboardSummary" },
    "new-types": { operation: "list", method: "getDashboardNewTypes" },
    setup: { operation: "list", method: "getDashboardSetup" },
    diagnostics: { operation: "list", method: "getDashboardDiagnostics" },
  },
  POST: {
    query: { operation: "list", method: "postWidgetQuery" },
    pins: { operation: "create", method: "postDashboardPin" },
    "new-types": { operation: "create", method: "postDashboardNewType" },
  },
  PUT: {
    layout: { operation: "update", method: "putWidgetLayout" },
    setup: { operation: "update", method: "putDashboardSetup" },
  },
  DELETE: {
    layout: { operation: "delete", method: "deleteWidgetLayout" },
    pins: { operation: "delete", method: "deleteDashboardPin" },
  },
};

/**
 * Parse dashboard-related routes.
 *
 *   GET  /api/dashboard/stats          → getDashboardStats
 *   GET  /api/dashboard/content        → getDashboardContent
 *   GET  /api/dashboard/recent-entries → getDashboardRecentEntries
 *   GET  /api/dashboard/activity       → getDashboardActivity
 *   GET  /api/dashboard/layout         → getWidgetLayout
 *   GET  /api/dashboard/gallery        → getDashboardGallery
 *   GET  /api/dashboard/summary        → getDashboardSummary
 *   PUT  /api/dashboard/layout         → putWidgetLayout
 *   DELETE /api/dashboard/layout       → deleteWidgetLayout
 *   POST /api/dashboard/query          → postWidgetQuery
 *   GET  /api/dashboard/pins           → getDashboardPins
 *   POST /api/dashboard/pins           → postDashboardPin
 *   DELETE /api/dashboard/pins         → deleteDashboardPin
 *   GET  /api/dashboard/new-types      → getDashboardNewTypes
 *   POST /api/dashboard/new-types      → postDashboardNewType
 *   GET  /api/dashboard/setup          → getDashboardSetup
 *   PUT  /api/dashboard/setup          → putDashboardSetup
 *   GET  /api/dashboard/diagnostics    → getDashboardDiagnostics
 *
 * All require authentication (no specific permission). Handlers manage their
 * own auth.
 */
export function parseDashboardRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Nothing deeper than the top-level id segment exists under `/dashboard`.
  // Guarded once, so a longer path 404s instead of matching a shorter route
  // and silently ignoring the tail — which would let
  // `/api/dashboard/query/extra` reach the widget-query executor. Segments
  // are contiguous, so a truthy `subresource` is the only way a sub-id or
  // anything past it could exist — the same shape `parseJobRoutes` uses.
  if (subresource || id === undefined) return null;

  // 🔴 `Object.hasOwn` on BOTH lookups, because both keys come off the URL.
  // A plain `TABLE[key]` reaches `Object.prototype`, so `OPTIONS` is safely
  // absent but `constructor` is not: `DASHBOARD_ROUTES.constructor` is a
  // function, and `.constructor.constructor` a truthy object, so
  // `/api/dashboard/constructor` would get past a bare presence check and
  // dispatch on `route.method` read off `Object`. This is the same hole the
  // widget span-class and archetype tables already closed.
  if (!Object.hasOwn(DASHBOARD_ROUTES, httpMethod)) return null;
  const byId = DASHBOARD_ROUTES[httpMethod];
  if (!Object.hasOwn(byId, id)) return null;

  const route = byId[id];
  return {
    service: "dashboard",
    operation: route.operation,
    method: route.method,
    routeParams,
  };
}
