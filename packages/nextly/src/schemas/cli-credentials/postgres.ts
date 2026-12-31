/**
 * `nextly_cli_credentials` — the credentials the command line and agents
 * hold for a site, PostgreSQL.
 *
 * One row per CLI sign-in, per agent pass and per AI-app pass. Kept apart
 * from `refresh_tokens`, whose rows belong to the admin's cookie session and
 * follow its rules.
 *
 * - `purpose` is what the credential is: `cli-sign-in`, `agent-pass` or
 *   `ai-app-pass`. A token is accepted only for its row's purpose.
 * - `door` is where it may be used: `command` (the CLI's door) or `ai-app`
 *   (the AI apps' door). A credential is refused at any other door.
 * - `family_id` is the sign-in a credential descends from: a sign-in's own
 *   id, and for an agent pass the sign-in it was made from, which
 *   `parent_id` also names. Revoking a sign-in revokes its whole family.
 * - `refresh_token_hash` is the SHA-256 of the sign-in's or AI-app pass's
 *   current refresh token (for an AI-app pass at generation 0, of the
 *   one-use code its consent handed out), never the token itself, and null
 *   on an agent pass, which has none.
 *   `refresh_generation` counts its replacements: every renewal moves it,
 *   so a renewal can be a compare-and-set on it and an earlier token is
 *   recognised as replaced.
 * - `session_epoch` is the person's session epoch (`users.session_epoch`)
 *   when the sign-in was made, copied to its passes. Deactivating the person
 *   or an administrator setting their password raises the user row's epoch,
 *   and a credential made at an earlier one is refused from then on.
 * - Times are milliseconds since the epoch, the same integer on every
 *   dialect. `idle_ends_at` is when an unused sign-in ends (null on a pass);
 *   `ends_at` is the end nothing extends. `revoked_at` and `revoked_reason`
 *   say when and why it was ended early.
 * - `connection_id` is the AI-app connection an AI-app pass was issued for,
 *   by the id the AI apps' door gave it; revoking the connection, or a
 *   refresh token presented twice, ends the row that names it. Unique: a
 *   connection has one pass, whoever consents first. Null on every other
 *   credential.
 * - `allowed_by_roles` is a JSON array of the ids of the roles the person
 *   held when they consented to an AI-app pass. The pass stands only while
 *   they hold every one of them. Null on every other credential.
 * - `audience` is the resource an AI-app pass was consented for, such as the
 *   AI apps' door's address: its access tokens are signed for it, as their
 *   `aud` claim, and accepted only by a door serving it. Null on every other
 *   credential.
 * - `client_id`, `redirect_uri` and `code_challenge` bind an AI-app pass's
 *   one-use code to the AI app that asked for it: the code is exchanged only
 *   by that client, naming the same redirect address, with the PKCE (S256)
 *   verifier whose SHA-256 is the challenge, and its refresh token is renewed
 *   only by that client. Null on every other credential.
 * - `scope` is what the person allowed, in the AI apps' door's own words,
 *   kept for the door to read back; core never interprets it.
 * - `ceiling` is what the person allowed an AI-app pass in core's own terms, a
 *   JSON object: the level (`read` or `draft`) and, when they named any, the
 *   collections. A pass with none is refused. Null on every other credential.
 * - `issued_by` is the plugin that began an AI-app pass, by its name when the
 *   site started: only that plugin may check, renew or end the pass. A pass
 *   with none is refused. Null on every other credential.
 *
 * @module schemas/cli-credentials/postgres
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

import { CLI_CREDENTIALS_TABLE } from "./table-name";

export const nextlyCliCredentialsPg = pgTable(
  CLI_CREDENTIALS_TABLE,
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    purpose: varchar("purpose", { length: 32 }).notNull(),
    // Deleted with the account, so a credential never outlives its person.
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    familyId: varchar("family_id", { length: 64 }).notNull(),
    parentId: varchar("parent_id", { length: 64 }),
    agentName: text("agent_name"),
    door: varchar("door", { length: 32 }).notNull(),
    machine: text("machine"),
    refreshTokenHash: varchar("refresh_token_hash", { length: 64 }),
    refreshGeneration: integer("refresh_generation").notNull().default(0),
    sessionEpoch: integer("session_epoch").notNull().default(0),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
    lastUsedAt: bigint("last_used_at", { mode: "number" }),
    idleEndsAt: bigint("idle_ends_at", { mode: "number" }),
    endsAt: bigint("ends_at", { mode: "number" }).notNull(),
    revokedAt: bigint("revoked_at", { mode: "number" }),
    revokedReason: varchar("revoked_reason", { length: 32 }),
    connectionId: varchar("connection_id", { length: 64 }),
    allowedByRoles: text("allowed_by_roles"),
    audience: varchar("audience", { length: 512 }),
    clientId: varchar("client_id", { length: 512 }),
    redirectUri: text("redirect_uri"),
    codeChallenge: varchar("code_challenge", { length: 64 }),
    scope: varchar("scope", { length: 1024 }),
    ceiling: text("ceiling"),
    issuedBy: varchar("issued_by", { length: 255 }),
  },
  t => [
    // A person's credentials, for listing and revoking them.
    index("ncc_user_id_idx").on(t.userId),
    // A sign-in's family, revoked together.
    index("ncc_family_id_idx").on(t.familyId),
    // Ended rows, for clearing them out.
    index("ncc_ends_at_idx").on(t.endsAt),
    // An AI-app connection's one pass: unique, so two consents racing for
    // one connection record one pass, and the other's write is refused.
    // NULL on every other credential, which a unique index allows many of
    // on every dialect.
    uniqueIndex("ncc_connection_id_unique").on(t.connectionId),
  ]
);
