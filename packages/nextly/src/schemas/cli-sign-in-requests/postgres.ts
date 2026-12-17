/**
 * `nextly_cli_sign_in_requests` — the command line's sign-ins waiting to be
 * approved, PostgreSQL.
 *
 * One row per sign-in the command line started, kept for its ten minutes and
 * swept once they end. Every secret in a row is a hash: the browser way's
 * exchange code and the phone way's poll token as their SHA-256, the phone
 * way's short code as an HMAC under a key derived from the site's secret, so
 * a copy of the database recovers none of them.
 *
 * - `flow` is `browser` or `phone`. The browser way keeps the PKCE challenge,
 *   the loopback redirect and the state; the phone way keeps its code's and
 *   poll token's hashes.
 * - `user_code_hash` is unique, so a typed code finds at most one sign-in.
 *   Null on a browser sign-in, which all three dialects let many rows share.
 * - `machine`, `system` and `place` are what the sign-in pages show.
 * - `approved_by` is the person who approved; their sign-in is made for them
 *   alone. Deleted with the account.
 * - `approver_session_epoch` is their session epoch when they approved
 *   (`users.session_epoch`): the sign-in is made only while it still stands,
 *   so ending their sessions ends an approval the command line has not yet
 *   finished.
 * - Deciding and finishing are conditional updates of one row (`approved_at`,
 *   `denied_at`, `spent_at` from null), so only one caller wins on any
 *   instance. Times are milliseconds since the epoch on every dialect.
 *
 * @module schemas/cli-sign-in-requests/postgres
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  bigint,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

import { users } from "../users/postgres";

import { CLI_SIGN_IN_REQUESTS_TABLE } from "./table-name";

export const nextlyCliSignInRequestsPg = pgTable(
  CLI_SIGN_IN_REQUESTS_TABLE,
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    flow: varchar("flow", { length: 16 }).notNull(),
    codeChallenge: varchar("code_challenge", { length: 64 }),
    redirectUri: text("redirect_uri"),
    state: varchar("state", { length: 128 }),
    userCodeHash: varchar("user_code_hash", { length: 64 }),
    pollTokenHash: varchar("poll_token_hash", { length: 64 }),
    machine: text("machine"),
    system: text("system"),
    place: text("place"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    approvedBy: text("approved_by").references(() => users.id, {
      onDelete: "cascade",
    }),
    approvedAt: bigint("approved_at", { mode: "number" }),
    approverSessionEpoch: integer("approver_session_epoch"),
    deniedAt: bigint("denied_at", { mode: "number" }),
    exchangeCodeHash: varchar("exchange_code_hash", { length: 64 }),
    spentAt: bigint("spent_at", { mode: "number" }),
  },
  t => [
    // A typed code finds one sign-in, and two live ones never share a code.
    uniqueIndex("ncsr_user_code_hash_unique").on(t.userCodeHash),
    // Ended sign-ins, for sweeping them out.
    index("ncsr_expires_at_idx").on(t.expiresAt),
  ]
);
