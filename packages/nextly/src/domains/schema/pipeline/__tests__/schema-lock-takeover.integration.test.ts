/**
 * A run that takes over a lapsed schema lock makes its first change only once every statement of
 * the earlier holder has ended, on PostgreSQL and MySQL.
 *
 * The earlier holder is a second process whose statement waits on a table this suite keeps busy.
 * It is paused past its lease, or killed, while the statement waits; a second run then takes the
 * lock, makes its first change and lets the table go. The earlier holder's statement, which the
 * database would otherwise run as soon as the table was free, never lands.
 *
 * SQLite runs one writer at a time: a statement of the holder that is still running keeps every
 * other run from claiming the row at all, so there is no takeover to fence there.
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { createMySqlAdapter } from "@nextlyhq/adapter-mysql";
import { createPostgresAdapter } from "@nextlyhq/adapter-postgres";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMysqlUser } from "../../../../__tests__/helpers/mysql-user";
import { installRegistryResolver } from "../../../../cli/utils/registry-resolver";
import { getMigrationLockDdl } from "../../../field-groups/migration/session";
import { withSchemaLock } from "../schema-lock";

import {
  LOCK_DIALECTS,
  lockWorld,
  sleep,
  startScript,
  tablesWithPrefix,
  type Holder,
  type LockWorld,
} from "./helpers/schema-lock-world";
import {
  HOLDER_LITERAL,
  HOLDER_UNIT,
} from "./helpers/schema-lock-statement-holder-names";

const PREFIX = `slt_${randomBytes(4).toString("hex")}`;
/** A user that may see every session's statement but stop none of the suite's own. */
const WATCHER = `${PREFIX}_watcher`;
const BUSY = `${PREFIX}_busy`;
const TAKER = `${PREFIX}_taker`;
const TABLES = [BUSY, TAKER];

const STATEMENT_HOLDER = join(
  __dirname,
  "helpers",
  "schema-lock-statement-holder.ts"
);

const quiet = { warn: () => {}, info: () => {} };

/**
 * Short, so a stopped holder's lock lapses soon, and long enough that a whole second lost to a
 * clock that counts seconds leaves the lease above what a holder needs in hand.
 */
const LEASE_SECONDS = 5;
/** Long enough past the lease for the holder's row to have lapsed. */
const PAST_THE_LEASE_MS = LEASE_SECONDS * 1_000 + 500;

const SERVERS = LOCK_DIALECTS.filter(
  (dialect): dialect is Exclude<SupportedDialect, "sqlite"> =>
    dialect !== "sqlite"
);

/** How many statements marked with a schema lock claim are running on this database. */
async function markedRunning(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect
): Promise<number> {
  const rows = await adapter.executeQuery<{ n: unknown }>(
    dialect === "postgresql"
      ? `SELECT count(*) AS n FROM pg_stat_activity
          WHERE state = 'active' AND datname = current_database()
            AND query LIKE '/* nextly-lock:%'`
      : `SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST
          WHERE DB = DATABASE() AND COMMAND = 'Query' AND INFO LIKE '/* nextly-lock:%'`
  );
  return Number(rows[0]?.n ?? 0);
}

async function columnsOf(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  table: string
): Promise<string[]> {
  const rows = await adapter.executeQuery<{ name: string }>(
    dialect === "postgresql"
      ? `SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = '${table}'`
      : `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`
  );
  return rows.map(row => row.name).sort();
}

