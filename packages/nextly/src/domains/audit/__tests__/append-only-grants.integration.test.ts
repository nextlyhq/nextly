/**
 * The database permissions `docs/audit-log/append-only.mdx` gives, applied as
 * written, let the site do everything Nextly does to its logs and refuse the
 * rest, on PostgreSQL and MySQL.
 *
 * Each case makes a database of its own and migrates it as the owner (the
 * test server's superuser, as a deployment's migrations run), creates a site
 * user named for the run, and runs the page's statements with only the names
 * and the password put in. Then, connected as that site user, it runs Nextly's
 * own code for each thing that touches a log:
 *
 * - the activity writer and the security writer each add a row;
 * - erasing a staff user and erasing a person a plugin defines clear what
 *   identifies them;
 * - renaming a collection moves its activity rows;
 * - the retention pass deletes the rows past their window;
 *
 * and then edits a column nothing may edit, and empties a log, both refused.
 * With the page's optional statements as well, a delete of a row younger than
 * its window is refused, and the retention pass still deletes the old ones.
 *
 * SQLite has no users or permissions; the page says so, and the last case
 * holds it to that.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq, getTableName, inArray, type Table } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { readDialectUrl } from "../../../database/__tests__/integration/helpers/test-db";
import { createAdapter } from "../../../database/factory";
import { getDialectTables } from "../../../database/index";
import { SchemaRegistry } from "../../../database/schema-registry";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ActivityLogService } from "../../../services/dashboard/activity-log-service";
import { consoleLogger } from "../../../shared/types";
import { moveEntitySlug } from "../../entity-rename/move-entity-slug";
import { buildAuditLogWriter } from "../audit-log-writer";
import { eraseActorPersonalData } from "../erase-actor-personal-data";
import { erasePrincipalAuditRows } from "../erase-principal";
import { pruneAuditData } from "../prune";
import { resolveAuditRetentionConfig } from "../retention-config";

import {
  APPEND_ONLY_PAGE,
  appendOnlySql,
  statementsOf,
  type AppendOnlyBlock,
} from "./append-only-docs";
import { makeUser } from "./security-rows-fixture";

const DAY = 24 * 60 * 60 * 1000;

type Server = "postgresql" | "mysql";

/** One statement run on a connection, as the test's own SQL runs. */
type Run = (statement: string) => Promise<void>;

/** A connection of the test's own, as one database user. */
interface Connection {
  run: Run;
  close(): Promise<void>;
}

/** A raw connection to `url`, for the page's statements and the refusals. */
async function connect(dialect: Server, url: string): Promise<Connection> {
  if (dialect === "postgresql") {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url, max: 1 });
    return {
      run: async statement => {
        await pool.query(statement);
      },
      close: () => pool.end(),
    };
  }
  const { createPool } = await import("mysql2");
  const pool = createPool({ uri: url, connectionLimit: 1 });
  return {
    run: async statement => {
      await pool.promise().query(statement);
    },
    close: () => new Promise<void>(resolve => pool.end(() => resolve())),
  };
}

/** The Drizzle surface the fixtures and reads use. */
interface Db {
  insert(table: unknown): { values(rows: unknown): Promise<unknown> };
  select(): {
    from(table: unknown): {
      where(condition: unknown): Promise<Record<string, unknown>[]>;
    };
  };
}

/** What one case has to work with. */
interface Site {
  dialect: Server;
  /** The migrated instance, as the owner: fixtures and reads. */
  owner: TestNextly;
  ownerDb: Db;
  /** The adapter as the site's database user. */
  site: DrizzleAdapter;
  /** A raw connection as the site's database user. */
  siteSql: Connection;
}

/**
 * Make a database, migrate it as the owner, apply the page's `blocks` with
 * this run's names, and run `body` as the site's user; then remove the
 * database and the user, whatever happened.
 */
