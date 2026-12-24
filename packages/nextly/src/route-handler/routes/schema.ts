/**
 * The schema routes, and the schema actions a collection or a Single
 * takes under its own path.
 */

import type { ParsedRoute } from "./parsed-route";

/** One POST action on an entity's schema: the operation its permission is judged as, and its method. */
type SchemaAction = { operation: ParsedRoute["operation"]; method: string };

/** POST /api/collections/schema/{slug}/[action], by action. */
export const COLLECTION_SCHEMA_ACTIONS: Readonly<Record<string, SchemaAction>> =
  {
    // Preview schema changes (dry-run diff).
    preview: { operation: "single", method: "previewSchemaChanges" },
    // What each other type would do to a saved field's values, as the Builder's type picker lists them.
    "type-change-targets": { operation: "single", method: "typeChangeTargets" },
    // Apply confirmed schema changes.
    apply: { operation: "update", method: "applySchemaChanges" },
  };

/** POST /api/singles/schema/[slug]/[action], by action: as a collection's, under the Single's names. */
export const SINGLE_SCHEMA_ACTIONS: Readonly<Record<string, SchemaAction>> = {
  "type-change-targets": {
    operation: "single",
    method: "singleTypeChangeTargets",
  },
  preview: { operation: "single", method: "previewSingleSchemaChanges" },
  apply: { operation: "update", method: "applySingleSchemaChanges" },
};

/**
 * The route of a POST action on one entity's schema (`/schema/{slug}/{action}`) that `actions`
 * names, with the entity's address in `param`; null for any other request. An action spelled like
 * an inherited member (`toString`) is none of them.
 */
export function schemaActionRoute(
  service: ParsedRoute["service"],
  actions: Readonly<Record<string, SchemaAction>>,
  request: {
    id: string | undefined;
    subresource: string | undefined;
    subId: string | undefined;
    httpMethod: string;
  },
  target: { routeParams: Record<string, string>; param: string }
): ParsedRoute | null {
  const { id, subresource, subId, httpMethod } = request;
  if (id !== "schema" || !subresource || subId === undefined) return null;
  if (httpMethod !== "POST" || !Object.hasOwn(actions, subId)) return null;
  const action = actions[subId];
  target.routeParams[target.param] = subresource;
  return {
    service,
    operation: action.operation,
    method: action.method,
    routeParams: target.routeParams,
  };
}

// ============================================================================
// Schema Routes Parser
// ============================================================================

/**
 * Parse schema-related routes (F10 PR 4).
 *
 *   GET /api/schema/journal → getSchemaJournal (super-admin only)
 *
 * The journal endpoint returns recent `nextly_migration_journal` rows
 * paginated by a `started_at` cursor. Used by the admin
 * NotificationBell + Dropdown to render audit-log entries.
 *
 * Auth + permission checks live inside the handler itself so the
 * router stays a pure URL → handler-name mapping.
 */
export function parseSchemaRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (httpMethod !== "GET") return null;

  if (id === "journal") {
    return {
      service: "schema",
      operation: "list",
      method: "getSchemaJournal",
      routeParams,
    };
  }

  return null;
}
