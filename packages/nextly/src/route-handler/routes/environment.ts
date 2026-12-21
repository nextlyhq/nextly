/**
 * The environment routes, by the path after `environment/`.
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * The environment routes (@experimental), by the path after `environment/`:
 *
 * - `held`: whether the site is held, for the admin's held banner;
 * - `settings`: how the site behaves, for Settings › Environments;
 * - `test-inbox`: the catch-all address a staging site sends email to;
 * - `held-sends/:id/release` and `held-sends/:id/discard`: a held bulk send.
 *
 * Named by path, whatever the verb, so the handler answers a verb it does not
 * serve as not allowed; any other tail is no route.
 */
export function parseEnvironmentRoutes(
  path: Array<string | undefined>,
  routeParams: Record<string, string>
): ParsedRoute | null {
  const [first, second, third, ...rest] = path;
  if (rest.length > 0) return null;
  const single = (method: string, operation: "single" | "update") =>
    ({ service: "environment", operation, method, routeParams }) as const;
  if (second === undefined) {
    if (first === "held") return single("getHeldSite", "single");
    if (first === "settings") return single("getEnvironmentSettings", "single");
    if (first === "test-inbox") return single("updateTestInbox", "update");
    return null;
  }
  if (first === "held-sends" && (third === "release" || third === "discard")) {
    return {
      service: "environment",
      operation: "update",
      method: third === "release" ? "releaseHeldSend" : "discardHeldSend",
      routeParams: { ...routeParams, id: second },
    };
  }
  return null;
}
