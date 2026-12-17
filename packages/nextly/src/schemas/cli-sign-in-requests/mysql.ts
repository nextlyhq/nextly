/**
 * `nextly_cli_sign_in_requests` — the command line's sign-ins waiting to be
 * approved, MySQL. See `./postgres.ts` for what each column holds.
 *
 * @module schemas/cli-sign-in-requests/mysql
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared.
// fallow-ignore-file code-duplication
import {
  bigint,
  index,
  int,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

import { users } from "../users/mysql";

import { CLI_SIGN_IN_REQUESTS_TABLE } from "./table-name";

export const nextlyCliSignInRequestsMysql = mysqlTable(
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
    approvedBy: varchar("approved_by", { length: 191 }).references(
      () => users.id,
      { onDelete: "cascade" }
    ),
    approvedAt: bigint("approved_at", { mode: "number" }),
    approverSessionEpoch: int("approver_session_epoch"),
    deniedAt: bigint("denied_at", { mode: "number" }),
    exchangeCodeHash: varchar("exchange_code_hash", { length: 64 }),
    spentAt: bigint("spent_at", { mode: "number" }),
  },
  t => [
    uniqueIndex("ncsr_user_code_hash_unique").on(t.userCodeHash),
    index("ncsr_expires_at_idx").on(t.expiresAt),
  ]
);
