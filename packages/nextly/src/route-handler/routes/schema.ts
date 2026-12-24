/**
 * The schema routes: the migration journal. A collection's and a Single's own
 * schema actions are rows of the operations table (`api/rest-operations`).
 */

import type { ParsedRoute } from "./parsed-route";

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
