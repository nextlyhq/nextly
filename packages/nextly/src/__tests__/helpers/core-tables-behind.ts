/**
 * A database whose own Nextly tables an earlier release made: the columns and tables later
 * releases added are taken away again, and rows written then stay in the tables they touch. For
 * the tests of what brings such a database up to date.
 */
import { randomBytes } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { expect } from "vitest";

import { getDialectTables } from "../../database/index";
import type { SiteEnvironment } from "../../domains/environments/environments";
import { MetaService } from "../../domains/meta/services/meta-service";
import { SchemaOwnersRepository } from "../../domains/schema/ownership/schema-owners-repository";
import { introspectLiveSnapshot } from "../../domains/schema/pipeline/diff/introspect-live";

import { authTokenTables } from "../../schemas/auth-tokens";
import { webhookTables } from "../../schemas/webhooks";

import { createMysqlUser } from "./mysql-user";

const quiet = () => undefined;
const silentLogger = { debug: quiet, info: quiet, warn: quiet, error: quiet };

/** Columns later releases added, by table. */
export const LATER_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  api_keys: ["for_agent"],
  nextly_cli_credentials: [
    "allowed_by_roles",
    "audience",
    "client_id",
    "code_challenge",
    "connection_id",
    "redirect_uri",
    "scope",
  ],
  nextly_jobs: [
    "alerted_at",
    "alerted_fingerprint",
    "error_fingerprint",
    "stuck_since",
  ],
};

/** Tables later releases added. */
export const LATER_TABLES = [
  "nextly_cache_tag_stale_marks",
  "nextly_recent_items",
] as const;

/** The unique index over one of the later columns, which SQLite and MySQL will not drop with it. */
const CONNECTION_INDEX = "ncc_connection_id_unique";

export const quoted = (adapter: DrizzleAdapter, name: string): string =>
  adapter.dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

/** The columns of `table` as the database holds them; none where it has no such table. */
async function columnsIn(
  adapter: DrizzleAdapter,
  table: string
): Promise<string[]> {
  const live = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    [table]
  );
  return live.tables.flatMap(spec => spec.columns.map(column => column.name));
}

/** What the database lacks of the later columns and tables, one line each, sorted. */
export async function laterOnesMissing(
  adapter: DrizzleAdapter
): Promise<string[]> {
  const missing: string[] = [];
  for (const [table, columns] of Object.entries(LATER_COLUMNS)) {
    const held = await columnsIn(adapter, table);
    for (const column of columns) {
      if (!held.includes(column)) missing.push(`${table}.${column}`);
    }
  }
  for (const table of LATER_TABLES) {
    if ((await columnsIn(adapter, table)).length === 0) missing.push(table);
  }
  return missing.sort();
}

/** Everything `setBack` takes away, as `laterOnesMissing` lists it. */
export const ALL_LATER_ONES: readonly string[] = [
  ...Object.entries(LATER_COLUMNS).flatMap(([table, columns]) =>
    columns.map(column => `${table}.${column}`)
  ),
  ...LATER_TABLES,
].sort();

/** Take the later columns and tables away, with the index over one of them. */
export async function setBack(adapter: DrizzleAdapter): Promise<void> {
  const table = quoted(adapter, "nextly_cli_credentials");
  const index = quoted(adapter, CONNECTION_INDEX);
  await adapter.executeQuery(
    adapter.dialect === "mysql"
      ? `DROP INDEX ${index} ON ${table}`
      : `DROP INDEX ${index}`
  );
  for (const [name, columns] of Object.entries(LATER_COLUMNS)) {
    for (const column of columns) {
      await adapter.executeQuery(
        `ALTER TABLE ${quoted(adapter, name)} DROP COLUMN ${quoted(adapter, column)}`
      );
    }
  }
  for (const name of LATER_TABLES) {
    await adapter.executeQuery(`DROP TABLE ${quoted(adapter, name)}`);
  }
}

/** The tables `writeEarlierRows` writes to, with the row each holds. */
const EARLIER_ROWS = {
  users: "earlier-user",
  api_keys: "earlier-key",
  nextly_cli_credentials: "earlier-credential",
  nextly_jobs: "earlier-job",
} as const;

