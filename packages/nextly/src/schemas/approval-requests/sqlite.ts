/**
 * `nextly_approval_requests` on SQLite. See `postgres.ts` for what each
 * column is for. `database/sqlite-core-tables.ts` creates the same table for
 * a SQLite database bootstrapped without migrations.
 *
 * JSON is stored as text and times as integer milliseconds.
 *
 * @module schemas/approval-requests/sqlite
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { APPROVAL_REQUESTS_TABLE } from "./table-name";
import type { ApprovalRequestState } from "./types";

export const nextlyApprovalRequestsSqlite = sqliteTable(
  APPROVAL_REQUESTS_TABLE,
  {
    id: text("id").primaryKey().notNull(),
    state: text("state").$type<ApprovalRequestState>().notNull(),
    personId: text("person_id").notNull(),
    callerKind: text("caller_kind").notNull(),
    credentialId: text("credential_id").notNull(),
    credentialFamilyId: text("credential_family_id").notNull(),
    agentName: text("agent_name"),
    door: text("door").notNull(),
    machine: text("machine"),
    environment: text("environment").notNull(),
    items: text("items", { mode: "json" }).notNull(),
    summary: text("summary", { mode: "json" }).notNull(),
    dedupeKey: text("dedupe_key"),
    runId: text("run_id"),
    createdAt: integer("created_at").notNull(),
    endsAt: integer("ends_at").notNull(),
    decidedAt: integer("decided_at"),
    decidedBy: text("decided_by"),
    decidedVia: text("decided_via"),
    decidedDevice: text("decided_device"),
    decidedPlace: text("decided_place"),
    passAtApproval: text("pass_at_approval"),
    result: text("result", { mode: "json" }),
    errorCode: text("error_code"),
    ranAt: integer("ran_at"),
    inputsClearedAt: integer("inputs_cleared_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  t => [
    uniqueIndex("nar_dedupe_key_unique").on(t.dedupeKey),
    index("nar_person_state_created_idx").on(t.personId, t.state, t.createdAt),
    index("nar_family_created_idx").on(t.credentialFamilyId, t.createdAt),
  ]
);
