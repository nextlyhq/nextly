/**
 * `nextly_cli_credentials` on MySQL. See `postgres.ts` for what each column
 * is for. The user id is `varchar(191)`, as `users.id` is on MySQL.
 *
 * @module schemas/cli-credentials/mysql
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and
// `sqlite-core-tables.test.ts` with the schema pipeline's own checks hold
// them in step.
// fallow-ignore-file code-duplication
import {
  bigint,
  index,
  int,
  mysqlTable,
  text,
  uniqueIndex,
  varbinary,
  varchar,
} from "drizzle-orm/mysql-core";

import { users } from "../users/mysql";

import { CLI_CREDENTIALS_TABLE } from "./table-name";

export const nextlyCliCredentialsMysql = mysqlTable(
  CLI_CREDENTIALS_TABLE,
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    purpose: varchar("purpose", { length: 32 }).notNull(),
    userId: varchar("user_id", { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    familyId: varchar("family_id", { length: 64 }).notNull(),
    parentId: varchar("parent_id", { length: 64 }),
    agentName: text("agent_name"),
    door: varchar("door", { length: 32 }).notNull(),
    machine: text("machine"),
    refreshTokenHash: varchar("refresh_token_hash", { length: 64 }),
    refreshGeneration: int("refresh_generation").notNull().default(0),
    sessionEpoch: int("session_epoch").notNull().default(0),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    lastUsedAt: bigint("last_used_at", { mode: "number" }),
    idleEndsAt: bigint("idle_ends_at", { mode: "number" }),
    endsAt: bigint("ends_at", { mode: "number" }).notNull(),
    revokedAt: bigint("revoked_at", { mode: "number" }),
    revokedReason: varchar("revoked_reason", { length: 32 }),
    // The connection id and the audience are compared exactly, letter case
    // included, as PostgreSQL and SQLite compare them: MySQL's usual
    // collations fold case (and trailing spaces), so on a `varchar` two ids
    // differing only in case would collide in the unique index, and a plugin
    // whose door differed only in case would match another's passes. Bytes
    // compare as bytes, as `schedule_key` relies on.
    connectionId: varbinary("connection_id", { length: 64 }),
    allowedByRoles: text("allowed_by_roles"),
    audience: varbinary("audience", { length: 512 }),
    clientId: varchar("client_id", { length: 512 }),
    redirectUri: text("redirect_uri"),
    codeChallenge: varchar("code_challenge", { length: 64 }),
    scope: varchar("scope", { length: 1024 }),
    // Read by the pass's id and never compared, so an ordinary text.
    ceiling: text("ceiling"),
    // Bytes, as the connection id and the audience are: a plugin's name is
    // compared exactly, so one differing only in case is another plugin.
    issuedBy: varbinary("issued_by", { length: 255 }),
  },
  t => [
    index("ncc_user_id_idx").on(t.userId),
    index("ncc_family_id_idx").on(t.familyId),
    index("ncc_ends_at_idx").on(t.endsAt),
    uniqueIndex("ncc_connection_id_unique").on(t.connectionId),
  ]
);