async function until(
  check: () => Promise<boolean>,
  what: string,
  ms = 15_000
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

describe.each(SERVERS)(
  "a takeover of the schema lock on %s",
  dialect => {
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    let holder: Holder | undefined;
    let freeTheTable: () => void = () => {};
    let busy: Promise<unknown> = Promise.resolve();

    beforeEach(async () => {
      world = await lockWorld(dialect);
      // One connection keeps the table busy, the rest are the taking run's.
      adapter = await world.connect({ poolMax: 6 });
      await world.reset(adapter, TABLES);
      await adapter.executeQuery(`CREATE TABLE ${BUSY} (id integer)`);
      // An open transaction that has read the table: the holder's ALTER waits for it to end.
      let read: () => void = () => {};
      const hasRead = new Promise<void>(resolve => {
        read = resolve;
      });
      const freed = new Promise<void>(resolve => {
        freeTheTable = resolve;
      });
      busy = adapter.transaction(async ctx => {
        await ctx.queryStatement(sql.raw(`SELECT id FROM ${BUSY}`));
        read();
        await freed;
      });
      await hasRead;
    });

    afterEach(async () => {
      freeTheTable();
      await busy.catch(() => {});
      if (holder !== undefined) {
        holder.kill("SIGCONT");
        holder.kill("SIGKILL");
        await holder.exited;
        holder = undefined;
      }
      await world.reset(adapter, TABLES);
      await adapter.disconnect();
      await world.dispose();
    });

    /** A second process holding the lock, its marked ALTER waiting on the busy table. */
    async function holderWaitingOnTheTable(): Promise<Holder> {
      const started = startScript(STATEMENT_HOLDER, [
        dialect,
        world.url,
        String(LEASE_SECONDS),
        PREFIX,
      ]);
      holder = started;
      await started.printed("sent");
      await until(
        async () => (await markedRunning(adapter, dialect)) === 1,
        "the holder's statement to wait on the table"
      );
      return started;
    }

    /** A second run: takes the lock, makes its first change, then lets the table go. */
    const takeOver = () =>
      withSchemaLock(
        {
          adapter,
          command: "nextly migrate",
          whenHeld: "wait",
          waitMs: 8_000,
          leaseSeconds: LEASE_SECONDS,
          logger: quiet,
        },
        async () => {
          await adapter.executeQuery(`CREATE TABLE ${TAKER} (id integer)`);
          freeTheTable();
          await busy;
          // Time for a statement still waiting on the table to land, were one left.
          await sleep(1_000);
          return columnsOf(adapter, dialect, BUSY);
        }
      );

    it("stops a statement of a holder killed while it waits, before the first change", async () => {
      const killed = await holderWaitingOnTheTable();
      killed.kill("SIGKILL");
      await killed.exited;
      holder = undefined;
      await sleep(PAST_THE_LEASE_MS);

      const outcome = await takeOver();

      expect(outcome).toEqual({ ran: true, value: ["id"] });
      expect(await tablesWithPrefix(adapter, PREFIX)).toEqual([BUSY, TAKER]);
      expect(await columnsOf(adapter, dialect, BUSY)).toEqual(["id"]);
      expect(await markedRunning(adapter, dialect)).toBe(0);
    });

    it("leaves the lock naming the earlier holder when it stops before outlasting its statements", async () => {
      const killed = await holderWaitingOnTheTable();
      killed.kill("SIGKILL");
      await killed.exited;
      holder = undefined;
      await sleep(PAST_THE_LEASE_MS);
      // A field-group lock held by an earlier version: the taking run claims the lapsed row, then
      // finds this held and stops before it has waited out the killed holder's statement.
      for (const statement of getMigrationLockDdl(dialect)) {
        await adapter.executeQuery(statement);
      }
      const live =
        dialect === "mysql"
          ? sql`DATE_ADD(UTC_TIMESTAMP(), INTERVAL 600 SECOND)`
          : sql`clock_timestamp() + make_interval(secs => 600)`;
      // The killed holder's run left its own row there; this one replaces it.
      await adapter.transaction(async ctx => {
        await ctx.runStatement(
          sql`DELETE FROM ${sql.identifier("nextly_field_group_lock")} WHERE id = 1`
        );
        await ctx.runStatement(
          sql`INSERT INTO ${sql.identifier("nextly_field_group_lock")} (id, owner, expires_at)
            VALUES (1, ${"db:sync#earlier-version"}, ${live})`
        );
      });

      const refused = await withSchemaLock(
        {
          adapter,
          command: "nextly migrate",
          whenHeld: "refuse",
          leaseSeconds: LEASE_SECONDS,
          logger: quiet,
        },
        async () => {
          await adapter.executeQuery(`CREATE TABLE ${TAKER} (id integer)`);
        }
      ).catch((error: unknown) => error);

      expect(refused).toMatchObject({
        code: "NEXTLY_MIGRATE_LOCK_BUSY",
        logContext: { holder: { kind: "earlier-field-group-lock" } },
      });
      expect(await tablesWithPrefix(adapter, PREFIX)).toEqual([BUSY]);
      // Given back to the killed holder's claim, not freed: the next run finds that claim and waits
      // for its statement, still running, where a freed row would let it start beside it.
      const rows = await adapter.executeQuery<{ owner: string | null }>(
        "SELECT owner FROM nextly_schema_lock"
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].owner).toMatch(/^.+:\d+#[0-9a-f-]{36}$/);
      expect(rows[0].owner).not.toContain(`:${process.pid}#`);
    });

    it("lands no statement of a holder paused past its lease after the first change", async () => {
      const paused = await holderWaitingOnTheTable();
      paused.kill("SIGSTOP");
      await sleep(PAST_THE_LEASE_MS);

      if (dialect === "mysql") {
        // The paused holder's connection still holds the named lock taken beside the row, which
        // the database ties to that connection: the second run waits and changes nothing.
        await expect(takeOver()).rejects.toMatchObject({
          code: "NEXTLY_MIGRATE_LOCK_BUSY",
        });
        expect(await tablesWithPrefix(adapter, PREFIX)).toEqual([BUSY]);
        return;
      }

      const outcome = await takeOver();
      expect(outcome).toEqual({ ran: true, value: ["id"] });

      // Resumed, the earlier holder finds its statement stopped and sends nothing further.
      paused.kill("SIGCONT");
      await paused.exited;
      holder = undefined;
      expect(paused.lines()).not.toContain("done");
      expect(await tablesWithPrefix(adapter, PREFIX)).toEqual([BUSY, TAKER]);
      expect(await columnsOf(adapter, dialect, BUSY)).toEqual(["id"]);
    });

    /**
     * A user that may see every session's statement but stop none of the suite's own: on
     * PostgreSQL a role with `pg_read_all_stats`, on MySQL a user with `PROCESS` and no
     * `CONNECTION_ADMIN`. Returns its adapter and what removes it again.
     */
    async function watcherUser(): Promise<{
      watcher: DrizzleAdapter;
      remove: () => Promise<void>;
    }> {
      if (dialect === "mysql") {
        const database = new URL(world.url).pathname.replace(/^\//, "");
        // The helper removes a user it made only in part, so a failed setup leaves none behind.
        const url = await createMysqlUser(
          statement => adapter.executeQuery(statement),
          world.url,
          {
            name: WATCHER,
            password: "watcher",
            grants: ["PROCESS ON *.*", `ALL ON \`${database}\`.*`],
          }
        );
        return {
          watcher: createMySqlAdapter({ url }) as unknown as DrizzleAdapter,
          remove: async () => {
            await adapter.executeQuery(`DROP USER '${WATCHER}'@'%'`);
          },
        };
      }
      const url = new URL(world.url);
      const remove = async () => {
        await adapter.executeQuery(`DROP OWNED BY ${WATCHER}`);
        await adapter.executeQuery(`DROP ROLE ${WATCHER}`);
      };
      try {
        await adapter.executeQuery(
          `CREATE ROLE ${WATCHER} LOGIN PASSWORD 'watcher'`
        );
        await adapter.executeQuery(`GRANT pg_read_all_stats TO ${WATCHER}`);
        await adapter.executeQuery(`GRANT ALL ON SCHEMA public TO ${WATCHER}`);
        await adapter.executeQuery(
          `GRANT ALL ON ALL TABLES IN SCHEMA public TO ${WATCHER}`
        );
      } catch (error) {
        // A role made only in part is still removed, so a failed setup leaves none behind.
        await remove().catch(() => {});
        throw error;
      }
      url.username = WATCHER;
      url.password = "watcher";
      const watcher = createPostgresAdapter({
        url: url.toString(),
      }) as unknown as DrizzleAdapter;
      return { watcher, remove };
    }

    it("refuses, changing nothing, when an earlier statement outlives the wait", async () => {
      const killed = await holderWaitingOnTheTable();
      killed.kill("SIGKILL");
      await killed.exited;
      holder = undefined;
      const { watcher, remove } = await watcherUser();
      // The user is removed however the case ends, so none is left on the shared server.
      try {
        await watcher.connect();
        installRegistryResolver(watcher);
        await sleep(PAST_THE_LEASE_MS);

        const refused = await withSchemaLock(
          {
            adapter: watcher,
            command: "nextly migrate",
            whenHeld: "wait",
            waitMs: 1_000,
            leaseSeconds: LEASE_SECONDS,
            logger: quiet,
          },
          async () => {
            await watcher.executeQuery(`CREATE TABLE ${TAKER} (id integer)`);
          }
        ).catch((error: unknown) => error);

        expect(refused).toMatchObject({
          code: "NEXTLY_MIGRATE_LOCK_BUSY",
          logContext: {
            holder: { kind: "earlier-statement", unit: HOLDER_UNIT },
          },
        });
        // The file and the session are named; the statement, which holds a literal value, is
        // in neither the message nor the log context.
        const message = String((refused as Error).message);
        expect(message).toContain(`A statement for \`${HOLDER_UNIT}\``);
        expect(message).toMatch(/running in database session \d+ /);
        const logged = JSON.stringify(
          (refused as { logContext?: unknown }).logContext
        );
        for (const text of [message, logged]) {
          expect(text).not.toContain(HOLDER_LITERAL);
          expect(text).not.toContain("ALTER TABLE");
        }
        expect(await tablesWithPrefix(adapter, PREFIX)).toEqual([BUSY]);
        // Refused with the lock handed back to the earlier holder's claim, not freed and not kept:
        // the next run finds that claim and waits for its statement in turn, where a freed row
        // would let it start beside the statement still running.
        const rows = await adapter.executeQuery<{ owner: string | null }>(
          "SELECT owner FROM nextly_schema_lock"
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].owner).toMatch(/^.+:\d+#[0-9a-f-]{36}$/);
        expect(rows[0].owner).not.toContain(`:${process.pid}#`);
      } finally {
        try {
          await watcher.disconnect().catch(() => {});
          freeTheTable();
          await busy.catch(() => {});
          // The killed holder's statement still runs in its session and lands once the table is
          // free; revoking the watcher's grants on that table while it does fails as a
          // concurrent update of the table's catalog row, so it is waited out first.
          await until(
            async () => (await markedRunning(adapter, dialect)) === 0,
            "the killed holder's statement to end"
          );
        } finally {
          await remove();
        }
      }
    });
  },
  60_000
);

const TWO_STATEMENT_HOLDER = join(
  __dirname,
  "helpers",
  "schema-lock-two-statement-holder.ts"
);

/**
 * A holder stopped between two statements of a file that runs outside a transaction, on every
 * dialect: SQLite's one writer lets a second run take the lock only between statements, so this
 * is where a takeover meets a holder there.
 */
describe.each(LOCK_DIALECTS)(
  "a takeover between two statements of a file run outside a transaction on %s",
  dialect => {
    const PAIR = `${PREFIX}_pair`;
    const PAIR_TABLES = [`${PAIR}_one`, `${PAIR}_two`, `${PAIR}_taker`];
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    let holder: Holder | undefined;

    beforeEach(async () => {
      world = await lockWorld(dialect);
      adapter = await world.connect();
      await world.reset(adapter, PAIR_TABLES);
    });

    afterEach(async () => {
      if (holder !== undefined) {
        holder.kill("SIGCONT");
        holder.kill("SIGKILL");
        await holder.exited;
        holder = undefined;
      }
      await world.reset(adapter, PAIR_TABLES);
      await adapter.disconnect();
      await world.dispose();
    });

    async function holderAfterItsFirstStatement(): Promise<Holder> {
      const started = startScript(TWO_STATEMENT_HOLDER, [
        dialect,
        world.url,
        String(LEASE_SECONDS),
        PAIR,
      ]);
      holder = started;
      await started.printed("first");
      return started;
    }

    /** A second run: takes the lock once the holder's lapsed, and makes its change. */
    const takeOver = () =>
      withSchemaLock(
        {
          adapter,
          command: "nextly migrate",
          whenHeld: "wait",
          waitMs: 8_000,
          leaseSeconds: LEASE_SECONDS,
          logger: quiet,
        },
        () => adapter.executeQuery(`CREATE TABLE ${PAIR}_taker (id integer)`)
      );

    it("sends no further statement of a holder paused past its lease once another run took it", async () => {
      const paused = await holderAfterItsFirstStatement();
      paused.kill("SIGSTOP");
      await sleep(PAST_THE_LEASE_MS);

      if (dialect === "mysql") {
        // The paused holder's connection still holds the named lock taken beside the row, which
        // MySQL ties to that connection: the second run waits and changes nothing.
        await expect(takeOver()).rejects.toMatchObject({
          code: "NEXTLY_MIGRATE_LOCK_BUSY",
        });
      } else {
        expect((await takeOver()).ran).toBe(true);
      }

      paused.kill("SIGCONT");
      paused.send("second");
      await paused.exited;
      holder = undefined;
      if (dialect === "mysql") {
        // No other run could take the lock, so nothing changed beside it: resumed, the holder
        // confirms its lease again and finishes its file.
        expect(paused.lines()).toContain("second");
        expect(await tablesWithPrefix(adapter, PAIR)).toEqual([
          `${PAIR}_one`,
          `${PAIR}_two`,
        ]);
        return;
      }
      // Resumed and asked for its next statement, it finds the lock taken and sends nothing.
      expect(paused.lines()).not.toContain("second");
      expect(await tablesWithPrefix(adapter, PAIR)).toEqual([
        `${PAIR}_one`,
        `${PAIR}_taker`,
      ]);
    });

    it("lets the lock of a holder killed between its statements lapse within one lease", async () => {
      const killed = await holderAfterItsFirstStatement();
      killed.kill("SIGKILL");
      await killed.exited;
      holder = undefined;
      await sleep(PAST_THE_LEASE_MS);

      // Nobody unlocks it by hand: the next run proceeds.
      expect((await takeOver()).ran).toBe(true);
      expect(await tablesWithPrefix(adapter, PAIR)).toEqual([
        `${PAIR}_one`,
        `${PAIR}_taker`,
      ]);
    });
  },
  60_000
);
