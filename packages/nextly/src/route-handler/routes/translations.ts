/**
 * The site's translation routes: the worklist and the queue. A document's own
 * translation actions are rows of the operations table (`api/rest-operations`).
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * Parse the translation worklist and queue routes.
 *
 *   GET /api/translations         → getTranslationWorklist
 *   GET /api/translations/fields  → getTranslationQueue
 *
 * GET-only and authenticated; the handler owns its own auth, and which rows come
 * back is decided per row by each collection's read rules.
 *
 * Bare rather than nested under a language (`/translations/es`): the language is
 * a filter over one list, not a different resource, and it travels as a query
 * parameter beside the state and the limit it belongs with. `fields` is the one
 * sub-path: the queue answers per FIELD where the worklist answers per document,
 * and naming the grain in the path keeps the two answers distinguishable at a
 * glance. Any other sub-path is refused here rather than answered as the
 * worklist — an address that names something else must not quietly list.
 */
export function parseTranslationRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod !== "GET") return null;
  if (id === undefined) {
    return {
      service: "translations",
      operation: "list",
      method: "getTranslationWorklist",
      routeParams,
    };
  }
  if (id === "fields") {
    return {
      service: "translations",
      operation: "list",
      method: "getTranslationQueue",
      routeParams,
    };
  }
  return null;
}
