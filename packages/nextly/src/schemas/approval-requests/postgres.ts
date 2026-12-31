/**
 * `nextly_approval_requests` — one row per run held for a person's approval
 * on the approval page, PostgreSQL.
 *
 * - `state` is where the request stands (`./types`). `person_id` is the
 *   person it waits for: the person the caller acts for, who alone may
 *   decide it. No foreign key, as on the data runs: the record outlives an
 *   account deleted later, as an activity record does.
 * - `caller_kind`, `credential_id` and `credential_family_id` name the
 *   caller: a person's command-line sign-in or an agent pass made from one,
 *   and the sign-in both descend from. A request is withdrawn, listed and
 *   read only within that family. `agent_name`, `door`, `machine` and
 *   `environment` say who asked, through which door, from where, and what
 *   the site was when it asked.
 * - `items` (JSON) holds what runs once approved, one per operation, in
 *   order: the operation, its input as the caller sent it, the plan's id,
 *   fingerprint, level, steps and summary. Inputs and steps are cleared
 *   once the request ends (`inputs_cleared_at`), as they may hold personal
 *   data; the summary (JSON: the title and the counts per kind) stays.
 * - `dedupe_key` is a hash of the person, the credential and the items'
 *   fingerprints while the request waits, and null once it ends: asking
 *   again for the same plan finds the request that waits rather than
 *   making a second. Unique, and many nulls are allowed on every dialect.
 * - `run_id` names the data run a long plan runs in, recorded waiting for
 *   approval when the request is made.
 * - `decided_*` say who decided, how and when, on which device and from
 *   where; `pass_at_approval` is whether the caller's credential stood when
 *   it was approved, ended at its natural end, or was revoked, signed out
 *   or its person deactivated.
 * - `result` (JSON) is what each item's run ended with; `error_code` why a
 *   request did not run or failed.
 *
 * Times are milliseconds since the epoch, as on the CLI credentials and
 * sign-in requests the request's caller holds.
 *
 * @module schemas/approval-requests/postgres
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  bigint,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

import { APPROVAL_REQUESTS_TABLE } from "./table-name";
import type { ApprovalRequestState } from "./types";

export const nextlyApprovalRequestsPg = pgTable(
  APPROVAL_REQUESTS_TABLE,
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    state: varchar("state", { length: 32 })
      .$type<ApprovalRequestState>()
      .notNull(),
    personId: text("person_id").notNull(),
    callerKind: varchar("caller_kind", { length: 32 }).notNull(),
    credentialId: varchar("credential_id", { length: 64 }).notNull(),
    credentialFamilyId: varchar("credential_family_id", {
      length: 64,
    }).notNull(),
    agentName: text("agent_name"),
    door: varchar("door", { length: 16 }).notNull(),
    machine: text("machine"),
    environment: varchar("environment", { length: 32 }).notNull(),
    items: jsonb("items").notNull(),
    summary: jsonb("summary").notNull(),
    dedupeKey: varchar("dedupe_key", { length: 64 }),
    runId: varchar("run_id", { length: 64 }),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    endsAt: bigint("ends_at", { mode: "number" }).notNull(),
    decidedAt: bigint("decided_at", { mode: "number" }),
    decidedBy: text("decided_by"),
    decidedVia: varchar("decided_via", { length: 16 }),
    decidedDevice: text("decided_device"),
    decidedPlace: text("decided_place"),
    passAtApproval: varchar("pass_at_approval", { length: 32 }),
    result: jsonb("result"),
    errorCode: varchar("error_code", { length: 64 }),
    ranAt: bigint("ran_at", { mode: "number" }),
    inputsClearedAt: bigint("inputs_cleared_at", { mode: "number" }),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  t => [
    // One waiting request per plan and caller: null once it ends.
    uniqueIndex("nar_dedupe_key_unique").on(t.dedupeKey),
    // A person's requests in a state, newest first.
    index("nar_person_state_created_idx").on(t.personId, t.state, t.createdAt),
    // A credential family's requests, newest first, for the caller's list.
    index("nar_family_created_idx").on(t.credentialFamilyId, t.createdAt),
  ]
);