/** One row in each table that lacks columns, and the user they belong to, as written before them. */
export async function writeEarlierRows(adapter: DrizzleAdapter): Promise<void> {
  const now =
    adapter.dialect === "sqlite" ? "1700000000" : "'2024-01-02 03:04:05'";
  const yes = adapter.dialect === "postgresql" ? "true" : "1";
  const insert = (table: string, values: Record<string, string>) =>
    adapter.executeQuery(
      `INSERT INTO ${quoted(adapter, table)} (${Object.keys(values)
        .map(name => quoted(adapter, name))
        .join(", ")}) VALUES (${Object.values(values).join(", ")})`
    );
  await insert("users", {
    id: `'${EARLIER_ROWS.users}'`,
    email: "'earlier@example.com'",
    is_active: yes,
    created_at: now,
    updated_at: now,
  });
  await insert("api_keys", {
    id: `'${EARLIER_ROWS.api_keys}'`,
    name: "'Earlier'",
    key_hash: "'hash-of-the-earlier-key'",
    key_prefix: "'nx_earlier'",
    token_type: "'full-access'",
    user_id: `'${EARLIER_ROWS.users}'`,
    is_active: yes,
    created_at: now,
    updated_at: now,
  });
  await insert("nextly_cli_credentials", {
    id: `'${EARLIER_ROWS.nextly_cli_credentials}'`,
    purpose: "'sign-in'",
    user_id: `'${EARLIER_ROWS.users}'`,
    family_id: "'earlier-family'",
    door: "'browser'",
    created_at: "1700000000",
    ends_at: "4000000000",
  });
  await insert("nextly_jobs", {
    id: `'${EARLIER_ROWS.nextly_jobs}'`,
    slug: "'test:earlier'",
    state: "'pending'",
    attempt_count: "0",
    created_at: now,
    updated_at: now,
  });
}

/** Those rows as the database holds them, without the later columns, so two readings compare. */
export async function earlierRows(
  adapter: DrizzleAdapter
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [table, id] of Object.entries(EARLIER_ROWS)) {
    const [row] = await adapter.executeQuery<Record<string, unknown>>(
      `SELECT * FROM ${quoted(adapter, table)} WHERE id = '${id}'`
    );
    const later = LATER_COLUMNS[table] ?? [];
    out[table] =
      row === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(row).filter(([name]) => !later.includes(name))
          );
  }
  return out;
}

/**
 * Columns on the jobs table that Nextly does not declare, each with a value in the earlier job's
 * row: `probe_note`, with an index, for a hook of the configuration to declare; `departed_note`,
 * with an index, recorded as added by a plugin the configuration no longer lists; and one no
 * record or declaration explains, as a newer version would leave it.
 */
export async function writeColumnsOfOthers(
  adapter: DrizzleAdapter
): Promise<void> {
  const jobs = quoted(adapter, "nextly_jobs");
  for (const column of OTHERS_COLUMNS) {
    await adapter.executeQuery(
      `ALTER TABLE ${jobs} ADD COLUMN ${quoted(adapter, column)} VARCHAR(191)`
    );
    await adapter.executeQuery(
      `UPDATE ${jobs} SET ${quoted(adapter, column)} = 'kept ${column}'`
    );
  }
  for (const column of ["probe_note", "departed_note"]) {
    await adapter.executeQuery(
      `CREATE INDEX ${quoted(adapter, `idx_${column}`)} ON ${jobs} (${quoted(adapter, column)})`
    );
  }
  await new SchemaOwnersRepository(
    adapter.getDrizzle(),
    adapter.dialect
  ).upsert(
    (["column", "index"] as const).map(elementKind => ({
      tableName: "nextly_jobs",
      elementKind,
      elementName:
        elementKind === "column" ? "departed_note" : "idx_departed_note",
      ownerKind: "plugin" as const,
      ownerId: "@test/departed",
      migratedBy: "@test/departed",
      ownerVersion: null,
      schemaVersion: null,
      state: "active" as const,
    }))
  );
}

const OTHERS_COLUMNS = ["probe_note", "departed_note", "from_a_newer_version"];

