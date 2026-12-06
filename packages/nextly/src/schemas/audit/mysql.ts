/**
 * Audit tables — MySQL.
 *
 * Tables: auditLog, activityLog.
 * Moved verbatim from packages/nextly/src/database/schema/mysql.ts as part of
 * Plan A schemas consolidation. No behavior change.
 *
 * Drizzle v2 relations for this feature live centrally in
 * `../_dialect-bundles/mysql.relations.ts` (defineRelations).
 * `./postgres.ts` for the rationale.
 *
 * @module schemas/audit/mysql
 * @since v0.0.3-alpha (Plan A — schemas consolidation)
 */
// Each dialect declares the same columns with its own builders, so the
// declarations repeat by design.
// fallow-ignore-file code-duplication

import type { BuildColumns } from "drizzle-orm";
import { sql } from "drizzle-orm";
import {
  mysqlTable,
  varchar,
  datetime,
  json,
  text,
  timestamp,
} from "drizzle-orm/mysql-core";

import {
  ACTIVITY_LOG_INDEXES,
  AUDIT_LOG_INDEXES,
  mysqlIndexes,
} from "../_internal/core-indexes-mysql";

import {
  ATTRIBUTION_COMMIT_LENGTH,
  ATTRIBUTION_ID_LENGTH,
  ATTRIBUTION_NAME_LENGTH,
  ATTRIBUTION_WORD_LENGTH,
  AUDIT_ACTOR_KIND_LENGTH,
  AUDIT_ACTOR_PRINCIPAL_KIND_LENGTH,
  AUDIT_KIND_LENGTH,
  AUDIT_TARGET_PRINCIPAL_KIND_LENGTH,
} from "./widths";

// Append-only by application convention, with two exceptions the application
// itself performs and an operator hardening this table has to allow for:
//
//   REVOKE UPDATE, DELETE ON audit_log FROM app_role;
//   GRANT UPDATE (ip_address, user_agent, identity_erased_at)
//     ON audit_log TO app_role;
//   GRANT DELETE ON audit_log TO app_role;
//
// UPDATE, column-scoped: erasing the address and client a deleted account
// connected from is an UPDATE, and it runs inside the deletion's transaction,
// so a blanket revoke makes deleting a user fail. Scoping it to those three
// columns keeps every other one immutable while allowing exactly that erasure.
//
// DELETE: retention needs it. `audit.retention.authMaxAgeMs` prunes rows past
// their window, and a role without DELETE fails every pass silently, since
// retention must never fail the request that offered it — so the table grows
// unbounded while the setting reads as enforced. Revoke it only together with
// `audit: { retention: { authMaxAgeMs: false } }`, so the configuration says
// what the privileges actually do.
//
// The append-only posture and these two duties only look contradictory while
// the grant is all-or-nothing.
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
    agentName: varchar("agent_name", { length: ATTRIBUTION_NAME_LENGTH }),
    agentSessionId: varchar("agent_session_id", {
      length: ATTRIBUTION_ID_LENGTH,
    }),
    door: varchar("door", { length: ATTRIBUTION_WORD_LENGTH }),
    credentialId: varchar("credential_id", { length: ATTRIBUTION_ID_LENGTH }),
    approvalRequestId: varchar("approval_request_id", {
      length: ATTRIBUTION_ID_LENGTH,
    }),
    approvedByUserId: varchar("approved_by_user_id", {
      length: ATTRIBUTION_ID_LENGTH,
    }),
    approvedVia: varchar("approved_via", { length: ATTRIBUTION_WORD_LENGTH }),
    // What was decided where: "approved" or "refused". NULL on a row that
    // records no decision, which reads as approved, as every earlier row did.
    approvalDecision: varchar("approval_decision", {
      length: ATTRIBUTION_WORD_LENGTH,
    }),
    grantId: varchar("grant_id", { length: ATTRIBUTION_ID_LENGTH }),
    undoesSessionId: varchar("undoes_session_id", {
      length: ATTRIBUTION_ID_LENGTH,
    }),
    deploymentHost: varchar("deployment_host", {
      length: ATTRIBUTION_NAME_LENGTH,
    }),
    deploymentCommit: varchar("deployment_commit", {
      length: ATTRIBUTION_COMMIT_LENGTH,
    }),
  };
}