async function withSiteUser(
  dialect: Server,
  blocks: readonly AppendOnlyBlock[],
  body: (site: Site) => Promise<void>
): Promise<void> {
  const name = `nextly_ao_${randomBytes(6).toString("hex")}`;
  const password = `Pw-${randomBytes(12).toString("hex")}`;
  const scratch = await createScratchDatabase(dialect, "nextly_ao");
  const database = new URL(scratch.url).pathname.slice(1);
  const admin = await connect(dialect, readDialectUrl(dialect) ?? "");
  let owner: TestNextly | undefined;
  let ownerSql: Connection | undefined;
  let site: DrizzleAdapter | undefined;
  let siteSql: Connection | undefined;
  try {
    owner = await createTestNextly({
      adapter: (await createAdapter({
        type: dialect,
        url: scratch.url,
      } as Parameters<typeof createAdapter>[0])) as never,
    });
    ownerSql = await connect(dialect, scratch.url);
    for (const block of blocks) {
      const sql = appendOnlySql(block)
        .replaceAll(/\bsite_user\b/g, name)
        .replaceAll("choose-a-password", password)
        .replaceAll(/\byour_database\b/g, database);
      for (const statement of statementsOf(sql)) await ownerSql.run(statement);
    }
    const siteUrl = new URL(scratch.url);
    siteUrl.username = name;
    siteUrl.password = password;
    site = (await createAdapter({
      type: dialect,
      url: siteUrl.toString(),
    } as Parameters<typeof createAdapter>[0])) as DrizzleAdapter;
    // The tables by name, as a booted site's adapter has them.
    const registry = new SchemaRegistry(dialect);
    registry.registerStaticSchemas(getDialectTables(dialect));
    site.setTableResolver(registry);
    siteSql = await connect(dialect, siteUrl.toString());
    await body({
      dialect,
      owner,
      ownerDb: owner.adapter.getDrizzle() as unknown as Db,
      site,
      siteSql,
    });
  } finally {
    await siteSql?.close().catch(() => undefined);
    await site?.disconnect().catch(() => undefined);
    await ownerSql?.close().catch(() => undefined);
    await owner?.destroy().catch(() => undefined);
    await scratch.drop();
    // A PostgreSQL role is the whole server's, so it outlives the database.
    await admin
      .run(
        dialect === "postgresql"
          ? `DROP ROLE IF EXISTS ${name}`
          : `DROP USER IF EXISTS '${name}'@'%'`
      )
      .catch(() => undefined);
    await admin.close();
  }
}

/** The error a statement fails with, or `undefined` when it succeeds. */
async function failure(
  work: () => Promise<unknown>
): Promise<{ code?: string; errno?: number } | undefined> {
  try {
    await work();
    return undefined;
  } catch (error) {
    // Drizzle wraps the driver's error; the driver's carries the code.
    let at: unknown = error;
    for (let depth = 0; depth < 5 && at; depth++) {
      const { code, errno, cause } = at as {
        code?: unknown;
        errno?: unknown;
        cause?: unknown;
      };
      if (typeof code === "string" || typeof errno === "number") {
        return {
          ...(typeof code === "string" ? { code } : {}),
          ...(typeof errno === "number" ? { errno } : {}),
        };
      }
      at = cause;
    }
    return { code: String(error) };
  }
}

/** How each server refuses what a site user may not do. */
const REFUSED: Record<
  Server,
  {
    edit: { code?: string; errno?: number };
    empty: { code?: string; errno?: number };
  }
> = {
  // PostgreSQL: insufficient privilege, for both.
  postgresql: { edit: { code: "42501" }, empty: { code: "42501" } },
  // MySQL: the trigger's SIGNAL; TRUNCATE needs DROP, which it lacks.
  mysql: {
    edit: { code: "ER_SIGNAL_EXCEPTION", errno: 1644 },
    empty: { code: "ER_TABLEACCESS_DENIED_ERROR", errno: 1142 },
  },
};

/** An activity row of the owner's making, `days` old. */
function activityRow(days: number, over: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    userId: "someone",
    action: "update",
    collection: "ao_notes",
    createdAt: new Date(Date.now() - days * DAY),
    ...over,
  };
}

/** A security row of the owner's making, `days` old. */
function auditRow(days: number, over: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    kind: "login-succeeded",
    createdAt: new Date(Date.now() - days * DAY),
    ...over,
  };
}

/** The rows of `table` whose ids are `ids`, read as the owner. */
async function rowsById(
  db: Db,
  table: unknown,
  idColumn: unknown,
  ids: string[]
): Promise<Record<string, unknown>[]> {
  return db
    .select()
    .from(table)
    .where(inArray(idColumn as never, ids));
}

const SERVERS = getConfiguredTestDialects().filter(
  (dialect): dialect is Server => dialect !== "sqlite"
);