/** Each of those columns with its value, and both indexes. */
export async function expectColumnsOfOthersKept(
  adapter: DrizzleAdapter
): Promise<void> {
  const [row] = await adapter.executeQuery<Record<string, unknown>>(
    `SELECT * FROM ${quoted(adapter, "nextly_jobs")} WHERE id = 'earlier-job'`
  );
  expect(row).toMatchObject(
    Object.fromEntries(OTHERS_COLUMNS.map(name => [name, `kept ${name}`]))
  );
  const live = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    ["nextly_jobs"]
  );
  expect(live.tables[0].indexes?.map(index => index.name)).toEqual(
    expect.arrayContaining(["idx_probe_note", "idx_departed_note"])
  );
}

/**
 * Give a column of the API keys the shape an earlier release declared: `description` as a short
 * text holding "kept", or `key_prefix` optional and empty, which this version requires.
 */
export async function asEarlierDeclared(
  adapter: DrizzleAdapter,
  column: "description" | "key_prefix"
): Promise<void> {
  const keys = quoted(adapter, "api_keys");
  const earlier =
    column === "description"
      ? "VARCHAR(50)"
      : adapter.dialect === "sqlite"
        ? "TEXT"
        : "VARCHAR(16)";
  await adapter.executeQuery(`ALTER TABLE ${keys} DROP COLUMN ${column}`);
  await adapter.executeQuery(
    `ALTER TABLE ${keys} ADD COLUMN ${column} ${earlier}`
  );
  if (column === "description") {
    await adapter.executeQuery(`UPDATE ${keys} SET description = 'kept'`);
  }
}

/** The type `api_keys.description` has now, and the earlier key's row. */
export async function earlierKey(
  adapter: DrizzleAdapter
): Promise<{ type: string | undefined; row: Record<string, unknown> }> {
  const live = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    ["api_keys"]
  );
  const [row] = await adapter.executeQuery<Record<string, unknown>>(
    `SELECT * FROM ${quoted(adapter, "api_keys")} WHERE id = 'earlier-key'`
  );
  return {
    type: live.tables[0].columns.find(c => c.name === "description")?.type,
    row,
  };
}

/** The core changes the schema ledger records, so a start that made none is told apart. */
export async function coreChangesRecorded(
  adapter: DrizzleAdapter
): Promise<number> {
  const rows = await adapter.executeQuery<Record<string, unknown>>(
    `SELECT id FROM nextly_schema_events WHERE event_type = 'core_apply'`
  );
  return rows.length;
}

/**
 * A way into the database that may not change the core tables, and how to take it away again. It
 * may create tables, and alter the schema lock's own: taking the lock does both, before anything
 * else is changed, so an account without them never reaches the core tables. On PostgreSQL altering
 * takes owning a table, so there it owns the lock's and no other. SQLite has no accounts, so there something is put in the way of one of the missing tables
 * instead: an index of its name, which the database refuses a table beside.
 */
export async function limitedAccess(
  world: { url: string },
  adapter: DrizzleAdapter
): Promise<{ url: string | undefined; remove: () => Promise<void> }> {
  const run = (statement: string) => adapter.executeQuery(statement);
  if (adapter.dialect === "sqlite") {
    await run(`CREATE INDEX "nextly_recent_items" ON "users" ("name")`);
    return { url: undefined, remove: async () => {} };
  }
  const name = `nextly_rows_${randomBytes(6).toString("hex")}`;
  const password = randomBytes(12).toString("hex");
  if (adapter.dialect === "mysql") {
    const database = new URL(world.url).pathname.slice(1);
    const url = await createMysqlUser(run, world.url, {
      name,
      password,
      grants: [
        `SELECT, INSERT, UPDATE, DELETE, CREATE ON \`${database}\`.*`,
        ...["nextly_schema_lock", "nextly_field_group_lock"].map(
          table => `ALTER ON \`${database}\`.\`${table}\``
        ),
      ],
    });
    return {
      url,
      remove: async () => {
        await run(`DROP USER IF EXISTS '${name}'@'%'`);
      },
    };
  }
  await run(`CREATE ROLE "${name}" LOGIN PASSWORD '${password}'`);
  for (const grant of [
    "USAGE, CREATE ON SCHEMA public",
    "SELECT, INSERT, UPDATE, DELETE, REFERENCES ON ALL TABLES IN SCHEMA public",
    "USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public",
  ]) {
    await run(`GRANT ${grant} TO "${name}"`);
  }
  for (const table of [
    "nextly_schema_lock",
    "nextly_field_group_lock",
    "nextly_migrate_lock",
  ]) {
    await run(`ALTER TABLE "${table}" OWNER TO "${name}"`);
  }
  const url = new URL(world.url);
  url.username = name;
  url.password = password;
  return {
    url: url.toString(),
    remove: async () => {
      // Its tables stay, with the account that made it.
      await run(`REASSIGN OWNED BY "${name}" TO CURRENT_USER`);
      await run(`DROP OWNED BY "${name}"`);
      await run(`DROP ROLE "${name}"`);
    },
  };
}