/** `audit_log` columns, a fresh builder record per call (see `core-table-contributions`). */
export function auditLogColumns() {
  return {
    id: varchar("id", { length: 191 }).primaryKey(),
    kind: varchar("kind", { length: AUDIT_KIND_LENGTH }).notNull(),
    actorUserId: varchar("actor_user_id", { length: 191 }),
    targetUserId: varchar("target_user_id", { length: 191 }),
    ipAddress: varchar("ip_address", { length: 45 }),
    userAgent: text("user_agent"),
    metadata: json("metadata"),
    // DDL-side CURRENT_TIMESTAMP (matching postgres's defaultNow()):
    // a JavaScript `new Date()` default bakes one module-load-time literal
    // into the emitted DDL, so every boot saw a different default and v1's
    // differ emitted MODIFY COLUMN churn forever (the pre-v1 MySQL differ
    // returned empty statement lists and masked this).
    createdAt: datetime("created_at")
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    // When this row's request identifiers were erased, and NULL while they
    // were not. `ip_address` and `user_agent` are nullable for rows that
    // never carried them, so a bare NULL cannot say whether a person was
    // removed or was never recorded — which is the evidence an erasure
    // request needs.
    // `datetime`, not `timestamp`, for the same reason the activity log's stamp
    // is: a nullable MySQL TIMESTAMP is subject to the server's
    // explicit_defaults_for_timestamp mode, which can rewrite the column and
    // leave the live schema disagreeing with the desired one forever.
    identityErasedAt: datetime("identity_erased_at"),
    // Who acted, and a plugin-defined person in columns of their own: see
    // the PostgreSQL definition.
    // Who acted, by kind, as on PostgreSQL: "staff", "apiKey", "core",
    // "anonymous", a plugin person's "<plugin>:<name>", and "automation",
    // "release", "plugin", "deployment" and "system" for the machinery that
    // acts on its own. An automation or a release names the person behind the
    // run in `actor_user_id`; a plugin, a deployment or the system names no
    // person. See the PostgreSQL definition and `domains/audit/actor-kinds`.
    actorKind: varchar("actor_kind", { length: AUDIT_ACTOR_KIND_LENGTH }),
    actorPrincipalKind: varchar("actor_principal_kind", {
      length: AUDIT_ACTOR_PRINCIPAL_KIND_LENGTH,
    }),
    actorPrincipalId: varchar("actor_principal_id", { length: 191 }),
    targetPrincipalKind: varchar("target_principal_kind", {
      length: AUDIT_TARGET_PRINCIPAL_KIND_LENGTH,
    }),
    targetPrincipalId: varchar("target_principal_id", { length: 191 }),
    ...attributionColumnSet(),
  };
}

/** `audit_log` indexes, from `AUDIT_LOG_INDEXES`. */
export function auditLogExtraConfig(
  t: BuildColumns<"audit_log", ReturnType<typeof auditLogColumns>, "mysql">
) {
  return mysqlIndexes(AUDIT_LOG_INDEXES, t);
}

export const auditLog = mysqlTable(
  "audit_log",
  auditLogColumns(),
  auditLogExtraConfig
);

/** `activity_log` columns, a fresh builder record per call (see `core-table-contributions`). */
export function activityLogColumns() {
  return {
    id: varchar("id", { length: 191 }).primaryKey(),
    userId: varchar("user_id", { length: 191 }).notNull(),
    /**
     * What KIND of caller `user_id` refers to; see the PostgreSQL definition.
     * Beside `user`, `apiKey`, `system` and `principal`: `automation` and
     * `release`, whose `user_id` is the person behind the run (who it runs
     * as, who scheduled it) so erasing them reaches the row, and `plugin` and
     * `deployment`, whose `user_id` names no person.
     */
    actorType: varchar("actor_type", { length: 16 }),
    userName: varchar("user_name", { length: 255 }),
    userEmail: varchar("user_email", { length: 255 }),
    action: varchar("action", { length: 10 }).notNull(), // 'create' | 'update' | 'delete'
    collection: varchar("collection", { length: 255 }).notNull(),
    entryId: varchar("entry_id", { length: 191 }),
    entryTitle: text("entry_title"),
    /** The language this mutation was made in; see `documentRefOf`. */
    locale: varchar("locale", { length: 32 }),
    /** What the row is ABOUT; see `documentRefOf`. NULL on legacy rows. */
    subjectKind: varchar("subject_kind", { length: 16 }),
    metadata: text("metadata"), // JSON string for additional context
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // `datetime`, not `timestamp`: a nullable MySQL TIMESTAMP is subject to
    // the server's explicit_defaults_for_timestamp mode, which can rewrite it
    // to NOT NULL DEFAULT CURRENT_TIMESTAMP and make every row read as an
    // erased actor.
    identityErasedAt: datetime("identity_erased_at"),
    ...attributionColumnSet(),
  };
}

/** `activity_log` indexes, from `ACTIVITY_LOG_INDEXES`. */
export function activityLogExtraConfig(
  t: BuildColumns<
    "activity_log",
    ReturnType<typeof activityLogColumns>,
    "mysql"
  >
) {
  return mysqlIndexes(ACTIVITY_LOG_INDEXES, t);
}

/**
 * Activity log table for recording user actions across all collections (MySQL).
 *
 * See postgres.ts for detailed documentation.
 * Main differences:
 * - Uses varchar(191) for string IDs (MySQL utf8mb4 index length limit)
 * - Uses datetime for timestamps
 */
export const activityLog = mysqlTable(
  "activity_log",
  activityLogColumns(),
  activityLogExtraConfig
);
