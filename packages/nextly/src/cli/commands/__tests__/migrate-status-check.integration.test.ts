/**
 * `nextly migrate:status --check` as the gate a deploy reads by its exit code alone: 0 when every
 * migration in the folder is applied to this database and none changed since, 2 when the database
 * and the folder are out of step, 1 when it could not tell. It only reads, on every dialect.
 *
 * Out of step is each of: a migration in the folder that is not applied here; an applied one whose
 * run failed; one applied here whose file is gone from the folder; one whose file was edited since
 * it ran; one whose rollback failed part-way, so the schema may no longer be what it applied (a
 * rollback undone whole, on PostgreSQL and SQLite in a transaction, is listed and leaves it in
 * step). A run that is still going (the schema lock held while the check reads the ledger) is
 * "could not tell": the check names the holder and exits 1, never waiting for the lock and never
 * taking it, so a deploy that meets a running migration is not told the database is behind.
 *
 * What would separate a correct gate from a broken one: an out-of-step database exiting 0, so a
 * deploy goes out against a schema its code does not match; a running migration read as out of
 * step (2) from its half-written ledger; a check that waits on the lock, which stalls a deploy
 * behind a long migration, or takes it, which stalls the migration behind the check; and any write
 * at all, which a gate run on every deploy would repeat.
 *
 * Every case compares each table, its row count, and the ledger before and after the check; the
 * no-write case also records every statement the driver is handed, below the adapter, so a write
 * the comparison would not see (a row written and removed again, a lock row taken and released)
 * is caught. The paused run is a real second process (`helpers/migration-run-child.ts`), because a
 * lock held by this process would not be a lock another run holds. Each test runs on a database of
 * its own, because each runs whole commands.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lockTakingAmong,
  recordStatements,
  writesAmong,
} from "../../../__tests__/helpers/record-statements";
import { defineConfig } from "../../../config";
import {
  SchemaEventsRepository,
  type SchemaEventRow,
} from "../../../domains/schema/events/schema-events-repository";
import { ensureSchemaEventsTable } from "../../../domains/schema/events/schema-events-ddl";
import {
  LOCK_DIALECTS,
  lockWorld,
  startScript,
  type Holder,
  type LockWorld,
} from "../../../domains/schema/pipeline/__tests__/helpers/schema-lock-world";
import { readSchemaLockState } from "../../../domains/schema/pipeline/schema-lock";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { migrateCore } from "../migrate";
import { migrateStatusAction, runMigrateStatus } from "../migrate-status";
import { recordRollbackFailed } from "../plugin-module-rollback";

/** The configuration the loader hands the command: the migrations folder alone. */
const loaded = vi.hoisted(() => ({ migrationsDir: "" }));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: defineConfig({ db: { migrationsDir: loaded.migrationsDir } }),
    dependencies: [],
  }),
}));

const CHILD = join(__dirname, "helpers", "migration-run-child.ts");
/**
 * The paused run's lease: long enough that it does not lapse while the check reads, so the lock is
 * held, not merely left behind, for as long as the test looks.
 */
const LEASE_SECONDS = 30;
/** How long a check that does not wait for the lock may take: well under the lease. */
const NO_WAIT_MS = 10_000;
const logger = createLogger({ quiet: true });

/** How each dialect's read-only snapshot begins, as the driver is handed it. */
const SNAPSHOT_BEGINS: Record<(typeof LOCK_DIALECTS)[number], RegExp> = {
  postgresql: /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY$/i,
  mysql: /^START TRANSACTION$/i,
  // Deferred: neither IMMEDIATE nor EXCLUSIVE, which take the write lock.
  sqlite: /^BEGIN$/i,
};

/** The positions in `texts` of each one `matches`. */
function indexesOf(
  texts: readonly string[],
  matches: (text: string) => boolean
): number[] {
  return texts.flatMap((text, index) => (matches(text) ? [index] : []));
}

/**
 * What a check is compared on: every table with its row count, the lock tables among them, and the
 * ledger. A held lock's row renews its lease while the check reads, so who holds it is compared on
 * its own (`holderOf`).
 */
interface DatabaseState {
  tables: Record<string, number>;
  ledger: Array<
    Pick<SchemaEventRow, "eventType" | "status" | "filename" | "sha256">
  >;
}

/** What one check ended with: its exit code (0 where it ended without one) and what it said. */
interface Checked {
  code: number;
  said: string;
  ms: number;
}

