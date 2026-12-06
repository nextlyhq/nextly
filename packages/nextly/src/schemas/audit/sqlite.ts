/**
 * Audit tables — SQLite.
 *
 * Tables: auditLog, activityLog.
 * Moved verbatim from packages/nextly/src/database/schema/sqlite.ts as part of
 * Plan A schemas consolidation. No behavior change.
 *
 * Drizzle v2 relations for this feature live centrally in
 * `../_dialect-bundles/sqlite.relations.ts` (defineRelations).
 * `./postgres.ts` for the rationale.
 *
 * @module schemas/audit/sqlite
 * @since v0.0.3-alpha (Plan A — schemas consolidation)
 */
// Each dialect declares the same columns with its own builders, so the
// declarations repeat by design.
// fallow-ignore-file code-duplication

import type { BuildColumns } from "drizzle-orm";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";

import {
  ACTIVITY_LOG_INDEXES,
  AUDIT_LOG_INDEXES,
  sqliteIndexes,
} from "../_internal/core-indexes-sqlite";
import { sqliteTimestamp } from "../_internal/sqlite-timestamp";

// Append-only, held by the application alone here: SQLite has no database
// users and no GRANT, so whatever opens the file can change any row, and
// `docs/audit-log/append-only.mdx` says so. Rows are inserted, deleted only by
// the retention pass and edited only by erasure and a collection's rename,
// which `domains/audit/__tests__/append-only.test.ts` holds. metadata is JSON-encoded text since SQLite has no native
// JSON column. NULL actor_user_id covers events with no authenticated
// actor (failed login, failed CSRF). NULL target_user_id covers
// non-target events (failed CSRF on a non-account-scoped path).
/**
 * Who stands behind the row's actor: the agent that acted for them, the door,
 * the credential, the agent session, an approval, a standing grant, an undo,
 * or a deployment. The same columns on both trails, written from one mapping
 * (`domains/audit/attribution`). Every one is nullable, and NULL on a row
 * nothing stood behind, which is every row written before they existed. The
 * person an agent acted for is the row's own actor, so erasing that person
 * erases them here as it does from their own rows, and the agent's name stays.
 */
function attributionColumnSet() {
  return {
    agentName: text("agent_name"),
    agentSessionId: text("agent_session_id"),
    door: text("door"),
    credentialId: text("credential_id"),
    approvalRequestId: text("approval_request_id"),
    approvedByUserId: text("approved_by_user_id"),
    approvedVia: text("approved_via"),
    // What was decided where: "approved" or "refused". NULL on a row that
    // records no decision, which reads as approved, as every earlier row did.
    approvalDecision: text("approval_decision"),
    grantId: text("grant_id"),
    undoesSessionId: text("undoes_session_id"),
    deploymentHost: text("deployment_host"),
    deploymentCommit: text("deployment_commit"),
  };
}

/** `audit_log` columns, a fresh builder record per call (see `core-table-contributions`). */
export function auditLogColumns() {
  return {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    actorUserId: text("actor_user_id"),
    targetUserId: text("target_user_id"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    metadata: text("metadata"),
    createdAt: sqliteTimestamp("created_at"),
    // When this row's request identifiers were erased, and NULL while they
    // were not. `ip_address` and `user_agent` are nullable for rows that
    // never carried them, so a bare NULL cannot say whether a person was
    // removed or was never recorded — which is the evidence an erasure
    // request needs.
    identityErasedAt: integer("identity_erased_at", { mode: "timestamp" }),
    // Who acted, and a plugin-defined person in columns of their own: see
    // the PostgreSQL definition.
    // Who acted, by kind, as on PostgreSQL: "staff", "apiKey", "core",
    // "anonymous", a plugin person's "<plugin>:<name>", and "automation",
    // "release", "plugin", "deployment" and "system" for the machinery that
    // acts on its own. An automation or a release names the person behind the
    // run in `actor_user_id`; a plugin, a deployment or the system names no
    // person. See the PostgreSQL definition and `domains/audit/actor-kinds`.
    actorKind: text("actor_kind"),
    actorPrincipalKind: text("actor_principal_kind"),
    actorPrincipalId: text("actor_principal_id"),
    targetPrincipalKind: text("target_principal_kind"),
    targetPrincipalId: text("target_principal_id"),
    ...attributionColumnSet(),
  };
}

/** `audit_log` indexes, from `AUDIT_LOG_INDEXES`. */
export function auditLogExtraConfig(
  t: BuildColumns<"audit_log", ReturnType<typeof auditLogColumns>, "sqlite">
) {
  return sqliteIndexes(AUDIT_LOG_INDEXES, t);
}

// The same tables in another dialect's Drizzle builders: each dialect's
// column functions are distinct, so the declarations cannot be shared.
// fallow-ignore-next-line code-duplication
export const auditLog = sqliteTable(
  "audit_log",
  auditLogColumns(),
  auditLogExtraConfig
);

/** `activity_log` columns, a fresh builder record per call (see `core-table-contributions`). */
export function activityLogColumns() {
  return {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    /**
     * What KIND of caller `user_id` refers to; see the PostgreSQL definition.
     * Beside `user`, `apiKey`, `system` and `principal`: `automation` and
     * `release`, whose `user_id` is the person behind the run (who it runs
     * as, who scheduled it) so erasing them reaches the row, and `plugin` and
     * `deployment`, whose `user_id` names no person.
     */
    actorType: text("actor_type"),
    userName: text("user_name"),
    userEmail: text("user_email"),
    action: text("action").notNull(), // 'create' | 'update' | 'delete'
    collection: text("collection").notNull(),
    entryId: text("entry_id"),
    entryTitle: text("entry_title"),
    /** The language this mutation was made in; see `documentRefOf`. */
    locale: text("locale"),
    /** What the row is ABOUT; see `documentRefOf`. NULL on legacy rows. */
    subjectKind: text("subject_kind"),
    metadata: text("metadata"), // JSON string for additional context
    createdAt: sqliteTimestamp("created_at"),
    identityErasedAt: integer("identity_erased_at", { mode: "timestamp" }),
    ...attributionColumnSet(),
  };
}

/** `activity_log` indexes, from `ACTIVITY_LOG_INDEXES`. */
export function activityLogExtraConfig(
  t: BuildColumns<
    "activity_log",
    ReturnType<typeof activityLogColumns>,
    "sqlite"
  >
) {
  return sqliteIndexes(ACTIVITY_LOG_INDEXES, t);
}

/**
 * Activity log table for recording user actions across all collections (SQLite).
 *
 * See postgres.ts for detailed documentation.
 * Main differences:
 * - Uses TEXT for all string columns (SQLite has no varchar length enforcement)
 * - Uses INTEGER { mode: "timestamp" } for datetime columns
 */
export const activityLog = sqliteTable(
  "activity_log",
  activityLogColumns(),
  activityLogExtraConfig
);