/** What a database's stamp says, as a site's start or a deploy's migrate leaves it; `undefined` for none. */
export async function stampAs(
  adapter: DrizzleAdapter,
  stamp: SiteEnvironment | "unreadable" | undefined
): Promise<void> {
  const meta = new MetaService(adapter, silentLogger);
  if (stamp === undefined) return meta.delete("site.stamp");
  await meta.upsert(
    "site.stamp",
    stamp === "unreadable"
      ? { v: 2 }
      : {
          v: 1,
          stamp: {
            environment: stamp,
            environmentSource: "config",
            siteId: null,
            stampedAt: "2026-01-02T03:04:05.000Z",
            stampedBy: "migrate",
            hostProject: null,
            storageFingerprint: null,
            databaseFingerprint: null,
            adoptedFrom: null,
          },
          developmentMark: null,
        }
  );
}

/**
 * Take away a unique index of the versions over columns every release since had, as before it was
 * declared: the one over the working draft's key, or the one over a document's version numbers.
 */
export async function withoutVersionsIndex(
  adapter: DrizzleAdapter,
  name: "nextly_versions_working_draft_uidx" | "nextly_versions_seq_uidx"
): Promise<void> {
  const index = quoted(adapter, name);
  await adapter.executeQuery(
    adapter.dialect === "mysql"
      ? `DROP INDEX ${index} ON ${quoted(adapter, "nextly_versions")}`
      : `DROP INDEX ${index}`
  );
}

/** The webhook address an earlier release stored readable; no line may ever hold it. */
export const READABLE_ADDRESS =
  "https://hooks.example.com/services/T0/earlier-key";

/**
 * Rows as an earlier release left them, which `nextly migrate` changes: a webhook address stored
 * readable, and a password-reset link past its time that names no account.
 */
export async function writeRowsOfBefore(
  adapter: DrizzleAdapter
): Promise<void> {
  const db = adapter.getDrizzle<{
    insert(table: unknown): { values(row: unknown): Promise<unknown> };
  }>();
  await db.insert(webhookTables(adapter.dialect).nextlyWebhooks).values({
    id: "earlier-webhook",
    name: "Earlier",
    url: READABLE_ADDRESS,
    urlPrefix: null,
    enabled: true,
    eventTypes: ["entry.published"],
    secretHash: [],
    secretPrefix: "whsec_",
  });
  await db.insert(authTokenTables(adapter.dialect).passwordResetTokens).values({
    identifier: "earlier@example.com",
    tokenHash: "hash-of-the-earlier-link",
    expires: new Date("2024-01-02T03:04:05.000Z"),
    userId: null,
  });
}

/** The account whose link `writeAnUnboundLink` leaves, and one verified with no record of how. */
const [LEAVING, VERIFIED] = ["leaving", "verified-earlier"];

/**
 * A verification link of before links named their account, one that can be tied to its account,
 * and another account whose verified address has no record of how: an earlier step's row.
 */
