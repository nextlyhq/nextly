/**
 * `nextly_approval_requests` on MySQL. See `postgres.ts` for what each
 * column is for.
 *
 * The person and the decider are `varchar(191)`, as `users.id` is on MySQL;
 * `json` columns hold the items, summary and result; times are `bigint`
 * milliseconds.
 *
 * @module schemas/approval-requests/mysql
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  bigint,
  index,
  json,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

import { APPROVAL_REQUESTS_TABLE } from "./table-name";
import type { ApprovalRequestState } from "./types";

export const nextlyApprovalRequestsMysql = mysqlTable(
  APPROVAL_REQUESTS_TABLE,
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    state: varchar("state", { length: 32 })
      .$type<ApprovalRequestState>()
      .notNull(),
    personId: varchar("person_id", { length: 191 }).notNull(),
    callerKind: varchar("caller_kind", { length: 32 }).notNull(),
    credentialId: varchar("credential_id", { length: 64 }).notNull(),
    credentialFamilyId: varchar("credential_family_id", {
      length: 64,
    }).notNull(),
    agentName: text("agent_name"),
    door: varchar("door", { length: 16 }).notNull(),
    machine: text("machine"),
    environment: varchar("environment", { length: 32 }).notNull(),
    items: json("items").notNull(),
    summary: json("summary").notNull(),
    dedupeKey: varchar("dedupe_key", { length: 64 }),
    runId: varchar("run_id", { length: 64 }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    endsAt: bigint("ends_at", { mode: "number" }).notNull(),
    decidedAt: bigint("decided_at", { mode: "number" }),
    decidedBy: varchar("decided_by", { length: 191 }),
    decidedVia: varchar("decided_via", { length: 16 }),
    decidedDevice: text("decided_device"),
    decidedPlace: text("decided_place"),
    passAtApproval: varchar("pass_at_approval", { length: 32 }),
    result: json("result"),
    errorCode: varchar("error_code", { length: 64 }),
    ranAt: bigint("ran_at", { mode: "number" }),
    inputsClearedAt: bigint("inputs_cleared_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  t => [
    uniqueIndex("nar_dedupe_key_unique").on(t.dedupeKey),
    index("nar_person_state_created_idx").on(t.personId, t.state, t.createdAt),
    index("nar_family_created_idx").on(t.credentialFamilyId, t.createdAt),
  ]
);