describe.each(LOCK_DIALECTS)("migrate:status --check on %s", dialect => {
  const P = `msc_${randomBytes(3).toString("hex")}`;
  let world: LockWorld;
  let adapter: DrizzleAdapter;
  let migrationsDir: string;
  let child: Holder | undefined;

  beforeEach(async () => {
    world = await lockWorld(dialect, { fresh: true });
    adapter = await world.connect();
    migrationsDir = mkdtempSync(join(tmpdir(), "nextly-status-check-"));
    loaded.migrationsDir = migrationsDir;
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv(
      "DATABASE_URL",
      dialect === "sqlite" ? `file:${world.url}` : world.url
    );
    _resetEnvCache();
    // Nextly's own tables first, so every case starts from an install a migrate has run on.
    await migrate();
  }, 120_000);

  afterEach(async () => {
    if (child !== undefined) {
      child.kill("SIGKILL");
      await child.exited;
      child = undefined;
    }
    vi.unstubAllEnvs();
    _resetEnvCache();
    await adapter.disconnect();
    rmSync(migrationsDir, { recursive: true, force: true });
    await world.dispose();
  }, 60_000);

  /** `nextly migrate`'s core in this process. */
  function migrate() {
    return migrateCore({
      extensionSchema: undefined,
      dialect,
      db: adapter.getDrizzle(),
      adapter: adapter as never,
      migrationsDir,
      logger,
      lockMode: "wait",
      lockWaitMs: 30_000,
      ensureLedger: () => ensureSchemaEventsTable(adapter),
    });
  }

  /**
   * `nextly migrate:status --check` against this database: its core, or, with `"command"`, the
   * whole command, whose action ends an error the core throws as the CLI does, or, with
   * `"listing"`, the core without `--check`.
   */
  async function check(
    how: "core" | "command" | "listing" = "core"
  ): Promise<Checked> {
    const said: string[] = [];
    const capture = (message: unknown) => {
      said.push(String(message));
    };
    const context = {
      logger: {
        ...createLogger({ quiet: true }),
        error: capture,
        info: capture,
        success: capture,
        warn: capture,
        item: capture,
        keyValue: (key: string, value: unknown) => {
          said.push(`${key}: ${String(value)}`);
        },
      },
      options: {},
      cwd: migrationsDir,
    } as CommandContext;
    const printed = vi.spyOn(console, "error").mockImplementation(capture);
    const logged = vi.spyOn(console, "log").mockImplementation(capture);
    const exit = vi.spyOn(process, "exit").mockImplementation(code => {
      throw new Error(`exit ${String(code)}`);
    });
    const started = Date.now();
    try {
      if (how === "command") {
        // The command reads its global options (here, only the folder it runs in) from Commander.
        const command = {
          optsWithGlobals: () => ({ cwd: migrationsDir }),
        } as unknown as Parameters<typeof migrateStatusAction>[1];
        await migrateStatusAction({ check: true }, command);
      } else {
        await runMigrateStatus(
          { check: how !== "listing", cwd: migrationsDir },
          context
        );
      }
      return {
        code: Number(process.exitCode ?? 0),
        said: said.join("\n"),
        ms: Date.now() - started,
      };
    } catch (error) {
      const match = /^exit (\d+)$/.exec((error as Error).message);
      if (match) {
        return {
          code: Number(match[1]),
          said: said.join("\n"),
          ms: Date.now() - started,
        };
      }
      throw error;
    } finally {
      process.exitCode = undefined;
      exit.mockRestore();
      logged.mockRestore();
      printed.mockRestore();
    }
  }

  /** A migration file in the shape `migrate:create` writes, creating the table `name`. */
  function writeMigration(file: string, name: string, extra = ""): void {
    writeFileSync(
      join(migrationsDir, file),
      `-- Migration: ${file.replace(/\.sql$/, "")}\n\n-- UP\nCREATE TABLE ${name} (id INTEGER PRIMARY KEY${extra});\n\n-- DOWN\nDROP TABLE ${name};\n`,
      "utf8"
    );
  }

  async function databaseState(): Promise<DatabaseState> {
    const tables: Record<string, number> = {};
    for (const name of (await adapter.listTables()).sort()) {
      const rows = await adapter.executeQuery<{ n: unknown }>(
        `SELECT COUNT(*) AS n FROM ${name}`
      );
      tables[name] = Number(rows[0]?.n ?? 0);
    }
    const repo = new SchemaEventsRepository(adapter.getDrizzle(), dialect);
    const ledger = [
      ...(await repo.listFileApplies()),
      ...(await repo.listFailedRollbacks()),
    ]
      .sort((a, b) => +new Date(a.startedAt) - +new Date(b.startedAt))
      .map(({ eventType, status, filename, sha256 }) => ({
        eventType,
        status,
        filename,
        sha256,
      }));
    return { tables, ledger };
  }

  /** Who holds the schema lock, without the times that move while it is held. */
  async function holderOf(): Promise<unknown> {
    const reading = await readSchemaLockState(adapter);
    if (reading.state !== "held") return reading;
    const { holder } = reading;
    return holder.kind === "schema"
      ? { kind: holder.kind, owner: holder.owner, command: holder.command }
      : holder;
  }

  /** The check over the database as it stands, which must leave it as it found it. */
  async function checkChangingNothing(): Promise<Checked> {
    const before = await databaseState();
    const checked = await check();
    expect(await databaseState()).toEqual(before);
    return checked;
  }

  it("in step: every migration applied, none changed since: exit 0", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();

    const checked = await checkChangingNothing();

    expect(checked.code).toBe(0);
  });

  it("a migration in the folder not applied here: exit 2, naming it", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    writeMigration("20261127_000002_second.sql", `${P}_second`);

    const checked = await checkChangingNothing();

    expect(checked.code).toBe(2);
    expect(checked.said).toContain("20261127_000002_second");
    expect(checked.said).toContain("not applied here");
  });

  it("a database with none of Nextly's tables, as before a first deploy: exit 2, naming the migration, and no table made", async () => {
    const empty = await lockWorld(dialect, { fresh: true });
    const emptyAdapter = await empty.connect();
    try {
      // A SQLite file holds nothing until something is written to it; this makes the file.
      await emptyAdapter.executeQuery(`CREATE TABLE ${P}_app (id INTEGER)`);
      vi.stubEnv(
        "DATABASE_URL",
        dialect === "sqlite" ? `file:${empty.url}` : empty.url
      );
      _resetEnvCache();
      writeMigration("20261127_000001_first.sql", `${P}_first`);

      const checked = await check();
      const listed = await check("listing");

      expect(checked.code, checked.said).toBe(2);
      expect(checked.said).toContain("20261127_000001_first");
      expect(checked.said).toContain("not applied here");
      expect(listed.code, listed.said).toBe(0);
      expect(await emptyAdapter.listTables()).toEqual([`${P}_app`]);
    } finally {
      await emptyAdapter.disconnect();
      await empty.dispose();
    }
  });

  // A lock table is made by the first run that takes its lock, so one may not exist yet. Its failed
  // read must leave the ledger readable: PostgreSQL refuses every statement after a failed one in
  // the same transaction (25P02), unless the failed one is undone on its own.
  it("no lock table made yet: the ledger is judged all the same, and listed without --check", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    await world.reset(adapter);

    const inStep = await checkChangingNothing();
    const listed = await check("listing");
    writeMigration("20261127_000002_second.sql", `${P}_second`);
    const behind = await checkChangingNothing();

    expect(inStep.code, inStep.said).toBe(0);
    expect(listed.code, listed.said).toBe(0);
    expect(behind.code, behind.said).toBe(2);
    expect(behind.said).toContain("20261127_000002_second");
  });

  it("a lock table that cannot be read: exit 1 with --check; without it, a warning and the listing", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    // A read that fails for another reason than a missing table, as one with no right to it does.
    await adapter.executeQuery(
      "ALTER TABLE nextly_schema_lock RENAME COLUMN owner TO owner_was"
    );

    const checked = await check();
    const listed = await check("listing");

    expect(checked.code, checked.said).toBe(1);
    expect(checked.said).toContain("the schema lock could not be read");
    expect(listed.code, listed.said).toBe(0);
    expect(listed.said).toContain("the schema lock could not be read");
  });

  it("an applied migration that failed: exit 2, naming it", async () => {
    // A statement every dialect refuses, in a file run outside a transaction, so the run records
    // its attempt before the first statement and the failure after it on every dialect. In a
    // transaction on PostgreSQL and SQLite, a failure takes its ledger row with it, and the file
    // reads as not applied, which the case above covers.
    writeFileSync(
      join(migrationsDir, "20261127_000001_broken.sql"),
      `-- nextly:no-transaction\n-- Migration: 20261127_000001_broken\n\n-- UP\nCREATE TABLE ${P}_missing_parent_child (id INTEGER PRIMARY KEY REFERENCES ${P}_missing_parent(id) ON DELETE CASCADE ON BOGUS);\n\n-- DOWN\nSELECT 1;\n`,
      "utf8"
    );
    await expect(migrate()).rejects.toThrow();

    const checked = await checkChangingNothing();

    expect(checked.code).toBe(2);
    expect(checked.said).toContain("20261127_000001_broken");
    expect(checked.said).toContain("failed");
  });

  it("a migration applied here but missing from the folder: exit 2, naming it", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    rmSync(join(migrationsDir, "20261127_000001_first.sql"));

    const checked = await checkChangingNothing();

    expect(checked.code).toBe(2);
    expect(checked.said).toContain("20261127_000001_first");
    expect(checked.said).toContain("missing from the folder");
  });

  it("an applied file edited since it ran: exit 2, naming it", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    writeMigration(
      "20261127_000001_first.sql",
      `${P}_first`,
      ", title VARCHAR(40)"
    );

    const checked = await checkChangingNothing();

    expect(checked.code).toBe(2);
    expect(checked.said).toContain("20261127_000001_first");
    expect(checked.said).toContain("edited since it was applied");
  });

  /** A failed rollback of `file`, recorded as `nextly migrate:down` records one. */
  function rollbackFailed(file: string, transaction?: false): Promise<void> {
    return recordRollbackFailed({
      repo: new SchemaEventsRepository(adapter.getDrizzle(), dialect),
      filename: file,
      dialect,
      ...(transaction === false ? { transaction } : {}),
      note: "migrate:down failed: the DOWN stopped on a statement",
    });
  }

  it("an applied migration whose rollback failed part-way: exit 2, naming it", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    // Outside a transaction the statements before the failing one stayed applied, on any dialect.
    await rollbackFailed("20261127_000001_first.sql", false);

    const checked = await checkChangingNothing();

    expect(checked.code).toBe(2);
    expect(checked.said).toContain(
      "20261127_000001_first.sql: a rollback of it failed or stopped part-way, so the schema may not match it"
    );
  });

  it("a rollback that failed in a transaction: listed, and out of step only on MySQL", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    await rollbackFailed("20261127_000001_first.sql");

    const checked = await checkChangingNothing();

    // PostgreSQL and SQLite rolled the DOWN back whole, so the migration is applied as it was; MySQL
    // commits each DDL statement as it runs, so part of it may have stayed.
    expect(checked.code).toBe(dialect === "mysql" ? 2 : 0);
    expect(checked.said).toContain("a rollback failed at");
    expect(checked.said.includes("may not match it")).toBe(dialect === "mysql");
  });

  it("records every statement and finds no write", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();
    writeMigration("20261127_000002_second.sql", `${P}_second`);

    // Recorded around the check alone: the test's own reads of the state before and after it
    // would otherwise fill the record, and a recorder that saw none of the check's statements
    // would still hold some.
    const before = await databaseState();
    const recorder = await recordStatements(adapter, dialect);
    let checked: Checked;
    try {
      checked = await check();
    } finally {
      recorder.uninstall();
    }
    expect(await databaseState()).toEqual(before);

    // The control: the record holds the check's own read of the schema lock, so an empty list of
    // writes is not a recorder that missed the check's connection.
    expect(
      recorder.calls.some(call => call.text.includes("nextly_schema_lock"))
    ).toBe(true);
    expect(writesAmong(recorder.calls)).toEqual([]);
    // The lock is free here, so a check that took it would not have to wait to: only the
    // statements show it.
    expect(lockTakingAmong(recorder.calls)).toEqual([]);
    expect(checked.code).toBe(2);
  });

  it("reads the lock and the ledger inside one read-only snapshot, and the lock again once it ends", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    await migrate();

    const recorder = await recordStatements(adapter, dialect, {
      connections: true,
    });
    let checked: Checked;
    try {
      checked = await check();
    } finally {
      recorder.uninstall();
    }
    const said = recorder.calls.map(call =>
      call.text.replace(/\s+/g, " ").trim()
    );
    const begin = said.findIndex(text => SNAPSHOT_BEGINS[dialect].test(text));
    const end = said.findIndex(
      (text, index) => index > begin && /^commit\b/i.test(text)
    );
    const lockReads = indexesOf(said, text =>
      text.includes("nextly_schema_lock")
    );
    const ledgerReads = indexesOf(
      said,
      text => /^select\b/i.test(text) && text.includes("nextly_schema_events")
    );

    // The snapshot is begun read-only, before the first lock read, and ended after the last
    // ledger read: all are of the moment it began.
    expect(begin, said.join("\n")).toBeGreaterThanOrEqual(0);
    if (dialect === "mysql") {
      // MySQL sets the next transaction's isolation and access mode before it starts it.
      expect(said.slice(begin - 2, begin)).toEqual([
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
        "SET TRANSACTION READ ONLY",
      ]);
    }
    expect(end).toBeGreaterThan(begin);
    expect(lockReads[0]).toBeGreaterThan(begin);
    expect(lockReads[0]).toBeLessThan(end);
    // The rows the verdict is reached from, each by its own read: the files applied, the rollbacks
    // and the files removed on purpose. The old Builder marks are read from the same table, so a
    // read of the table alone would not show that these are in the snapshot.
    for (const type of ["file_apply", "file_rollback", "file_removed"]) {
      expect(
        ledgerReads.filter(index => said[index].includes(`'${type}'`)),
        type
      ).toHaveLength(1);
    }
    expect(
      ledgerReads.filter(index => index < begin || index > end),
      said.join("\n")
    ).toEqual([]);
    // On the snapshot's own connection: a read sent to another one meanwhile sees the database live.
    const snapshot = recorder.calls[begin].connection;
    expect(snapshot).toBeDefined();
    for (const index of [lockReads[0], ...ledgerReads]) {
      expect(recorder.calls[index].connection === snapshot, said[index]).toBe(
        true
      );
    }
    // And read again, live, once the snapshot has ended.
    expect(lockReads.some(index => index > end)).toBe(true);
    expect(checked.code).toBe(0);
  });

  it.skipIf(dialect !== "sqlite")(
    "on a SQLite file this process may not write: read all the same",
    async () => {
      writeMigration("20261127_000001_first.sql", `${P}_first`);
      await migrate();

      // A deploy's database file can be one the checking user may only read, and the check still
      // gives its verdict. This does not tell a deferred snapshot from a writing one: measured, a
      // `BEGIN IMMEDIATE` on the check's read-only connection starts here too. The statements
      // recorded above are what show the snapshot takes no write lock.
      chmodSync(world.url, 0o444);
      let checked: Checked;
      try {
        checked = await check();
      } finally {
        chmodSync(world.url, 0o644);
      }

      expect(checked.said).not.toMatch(/readonly|read-only database/i);
      expect(checked.code).toBe(0);
    }
  );

  it.runIf(dialect === "mysql")(
    "the ledger rebuilt after the snapshot began (MySQL error 1412): exit 1, never a verdict read from it",
    async () => {
      writeMigration("20261127_000001_first.sql", `${P}_first`);
      await migrate();

      // The snapshot has begun (the lock is read) and the ledger is about to be read for the first
      // time: rebuilt now, the table no longer matches the snapshot, and MySQL refuses to read it
      // there. Rebuilt with nothing changed, so a verdict read from it would still be 0.
      const marks = SchemaEventsRepository.prototype.currentOldBuilderMarks;
      let rebuilt = false;
      const firstLedgerRead = vi
        .spyOn(SchemaEventsRepository.prototype, "currentOldBuilderMarks")
        .mockImplementation(async function (this: SchemaEventsRepository) {
          if (!rebuilt) {
            rebuilt = true;
            await adapter.executeQuery(
              "ALTER TABLE nextly_schema_events ENGINE=InnoDB"
            );
          }
          return marks.call(this);
        });
      // As the CLI runs it: the read's failure ends the command, which is the action's to end.
      let checked: Checked;
      try {
        checked = await check("command");
      } finally {
        firstLedgerRead.mockRestore();
      }

      expect(rebuilt).toBe(true);
      expect(checked.code).toBe(1);
      expect(checked.said).toContain("Table definition has changed");
      expect(checked.said).not.toContain(
        "Every migration in the folder is applied here"
      );
    }
  );

  it("a nextly migrate run paused after a file's schema statements and before its ledger record: exit 1 naming the holder; once it ends, exit 0", async () => {
    writeMigration("20261127_000001_first.sql", `${P}_first`);
    child = startScript(CHILD, [
      dialect,
      world.url,
      migrationsDir,
      "up",
      "after",
      `CREATE TABLE ${P}_first`,
      String(LEASE_SECONDS),
    ]);
    await child.printed("paused");
    const lockBefore = await holderOf();
    expect(lockBefore).toMatchObject({ kind: "schema" });

    const during = await checkChangingNothing();

    // Could not tell, never "out of step" from the half-written ledger, and said why.
    expect(during.code).toBe(1);
    expect(during.said).toMatch(/migration is in progress/i);
    expect(during.said).toContain("nextly migrate");
    // Never waited for the lock, and never took it: the run still holds it, as before.
    expect(during.ms).toBeLessThan(NO_WAIT_MS);
    expect(await holderOf()).toEqual(lockBefore);

    child.send("continue");
    await child.printed("ended ok");
    await child.exited;
    child = undefined;

    const after = await checkChangingNothing();
    expect(after.code).toBe(0);
  }, 120_000);
});
