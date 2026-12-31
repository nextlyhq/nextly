/**
 * The AI routes.
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * Parse the AI routes.
 *
 *   GET /api/ai/status → getAIStatus
 *
 * The handler owns its own auth: any signed-in caller, judged on their own
 * grants.
 */
export function parseAIRoutes(
  id: string | undefined,
  extra: readonly unknown[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Only the documented path: a trailing segment is a different path.
  if (extra.some(segment => segment !== undefined)) return null;
  if (httpMethod !== "GET" || id !== "status") return null;
  return {
    service: "ai",
    operation: "single",
    method: "getAIStatus",
    routeParams,
  };
}
