/**
 * The two logs' tables, by their names in the database: the activity log and
 * the security log.
 *
 * A row in either is written once. The retention pass deletes it past its
 * window, erasing a person clears what identifies them, and a collection's
 * rename moves an activity row to the new slug; nothing else changes one. A
 * door that could edit any table, such as a plugin's contributed columns, asks
 * here before it writes. Held to the schema's own table names by
 * `__tests__/append-only.test.ts`.
 *
 * @module domains/audit/log-tables
 */
export const LOG_TABLES: ReadonlySet<string> = new Set([
  "activity_log",
  "audit_log",
]);