export async function writeAnUnboundLink(
  adapter: DrizzleAdapter
): Promise<void> {
  const db = adapter.getDrizzle<{
    insert(table: unknown): { values(row: unknown): Promise<unknown> };
  }>();
  const { users } = getDialectTables(adapter.dialect);
  const longAgo = new Date("2024-01-02T03:04:05.000Z");
  for (const id of [LEAVING, VERIFIED]) {
    await db.insert(users).values({
      id,
      email: `${id}@example.com`,
      isActive: true,
      emailVerified: id === VERIFIED ? longAgo : null,
      emailVerifiedVia: null,
      createdAt: longAgo,
      updatedAt: longAgo,
    });
  }
  await db
    .insert(authTokenTables(adapter.dialect).emailVerificationTokens)
    .values({
      identifier: `${LEAVING}@example.com`,
      tokenHash: "hash-of-the-link-to-tie",
      expires: new Date(Date.now() + 12 * 60 * 60 * 1000),
      userId: null,
    });
}

/**
 * `db`, whose next look for the account a link belongs to finds it, and which `other` then deletes
 * before anything else is asked: an account that goes between the reading and the tying.
 */
export function whoseAccountLeaves(
  db: unknown,
  other: DrizzleAdapter
): unknown {
  type Rows = Promise<Record<string, unknown>[]>;
  type Limited = Rows & { for(strength: string): Rows };
  type Select = (fields: Record<string, unknown>) => {
    from(table: unknown): {
      where(condition: unknown): Rows & { limit(rows: number): Limited };
    };
  };
  const target = db as { select: Select };
  return new Proxy(target, {
    get(on, key) {
      const value: unknown = Reflect.get(on, key, on);
      if (key !== "select") {
        return typeof value === "function" ? value.bind(on) : value;
      }
      // The look by address reads when the account was made and changed; no other read here does.
      return (fields: Record<string, unknown>) =>
        !("updatedAt" in fields)
          ? on.select(fields)
          : {
              from: (table: unknown) => ({
                where: (condition: unknown) => ({
                  limit: async (rows: number) => {
                    const found = await on
                      .select(fields)
                      .from(table)
                      .where(condition)
                      .limit(rows);
                    expect(found).toHaveLength(1);
                    await other.executeQuery(
                      `DELETE FROM users WHERE id = '${LEAVING}'`
                    );
                    return found;
                  },
                }),
              }),
            };
    },
  });
}

/** The links of that kind left, and how the other account's address is said to be verified. */
export async function afterTheAccountLeft(
  adapter: DrizzleAdapter
): Promise<{ links: number; verifiedVia: unknown }> {
  const links = await adapter.executeQuery(
    `SELECT id FROM email_verification_tokens`
  );
  const [row] = await adapter.executeQuery<Record<string, unknown>>(
    `SELECT email_verified_via FROM users WHERE id = '${VERIFIED}'`
  );
  return { links: links.length, verifiedVia: row?.email_verified_via };
}

/** Those rows now: the address as stored, its prefix, and how many such links there are. */
export async function rowsOfBefore(
  adapter: DrizzleAdapter
): Promise<{ url: unknown; prefix: unknown; links: number }> {
  const [webhook] = await adapter.executeQuery<Record<string, unknown>>(
    `SELECT url, url_prefix FROM nextly_webhooks WHERE id = 'earlier-webhook'`
  );
  const links = await adapter.executeQuery(
    `SELECT id FROM password_reset_tokens`
  );
  return {
    url: webhook?.url,
    prefix: webhook?.url_prefix ?? null,
    links: links.length,
  };
}

/** `rowsOfBefore` where nothing touched them. */
export const ROWS_OF_BEFORE = { url: READABLE_ADDRESS, prefix: null, links: 1 };

/** The two core columns naming the user who uploaded a file or made a folder. */
const USER_COLUMNS = [
  ["media", "uploaded_by"],
  ["media_folders", "created_by"],
] as const;

/** Drops the keys to users the media tables hold, whatever they are named. */
export async function withoutUserKeysOnMedia(
  adapter: DrizzleAdapter
): Promise<void> {
  const live = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    USER_COLUMNS.map(([table]) => table)
  );
  for (const [table, column] of USER_COLUMNS) {
    const key = live.tables
      .find(each => each.name === table)
      ?.foreignKeys?.find(each => each.columns.includes(column));
    if (key === undefined) throw new Error(`no key on ${table}.${column}`);
    await adapter.executeQuery(
      `ALTER TABLE ${quoted(adapter, table)} DROP ${adapter.dialect === "mysql" ? "FOREIGN KEY" : "CONSTRAINT"} ${quoted(adapter, key.name)}`
    );
  }
}