describe.each(SERVERS)(
  "the documented append-only permissions (%s)",
  dialect => {
    it("let the site write, erase, rename and prune, and refuse any other edit", async () => {
      await withSiteUser(
        dialect,
        [dialect === "postgresql" ? "PostgreSQL" : "MySQL"],
        async s => {
          const { activityLog, auditLog } = getDialectTables(dialect);
          const userId = await makeUser(
            s.owner,
            `ao-${randomUUID()}@example.com`
          );

          // Written by Nextly's own writers, as the site's user.
          await new ActivityLogService(
            s.site,
            consoleLogger
          ).logActivityOrThrow({
            actorType: "user",
            userId,
            action: "update",
            collection: "ao_posts",
            subjectKind: "collection",
            entryId: "e1",
          });
          await buildAuditLogWriter(name =>
            name === "adapter" ? s.site : undefined
          ).write({
            kind: "login-succeeded",
            actorUserId: userId,
            ipAddress: "203.0.113.7",
            userAgent: "Test browser",
            metadata: { strategy: "password" },
          });
          const written = {
            activity: await s.ownerDb
              .select()
              .from(activityLog)
              .where(eq(activityLog.userId, userId)),
            audit: await s.ownerDb
              .select()
              .from(auditLog)
              .where(eq(auditLog.actorUserId, userId)),
          };
          expect(written.activity).toHaveLength(1);
          expect(written.activity[0].userName).not.toBeNull();
          expect(written.audit).toHaveLength(1);
          expect(written.audit[0].ipAddress).toBe("203.0.113.7");

          // The rows only the owner's fixtures can make: a plugin's row naming the
          // user, a plugin-defined person's row, and rows past their window.
          const pluginRow = auditRow(1, {
            kind: "ao-plugin.linked",
            actorUserId: userId,
            metadata: { provider: "github" },
          });
          const personRow = auditRow(1, {
            kind: "ao-plugin.signed-in",
            actorPrincipalKind: "ao-plugin:customer",
            actorPrincipalId: "customer-1",
            ipAddress: "198.51.100.2",
            userAgent: "Customer browser",
            metadata: { provider: "github" },
          });
          const oldActivity = activityRow(200);
          const oldAudit = auditRow(400);
          await s.ownerDb
            .insert(auditLog)
            .values([pluginRow, personRow, oldAudit]);
          await s.ownerDb.insert(activityLog).values([oldActivity]);

          // Erasing a staff user, then a person a plugin defines.
          const site = s.site.getDrizzle() as never;
          await eraseActorPersonalData(
            site,
            { activityLog, auditLog } as never,
            userId,
            new Date()
          );
          await erasePrincipalAuditRows(
            site,
            auditLog as never,
            { kind: "ao-plugin:customer", id: "customer-1" },
            "digest-of-customer-1",
            new Date()
          );
          const [activityAfter] = await rowsById(
            s.ownerDb,
            activityLog,
            activityLog.id,
            [String(written.activity[0].id)]
          );
          expect(activityAfter).toMatchObject({
            userName: null,
            userEmail: null,
          });
          expect(activityAfter.identityErasedAt).not.toBeNull();
          const [auditAfter, pluginAfter, personAfter] = await Promise.all(
            [String(written.audit[0].id), pluginRow.id, personRow.id].map(
              async id =>
                (await rowsById(s.ownerDb, auditLog, auditLog.id, [id]))[0]
            )
          );
          expect(auditAfter).toMatchObject({
            ipAddress: null,
            userAgent: null,
          });
          expect(pluginAfter.metadata).toBeNull();
          expect(personAfter).toMatchObject({
            ipAddress: null,
            userAgent: null,
            metadata: null,
            actorPrincipalId: "digest-of-customer-1",
          });

          // Renaming the collection moves its activity row.
          await s.site.transaction(tx =>
            moveEntitySlug(tx, {
              dialect,
              present: new Set([getTableName(activityLog as Table)]),
              move: { kind: "collection", from: "ao_posts", to: "ao_articles" },
            })
          );
          expect(
            (
              await rowsById(s.ownerDb, activityLog, activityLog.id, [
                String(written.activity[0].id),
              ])
            )[0].collection
          ).toBe("ao_articles");

          // The retention pass deletes what is past each window, and only that.
          const pruned = await pruneAuditData(
            { adapter: s.site },
            resolveAuditRetentionConfig()
          );
          expect(pruned.activity).toBeGreaterThanOrEqual(1);
          expect(pruned.auth).toBeGreaterThanOrEqual(1);
          expect(
            await rowsById(s.ownerDb, activityLog, activityLog.id, [
              oldActivity.id,
            ])
          ).toEqual([]);
          expect(
            await rowsById(s.ownerDb, auditLog, auditLog.id, [oldAudit.id])
          ).toEqual([]);
          expect(
            await rowsById(s.ownerDb, auditLog, auditLog.id, [
              String(written.audit[0].id),
            ])
          ).toHaveLength(1);

          // Anything else is refused: an edit of a column no editor sets, on
          // either log, and emptying one.
          const refused = REFUSED[dialect];
          expect(
            await failure(() =>
              s.siteSql.run("UPDATE activity_log SET action = 'deleted'")
            )
          ).toEqual(refused.edit);
          expect(
            await failure(() =>
              s.siteSql.run("UPDATE audit_log SET kind = 'csrf-failed'")
            )
          ).toEqual(refused.edit);
          expect(
            await failure(() => s.siteSql.run("TRUNCATE TABLE audit_log"))
          ).toEqual(refused.empty);
          // The refusals changed nothing.
          expect(
            (
              await rowsById(s.ownerDb, auditLog, auditLog.id, [
                String(written.audit[0].id),
              ])
            )[0].kind
          ).toBe("login-succeeded");
        }
      );
    }, 300_000);

    it("with the optional statements, delete only what is past the window", async () => {
      const blocks: AppendOnlyBlock[] =
        dialect === "postgresql"
          ? ["PostgreSQL", "PostgreSQL, optional"]
          : ["MySQL", "MySQL, optional"];
      await withSiteUser(dialect, blocks, async s => {
        const { activityLog, auditLog } = getDialectTables(dialect);
        const recent = activityRow(1);
        const old = activityRow(200);
        const recentAudit = auditRow(1);
        const oldAudit = auditRow(400);
        await s.ownerDb.insert(activityLog).values([recent, old]);
        await s.ownerDb.insert(auditLog).values([recentAudit, oldAudit]);

        // A recent row, deleted directly: PostgreSQL's policy leaves it
        // without an error, MySQL's trigger refuses.
        const deleteRecent = () =>
          s.siteSql.run(`DELETE FROM activity_log WHERE id = '${recent.id}'`);
        if (dialect === "postgresql") {
          expect(await failure(deleteRecent)).toBeUndefined();
        } else {
          expect(await failure(deleteRecent)).toEqual(REFUSED.mysql.edit);
        }
        expect(
          await rowsById(s.ownerDb, activityLog, activityLog.id, [recent.id])
        ).toHaveLength(1);

        // The retention pass still deletes the old ones.
        await pruneAuditData(
          { adapter: s.site },
          resolveAuditRetentionConfig()
        );
        expect(
          await rowsById(s.ownerDb, activityLog, activityLog.id, [
            old.id,
            recent.id,
          ])
        ).toEqual([expect.objectContaining({ id: recent.id })]);
        expect(
          await rowsById(s.ownerDb, auditLog, auditLog.id, [
            oldAudit.id,
            recentAudit.id,
          ])
        ).toEqual([expect.objectContaining({ id: recentAudit.id })]);

        // And erasure still edits under the policies.
        const userId = await makeUser(
          s.owner,
          `ao-${randomUUID()}@example.com`
        );
        const named = activityRow(1, {
          userId,
          userName: "Sara",
          userEmail: "sara@example.com",
        });
        await s.ownerDb.insert(activityLog).values([named]);
        await eraseActorPersonalData(
          s.site.getDrizzle() as never,
          { activityLog, auditLog } as never,
          userId,
          new Date()
        );
        expect(
          (
            await rowsById(s.ownerDb, activityLog, activityLog.id, [named.id])
          )[0]
        ).toMatchObject({
          userName: null,
          userEmail: null,
        });
      });
    }, 300_000);
  }
);

describe("SQLite", () => {
  it("is said on the page to have no users or permissions to enforce this with", () => {
    const page = readFileSync(APPEND_ONLY_PAGE, "utf8");
    const section = page.slice(page.indexOf("## SQLite"));
    expect(section).toMatch(/no database users and no permissions/);
    expect(section).toMatch(/can't keep the log append-only/);
  });
});
