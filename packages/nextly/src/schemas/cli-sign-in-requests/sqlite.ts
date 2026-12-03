/**
 * `nextly_cli_sign_in_requests` — the command line's sign-ins waiting to be
 * approved, SQLite. See `./postgres.ts` for what each column holds.
 *
 * @module schemas/cli-sign-in-requests/sqlite
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared.
// fallow-ignore-file code-duplication
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { users } from "../users/sqlite";

import { CLI_SIGN_IN_REQUESTS_TABLE } from "./table-name";

export const nextlyCliSignInRequestsSqlite = sqliteTable(
  CLI_SIGN_IN_REQUESTS_TABLE,
  {
    id: text("id").primaryKey(),
    flow: text("flow").notNull(),
    codeChallenge: text("code_challenge"),
    redirectUri: text("redirect_uri"),
    state: text("state"),
    userCodeHash: text("user_code_hash"),
    pollTokenHash: text("poll_token_hash"),
    machine: text("machine"),
    system: text("system"),
    place: text("place"),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    approvedBy: text("approved_by").references(() => users.id, {
      onDelete: "cascade",
    }),
    approvedAt: integer("approved_at"),
    approverSessionEpoch: integer("approver_session_epoch"),
    deniedAt: integer("denied_at"),
    exchangeCodeHash: text("exchange_code_hash"),
    spentAt: integer("spent_at"),
  },
  t => [
    uniqueIndex("ncsr_user_code_hash_unique").on(t.userCodeHash),
    index("ncsr_expires_at_idx").on(t.expiresAt),
  ]
);