/**
 * Puts both of a user's keys on the media tables back to the rules an earlier release declared
 * (their rows go with the user, and a folder's creator may not be empty), with every column as it
 * is, and one user's file and folder in them. Answers readers of the rules and of those rows.
 */
export async function withEarlierDeleteRules(adapter: DrizzleAdapter) {
  const run = (statement: string) =>
    adapter.executeQuery<Record<string, unknown>>(statement);
  const { dialect } = adapter;
  if (dialect === "sqlite") {
    // SQLite changes a key only by making its table again: from the database's own statement.
    await run("PRAGMA foreign_keys = OFF");
    for (const [table, column] of USER_COLUMNS) {
      const made = await run(
        `SELECT type, name, sql FROM sqlite_master WHERE tbl_name = '${table}' AND sql IS NOT NULL`
      );
      const now = String(made.find(each => each.type === "table")?.sql);
      const earlier = now
        .replace(
          new RegExp(
            // The column's name in whichever quote the statement keeps it.
            `(FOREIGN KEY \\(.${column}.\\)[^,\\n]*ON DELETE )SET NULL`,
            "i"
          ),
          "$1CASCADE"
        )
        .replace(/([`"]created_by[`"] text)(,)/i, "$1 NOT NULL$2");
      if (earlier === now) throw new Error(`no such key in: ${now}`);
      await run(`DROP TABLE "${table}"`);
      await run(earlier);
      for (const index of made.filter(each => each.type === "index")) {
        await run(String(index.sql));
      }
    }
    await run("PRAGMA foreign_keys = ON");
  } else {
    await withoutUserKeysOnMedia(adapter);
    if (dialect === "postgresql") {
      await run(
        "ALTER TABLE media_folders ALTER COLUMN created_by SET NOT NULL"
      );
    } else {
      const [column] = await run(
        "SELECT COLUMN_TYPE AS type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'media_folders' AND COLUMN_NAME = 'created_by'"
      );
      await run(
        `ALTER TABLE media_folders MODIFY created_by ${String(column.type)} NOT NULL`
      );
    }
    for (const [table, column] of USER_COLUMNS) {
      await run(
        `ALTER TABLE ${table} ADD CONSTRAINT ${table}_${column}_users_id_fk FOREIGN KEY (${column}) REFERENCES users (id) ON DELETE CASCADE`
      );
    }
  }
  const now = dialect === "sqlite" ? "1700000000" : "'2024-01-02 03:04:05'";
  const yes = dialect === "postgresql" ? "true" : "1";
  await run(
    `INSERT INTO users (id, email, is_active, created_at, updated_at) VALUES ('library-owner', 'library@example.com', ${yes}, ${now}, ${now})`
  );
  await run(
    `INSERT INTO media_folders (id, name, created_by, created_at, updated_at) VALUES ('library-folder', 'Kept', 'library-owner', ${now}, ${now})`
  );
  await run(
    `INSERT INTO media (id, filename, original_filename, mime_type, size, url, folder_id, uploaded_by, uploaded_at, updated_at) VALUES ('library-file', 'a.pdf', 'a.pdf', 'application/pdf', 7, '/uploads/a.pdf', 'library-folder', 'library-owner', ${now}, ${now})`
  );
  return {
    rules: async () => {
      const live = await introspectLiveSnapshot(adapter.getDrizzle(), dialect, [
        "media",
        "media_folders",
      ]);
      const table = (name: string) => live.tables.find(t => t.name === name);
      const ruleOf = (name: string, column: string) =>
        table(name)?.foreignKeys?.find(key => key.columns.includes(column))
          ?.onDelete;
      return {
        uploader: ruleOf("media", "uploaded_by"),
        creator: ruleOf("media_folders", "created_by"),
        creatorMayBeEmpty: table("media_folders")?.columns.find(
          column => column.name === "created_by"
        )?.nullable,
      };
    },
    rows: async () => ({
      media: (await run("SELECT id, uploaded_by FROM media")).map(row => ({
        ...row,
      })),
      folders: (await run("SELECT id, created_by FROM media_folders")).map(
        row => ({ ...row })
      ),
    }),
  };
}
