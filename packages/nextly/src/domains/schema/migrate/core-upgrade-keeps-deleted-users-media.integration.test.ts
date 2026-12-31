/**
 * An existing site's upgrade stops a user's deletion from deleting their
 * media and media folders, keeping every row and value, on every dialect.
 *
 * The database is one an earlier release made: the 0.45 fixture's exact
 * statements, replayed, so `media.uploaded_by` and `media_folders.created_by`
 * both cascade and the creator refuses an empty value. It holds two users'
 * media and folders, one user's folder holding the other's subfolder. Then
 * the core upgrade `nextly migrate` runs (and a development start and
 * `db:sync` run) changes the two delete rules to empty the column, and lets
 * the creator be empty:
 *
 * - every folder and file is still there, with every value it had;
 * - deleting a user row straight through SQL then keeps everything they
 *   made, the uploader and creator emptied;
 * - a second run has nothing left to change, through the reconcile and
 *   through `nextly migrate`'s own engine, which then leaves both tables as
 *   they were.
 *
 * On PostgreSQL the two keys change in one transaction before the push: a
 * failure between a key's drop and its add rolls it all back, leaving both
 * old rules in force, and the next run finishes it. The step waits for a
 * table another session holds no longer than the rest of the upgrade does,
 * and a dry run or a status names it among what the upgrade would run.
 *
 * On MySQL, which commits each statement, an upgrade stopped between a key's
 * drop and its add leaves the table without it: the next run puts it back,
 * emptying first the name of a user deleted meanwhile, and a database that
 * refuses the key, or refuses even to compare the ids it would hold, still
 * gets the rest of the upgrade.
 *
 * A push that cannot be planned is refused with nothing changed, the two keys
 * included, and a run that stops on a busy table says which part of it stands.
 *
 * And on SQLite, an upgrade stopped after its first statement changes
 * nothing (it runs in one transaction), and the next run finishes it. The
 * same stop on PostgreSQL leaves nothing either, and on MySQL each statement
 * commits as it runs and the next run finishes the rest; both are shown for
 * the core upgrade as a whole in `core-upgrade-finishes-after-a-stop`.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import Database from "better-sqlite3";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { createPool } from "mysql2";
import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  availableDialects,
  createScratchDatabase,
} from "../../../__tests__/helpers/fresh-database";
import { migrateCore } from "../../../cli/commands/migrate";
import { createLogger } from "../../../cli/utils/logger";
import { busyTableBounds } from "../busy-table/bounds";
import { ensureSchemaEventsTable } from "../events/schema-events-ddl";
import { lockWorld } from "../pipeline/__tests__/helpers/schema-lock-world";
import { introspectLiveSnapshot } from "../pipeline/diff/introspect-live";

import { boundedReconcileCore, updateCoreTables } from "./core-in-development";
import { planCoreReconcile, reconcileCore } from "./core-reconcile";
import { resolveDataLossConsent } from "./data-loss-consent";

/** What runs when the push checks the lock before a statement; set per test. */
const beforeStatement = vi.hoisted(() => ({
  hook: undefined as undefined | (() => Promise<void>),
}));

vi.mock("../pipeline/schema-lock", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../pipeline/schema-lock")>();
  return {
    ...actual,
    assertSchemaLockHeld: async () => {
      await beforeStatement.hook?.();
      await actual.assertSchemaLockHeld();
    },
  };
});

/**
 * Where set, the statement that adds back this table's changed key refers to
 * a table that does not exist, so it fails after its drop has run: the failure
 * between the drop and the add. Set per test.
 */
const failingAdd = vi.hoisted(() => ({
  table: undefined as string | undefined,
}));

/** Set, a missing key's add refers to a table that does not exist: a database that refuses it. */
const refusedKeys = vi.hoisted(() => ({ on: false }));

vi.mock(
  "../pipeline/sql-templates/foreign-key-action",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../pipeline/sql-templates/foreign-key-action")
      >();
    return {
      ...actual,
      addForeignKeySql: (
        ...args: Parameters<typeof actual.addForeignKeySql>
      ): string => {
        const add = actual.addForeignKeySql(...args);
        return refusedKeys.on
          ? add.replace(/(REFERENCES .)users/, "$1no_such_table")
          : add;
      },
      changeForeignKeyActionStatements: (
        ...args: Parameters<typeof actual.changeForeignKeyActionStatements>
      ): readonly [string, string] => {
        const [drop, add] = actual.changeForeignKeyActionStatements(...args);
        if (failingAdd.table !== args[0].tableName) return [drop, add];
        const broken = add.replace(/"users"/, '"no_such_table"');
        // The control: the statement really changed, so the run fails there.
        if (broken === add) throw new Error(`no users reference in: ${add}`);
        return [drop, broken];
      },
    };
  }
);

/** How many counts of ids of nobody still answer before the database refuses the next; unset, all. */
const refusedCounts = vi.hoisted(() => ({
  after: undefined as number | undefined,
}));

vi.mock("../pipeline/classifier/count-helpers", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../pipeline/classifier/count-helpers")
    >();
  return {
    ...actual,
    countDanglingReferences: async (
      ...args: Parameters<typeof actual.countDanglingReferences>
    ) => {
      if (refusedCounts.after === 0) throw new Error("refused to compare");
      if (refusedCounts.after !== undefined) refusedCounts.after -= 1;
      return actual.countDanglingReferences(...args);
    },
  };
});

afterEach(() => {
  refusedCounts.after = undefined;
  beforeStatement.hook = undefined;
  failingAdd.table = undefined;
  refusedKeys.on = false;
});

/** The 0.45 upgrade also drops the retired access rules, which needs this. */
const CONSENT = resolveDataLossConsent({
  flag: "dynamic_collections.access_rules,dynamic_singles.access_rules",
});

/** The statements a 0.45 release made its core tables with, on `dialect`. */
function release045Statements(dialect: SupportedDialect): string[] {
  const file = dialect === "postgresql" ? "postgres" : dialect;
  const fixture = JSON.parse(
    readFileSync(
      join(
        __dirname,
        "../pipeline/__tests__/v1-golden/fixtures-045",
        `${file}.json`
      ),
      "utf-8"
    )
  ) as { statements: string[] };
  return fixture.statements;
}

/** One connection to a database the test made. */
interface Connection {
  db: unknown;
  /** Runs one statement; a SELECT answers its rows. */
  run(sql: string): Promise<Array<Record<string, unknown>>>;
  close(): Promise<void>;
}

/**
 * A 0.45 database on `dialect`, reached through `connect`, which opens a new
 * connection each time it is called (SQLite: a file, so a closed handle can be
 * reopened).
 */
async function with045Database(
  dialect: SupportedDialect,
  body: (connect: () => Promise<Connection>) => Promise<void>
): Promise<void> {
  if (dialect === "sqlite") {
    const dir = mkdtempSync(join(tmpdir(), "nextly-media-rules-"));
    const file = join(dir, "core.db");
    const connect = async (): Promise<Connection> => {
      const sqlite = new Database(file);
      // The rules under test are foreign keys, which SQLite enforces only
      // where a connection switches them on, as the product's adapter does.
      sqlite.pragma("foreign_keys = ON");
      return {
        db: drizzleSqlite({ client: sqlite }),
        run: async sql =>
          /^\s*(SELECT|PRAGMA)/i.test(sql)
            ? (sqlite.prepare(sql).all() as Array<Record<string, unknown>>)
            : (sqlite.prepare(sql).run(), []),
        close: async () => {
          if (sqlite.open) sqlite.close();
        },
      };
    };
    try {
      const setup = new Database(file);
      for (const statement of release045Statements(dialect)) {
        setup.exec(statement);
      }
      setup.close();
      await body(connect);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return;
  }

  const scratch = await createScratchDatabase(dialect, "nextly_media_rules");
  try {
    const connect = async (): Promise<Connection> => {
      if (dialect === "postgresql") {
        const pool = new Pool({ connectionString: scratch.url, max: 1 });
        return {
          db: drizzlePg({ client: pool }),
          run: async sql =>
            (await pool.query(sql)).rows as Array<Record<string, unknown>>,
          close: () => pool.end(),
        };
      }
      const pool = createPool({ uri: scratch.url, connectionLimit: 1 });
      return {
        db: drizzleMysql({ client: pool }),
        run: async sql => {
          const [rows] = (await pool.promise().query(sql)) as unknown as [
            unknown,
          ];
          return Array.isArray(rows)
            ? (rows as Array<Record<string, unknown>>)
            : [];
        },
        close: () => new Promise<void>(res => pool.end(() => res())),
      };
    };
    const setup = await connect();
    try {
      for (const statement of release045Statements(dialect)) {
        await setup.run(statement);
      }
    } finally {
      await setup.close();
    }
    await body(connect);
  } finally {
    await scratch.drop();
  }
}

/** Two users' folders and files, one user's folder holding the other's. */
async function storeTwoUsersLibraries(
  connection: Connection,
  dialect: SupportedDialect
): Promise<void> {
  // SQLite's 0.45 tables have no timestamp defaults; the others do.
  const stamps = dialect === "sqlite";
  const at = stamps ? ", 1700000000, 1700000000" : "";
  const userStamps = stamps ? ", created_at, updated_at" : "";
  for (const id of ["u-leaving", "u-staying"]) {
    await connection.run(
      `INSERT INTO users (id, email${userStamps}) VALUES ('${id}', '${id}@example.com'${at})`
    );
  }
  const folderStamps = stamps ? ", created_at, updated_at" : "";
  for (const [id, parent, creator] of [
    ["f-theirs", null, "u-leaving"],
    ["f-theirs-inner", "f-theirs", "u-leaving"],
    ["f-others-inside", "f-theirs", "u-staying"],
  ] as const) {
    await connection.run(
      `INSERT INTO media_folders (id, name, parent_id, created_by${folderStamps}) VALUES ('${id}', '${id} name', ${parent === null ? "NULL" : `'${parent}'`}, '${creator}'${at})`
    );
  }
  const mediaStamps = stamps ? ", uploaded_at, updated_at" : "";
  for (const [id, folder, uploader] of [
    ["m-theirs", "f-theirs", "u-leaving"],
    ["m-theirs-inner", "f-theirs-inner", "u-leaving"],
    ["m-others", "f-others-inside", "u-staying"],
    ["m-loose", null, "u-leaving"],
  ] as const) {
    await connection.run(
      `INSERT INTO media (id, filename, original_filename, mime_type, size, url, folder_id, uploaded_by${mediaStamps}) VALUES ('${id}', '${id}.pdf', '${id}.pdf', 'application/pdf', 7, '/uploads/${id}.pdf', ${folder === null ? "NULL" : `'${folder}'`}, '${uploader}'${at})`
    );
  }
}

/** Every folder and file, with every value the upgrade must keep. */
async function libraryOf(
  connection: Connection
): Promise<{ folders: unknown[]; media: unknown[] }> {
  return {
    folders: await connection.run(
      "SELECT id, name, parent_id, created_by FROM media_folders ORDER BY id"
    ),
    media: await connection.run(
      "SELECT id, filename, size, url, folder_id, uploaded_by FROM media ORDER BY id"
    ),
  };
}

/**
 * The two rules as the database holds them: each column's foreign-key delete
 * rule, and whether the creator may be empty.
 */
async function rulesOf(
  connection: Connection,
  dialect: SupportedDialect
): Promise<{
  uploader: string | undefined;
  creator: string | undefined;
  creatorMayBeEmpty: boolean | undefined;
}> {
  const live = await introspectLiveSnapshot(connection.db, dialect, [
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
}

const RULES_BEFORE = {
  uploader: "cascade",
  creator: "cascade",
  creatorMayBeEmpty: false,
};
const RULES_AFTER = {
  uploader: "set null",
  creator: "set null",
  creatorMayBeEmpty: true,
};

describe.each(availableDialects())(
  "a database an earlier release made, through the core upgrade (%s)",
  dialect => {
    it("changes both delete rules, keeps every folder and file, and a user's deletion then keeps theirs", async () => {
      await with045Database(dialect, async connect => {
        const connection = await connect();
        try {
          await storeTwoUsersLibraries(connection, dialect);
          // The control: the database really holds the old rules, so the
          // rules read afterwards were changed by the upgrade.
          expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);
          const before = await libraryOf(connection);
          expect(before.folders).toHaveLength(3);
          expect(before.media).toHaveLength(4);

          await reconcileCore({
            db: connection.db,
            dialect,
            consent: CONSENT,
          });

          expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
          expect(await libraryOf(connection)).toEqual(before);

          // Deleted beneath every service, as a raw statement would.
          await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
          expect(
            await connection.run("SELECT id FROM users ORDER BY id")
          ).toEqual([{ id: "u-staying" }]);
          const emptied = (rows: unknown[], key: string) =>
            (rows as Array<Record<string, unknown>>).map(row => ({
              ...row,
              [key]: row[key] === "u-leaving" ? null : row[key],
            }));
          expect(await libraryOf(connection)).toEqual({
            folders: emptied(before.folders, "created_by"),
            media: emptied(before.media, "uploaded_by"),
          });

          // Nothing left to change.
          await expect(
            reconcileCore({ db: connection.db, dialect })
          ).resolves.toEqual({ changed: false });
        } finally {
          await connection.close();
        }
      });
    });
  }
);

/** Rows from a raw query, whichever shape the dialect's driver returns. */
function rowsOf(result: unknown): Array<Record<string, unknown>> {
  const list = Array.isArray(result)
    ? result
    : ((result as { rows?: unknown[] }).rows ?? []);
  const rows = Array.isArray(list[0]) ? (list[0] as unknown[]) : list;
  return rows as Array<Record<string, unknown>>;
}

/** The readers above, through a product adapter's connection. */
function connectionOf(adapter: DrizzleAdapter): Connection {
  return {
    db: adapter.getDrizzle(),
    run: async sql => rowsOf(await adapter.executeQuery(sql)),
    close: async () => {},
  };
}

const logger = createLogger({ quiet: true });

/** Every message an error carries, its log message and causes included. */
function textOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const logMessage = (error as { logMessage?: unknown }).logMessage;
  return [
    error.message,
    typeof logMessage === "string" ? logMessage : "",
    error.cause === undefined ? "" : textOf(error.cause),
  ].join("\n");
}

/**
 * The same 0.45 database, holding the two users' libraries, upgraded by
 * `nextly migrate`'s own engine (`migrateCore`, handed what the command hands
 * it) on a database made for the test.
 */
async function withMigrated045Site(
  dialect: SupportedDialect,
  body: (site: {
    connection: Connection;
    migrate: (
      given?: Partial<Parameters<typeof migrateCore>[0]>
    ) => ReturnType<typeof migrateCore>;
    adapter: DrizzleAdapter;
    /** Another session on the same database. */
    beside: () => Promise<DrizzleAdapter>;
  }) => Promise<void>
): Promise<void> {
  const world = await lockWorld(dialect, { fresh: true });
  const migrationsDir = mkdtempSync(join(tmpdir(), "nextly-media-rules-"));
  const adapter = await world.connect();
  try {
    for (const statement of release045Statements(dialect)) {
      await adapter.executeQuery(statement);
    }
    const connection = connectionOf(adapter);
    await storeTwoUsersLibraries(connection, dialect);
    await body({
      connection,
      adapter,
      beside: () => world.connect(),
      migrate: given =>
        migrateCore({
          extensionSchema: undefined,
          dialect,
          db: adapter.getDrizzle(),
          adapter: adapter as never,
          migrationsDir,
          logger,
          lockMode: "wait",
          lockWaitMs: 30_000,
          ensureLedger: () => ensureSchemaEventsTable(adapter),
          consent: CONSENT,
          ...given,
        }),
    });
  } finally {
    await adapter.disconnect();
    rmSync(migrationsDir, { recursive: true, force: true });
    await world.dispose();
  }
}

/** Both tables as the database describes them: columns, keys and indexes. */
async function shapeOf(connection: Connection, dialect: SupportedDialect) {
  return introspectLiveSnapshot(connection.db, dialect, [
    "media",
    "media_folders",
  ]);
}

describe.each(availableDialects())(
  "the upgrade through nextly migrate, run twice (%s)",
  dialect => {
    it("changes the rules once, and a second run changes nothing", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        // The control: the old rules, so the first run has them to change.
        expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);
        const before = await libraryOf(connection);

        const first = await migrate();
        expect(first.coreChanged).toBe(true);
        expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
        expect(await libraryOf(connection)).toEqual(before);

        const shape = await shapeOf(connection, dialect);
        const second = await migrate();
        expect(second.coreChanged).toBe(false);
        expect(await shapeOf(connection, dialect)).toEqual(shape);
        expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
        expect(await libraryOf(connection)).toEqual(before);
      });
    });
  }
);

describe.each(availableDialects().filter(dialect => dialect === "postgresql"))(
  "the upgrade's delete-rule step failing between drop and add (%s)",
  dialect => {
    it("rolls back, leaving both old rules and every row, and the next run finishes", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        const before = await libraryOf(connection);
        // The second key's add fails after its drop has run, and after the
        // first key was dropped and added back in the same transaction.
        failingAdd.table = "media_folders";

        // It stopped at that add, not at anything earlier, which would leave
        // the rules unchanged for another reason.
        const failure = await migrate().then(
          () => undefined,
          (error: unknown) => error
        );
        expect(failure).toBeDefined();
        expect(textOf(failure)).toMatch(/no_such_table/);

        expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);
        expect(await libraryOf(connection)).toEqual(before);
        // The old rule is in force, not only named: a user's deletion still
        // takes a file they uploaded into no folder, as before the upgrade.
        await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
        expect(
          (await libraryOf(connection)).media.map(
            row => (row as { id: string }).id
          )
        ).not.toContain("m-loose");

        failingAdd.table = undefined;
        const next = await migrate();
        expect(next.coreChanged).toBe(true);
        expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
      });
    });
  }
);

/** Short enough for a test, long enough for a second try after the pause. */
const BRIEF = busyTableBounds({
  env: { NEXTLY_LOCK_TIMEOUT: "1", NEXTLY_LOCK_TIMEOUT_TOTAL: "8" },
});

describe.each(availableDialects().filter(dialect => dialect === "postgresql"))(
  "the upgrade's delete-rule step losing the schema lock part-way (%s)",
  dialect => {
    it("undoes what it ran, for a caller that gives it no runner of its own", async () => {
      await withMigrated045Site(dialect, async ({ connection }) => {
        let checks = 0;
        // Held as the step begins, and lost by the next time it is asked.
        beforeStatement.hook = async () => {
          checks += 1;
          if (checks > 1) throw new Error("schema lock lost");
        };

        await expect(
          reconcileCore({ db: connection.db, dialect, consent: CONSENT })
        ).rejects.toThrow(/schema lock lost/);

        beforeStatement.hook = undefined;
        expect(checks).toBeGreaterThan(1);
        expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);
      });
    });
  }
);

describe.each(availableDialects().filter(dialect => dialect === "postgresql"))(
  "the upgrade's delete-rule step while another session holds a table (%s)",
  dialect => {
    it.each(["nextly migrate", "a development start"])(
      "gives up within its bound through %s, with both old rules in place, and finishes later",
      async road => {
        await withMigrated045Site(
          dialect,
          async ({ connection, migrate, adapter, beside }) => {
            const notices: string[] = [];
            const notify = (line: string) => void notices.push(line);
            const run = () =>
              migrate(
                road === "nextly migrate"
                  ? { busyTable: { bounds: BRIEF, notify } }
                  : {
                      reconcileCoreFn: boundedReconcileCore(
                        adapter,
                        BRIEF,
                        notify
                      ),
                    }
              );
            // A transaction that only read the second table, so the step has
            // changed the first key by the time it waits.
            const other = await beside();
            let release = () => {};
            const released = new Promise<void>(resolve => (release = resolve));
            let holding = () => {};
            const held = new Promise<void>(resolve => (holding = resolve));
            const holder = other.transaction(async tx => {
              await tx.execute("SELECT id FROM media_folders");
              holding();
              await released;
            });
            let ended: unknown;
            let first: Promise<unknown> | undefined;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              // The lock first, or the run could finish before it is taken; a
              // holder that fails to take it fails the test here.
              await Promise.race([held, holder]);
              first = run().then(
                () => "finished",
                (error: unknown) => error
              );
              ended = await Promise.race([
                first,
                new Promise(resolve => {
                  timer = setTimeout(() => resolve("still waiting"), 15_000);
                }),
              ]);
            } finally {
              clearTimeout(timer);
              release();
              await holder;
              await first;
              await other.disconnect();
            }
            expect(ended).toMatchObject({ code: "NEXTLY_TABLE_BUSY" });
            expect(textOf(ended)).toContain("media_folders");
            // Each try that ended said so while it waited.
            expect(notices.join("\n")).toContain("media_folders");
            expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);

            await run();
            expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
          }
        );
      }
    );
  }
);

describe.each(availableDialects())(
  "the plan a dry run and a status read of the same upgrade (%s)",
  dialect => {
    it("is one a run carries out, never an upgrade called unsupported", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        const plan = () =>
          planCoreReconcile({
            db: connection.db,
            dialect,
            planWithoutDiff: true,
          });
        const planned = await plan();
        expect(planned.unsupported).toBeUndefined();
        expect(planned.statements.length).toBeGreaterThan(0);
        // Read-only.
        expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);

        if (dialect === "postgresql") {
          // Run by hand in the order it lists them, the statements reach what
          // this version declares, with nothing listed twice or left out.
          expect(planned.statements.slice(0, 4)).toEqual([
            expect.stringMatching(/"media" DROP CONSTRAINT/),
            expect.stringMatching(/"media" ADD CONSTRAINT.*SET NULL/i),
            expect.stringMatching(/"media_folders" DROP CONSTRAINT/),
            expect.stringMatching(/"media_folders" ADD CONSTRAINT.*SET NULL/i),
          ]);
          for (const statement of planned.statements) {
            await connection.run(statement);
          }
        } else {
          await migrate();
        }
        expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
        expect((await plan()).statements).toEqual([]);
      });
    });
  }
);

/** `logger`, keeping each warning. */
function heardLogger() {
  const lines: string[] = [];
  const warn = (line: unknown) => void lines.push(String(line));
  return { lines, logger: { ...logger, warn } as typeof logger };
}

/** The core upgrade's plan, as a dry run and a status read it. */
const planOf = (connection: Connection, dialect: SupportedDialect) =>
  planCoreReconcile({ db: connection.db, dialect, planWithoutDiff: true });

/** Drops both changed keys, as a stopped upgrade or another host leaves them. */
async function dropBothKeys(
  connection: Connection,
  dialect: SupportedDialect
): Promise<void> {
  for (const [table, column] of [
    ["media", "uploaded_by"],
    ["media_folders", "created_by"],
  ] as const) {
    const name = await keyNameOf(connection, dialect, table, column);
    await connection.run(
      dialect === "mysql"
        ? `ALTER TABLE ${table} DROP FOREIGN KEY ${name}`
        : `ALTER TABLE ${table} DROP CONSTRAINT "${name}"`
    );
  }
}

/** A library's rows with the deleted user's id emptied. */
const withoutLeaver = (library: { folders: unknown[]; media: unknown[] }) => {
  const emptied = (rows: unknown[], key: string) =>
    (rows as Array<Record<string, unknown>>).map(row => ({
      ...row,
      [key]: row[key] === "u-leaving" ? null : row[key],
    }));
  return {
    folders: emptied(library.folders, "created_by"),
    media: emptied(library.media, "uploaded_by"),
  };
};

/** The name the database holds the key on `column` under. */
async function keyNameOf(
  connection: Connection,
  dialect: SupportedDialect,
  table: string,
  column: string
): Promise<string> {
  const live = await shapeOf(connection, dialect);
  const key = live.tables
    .find(each => each.name === table)
    ?.foreignKeys?.find(each => each.columns.includes(column));
  if (key === undefined) throw new Error(`no key on ${table}.${column}`);
  return key.name;
}

// MySQL commits each statement as it runs, so an upgrade stopped between a
// key's drop and its add leaves the table without the key. SQLite's and
// PostgreSQL's upgrades leave no such state, and PostgreSQL is held to the
// same repair for a key lost any other way.
describe.each(availableDialects().filter(dialect => dialect !== "sqlite"))(
  "a table left without a changed key (%s)",
  dialect => {
    it.each([
      ["with every user still there", false],
      ["after a user was deleted meanwhile", true],
    ])("has it put back by the next run, %s", async (_name, userDeleted) => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        await migrate();
        // Everything else is up to date, so nothing but the keys is left for
        // the next run to see.
        await dropBothKeys(connection, dialect);
        expect((await rulesOf(connection, dialect)).uploader).toBeUndefined();
        if (userDeleted) {
          // With no key, the deletion leaves the user's id behind.
          await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
        }
        const before = await libraryOf(connection);
        expect(before.media).toHaveLength(4);

        const heard = heardLogger();
        const next = await migrate({ logger: heard.logger });

        expect(next.coreChanged).toBe(true);
        expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
        // Every file and folder with all it held, a deleted user's too: only
        // the name of who made it is emptied.
        expect(await libraryOf(connection)).toEqual(
          userDeleted ? withoutLeaver(before) : before
        );
        // The rows it changed are said, and none where it changed none.
        const said = heard.lines.filter(line => line.includes("emptied"));
        expect(said).toHaveLength(userDeleted ? 2 : 0);
        if (userDeleted) {
          expect(said[0]).toMatch(/media\.uploaded_by.* 3 rows/);
          expect(said[1]).toMatch(/media_folders\.created_by.* 2 rows/);
        }
        expect((await migrate()).coreChanged).toBe(false);
        // The push itself finds nothing to change in the key put back.
        expect((await planOf(connection, dialect)).statements).toEqual([]);
      });
    });

    it("is named by a plan, with the rows it would empty, which changes nothing", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        await migrate();
        await dropBothKeys(connection, dialect);
        await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
        const before = await libraryOf(connection);

        const { keyRepairs, statements } = await planOf(connection, dialect);

        expect(
          keyRepairs.map(({ table, emptied }) => [table, emptied])
        ).toEqual([
          ["media", 3],
          ["media_folders", 2],
        ]);
        expect(statements).toHaveLength(4);
        expect(await libraryOf(connection)).toEqual(before);
      });
    });

    it("says which rows it changed even where the database then refuses the key", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        await migrate();
        await dropBothKeys(connection, dialect);
        await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
        const before = await libraryOf(connection);
        refusedKeys.on = true;
        const heard = heardLogger();

        await migrate({ logger: heard.logger });

        const said = heard.lines.find(line =>
          line.includes("media.uploaded_by has no foreign key")
        );
        // MySQL commits the emptying as the add runs; PostgreSQL undoes both.
        if (dialect === "mysql") {
          expect(said).toMatch(/3 rows .*emptied/);
          expect(await libraryOf(connection)).toEqual(withoutLeaver(before));
        } else {
          expect(said).not.toMatch(/emptied/);
          expect(await libraryOf(connection)).toEqual(before);
        }
      });
    });

    it("is left as it is by a development start on a live site's database, and nextly migrate then adds it", async () => {
      await withMigrated045Site(
        dialect,
        async ({ connection, migrate, adapter }) => {
          await migrate();
          await dropBothKeys(connection, dialect);
          await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
          const before = await libraryOf(connection);
          const heard = heardLogger();

          // A database stamped as a live site's, which adding a key would hold up.
          await migrate({
            logger: heard.logger,
            reconcileCoreFn: boundedReconcileCore(
              adapter,
              BRIEF,
              () => {},
              "this database is stamped production"
            ),
          });

          expect(await libraryOf(connection)).toEqual(before);
          expect((await rulesOf(connection, dialect)).uploader).toBeUndefined();
          expect(
            heard.lines.find(line => line.includes("media.uploaded_by"))
          ).toMatch(/left so.*`nextly migrate` adds it.*nextly db:sync/);

          await migrate();
          expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
          expect(await libraryOf(connection)).toEqual(withoutLeaver(before));
        }
      );
    });

    it("upgrades all the same where the database refuses the key, saying what that means", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        // From an earlier release, so the whole upgrade is still to run.
        await dropBothKeys(connection, dialect);
        refusedKeys.on = true;
        const heard = heardLogger();

        const first = await migrate({ logger: heard.logger });

        expect(first.coreChanged).toBe(true);
        expect((await rulesOf(connection, dialect)).creatorMayBeEmpty).toBe(
          true
        );
        const said = heard.lines.filter(line =>
          line.includes("no foreign key to users")
        );
        expect(said).toHaveLength(2);
        expect(said[0]).toContain("media.uploaded_by");
        expect(said[0]).toMatch(/next `nextly migrate` adds it/);
        // Nor is a later run refused; and it has the key once it may.
        expect((await migrate()).coreChanged).toBe(false);
        refusedKeys.on = false;
        expect((await migrate()).coreChanged).toBe(true);
        expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
      });
    });
  }
);

describe.each(availableDialects().filter(dialect => dialect === "mysql"))(
  "an upgrade stopped for real while a changed key is gone (%s)",
  dialect => {
    it.each(["uploader", "creator"] as const)(
      "is finished by the next run, stopped once the %s's key is dropped and a user deleted since",
      async stopOnce => {
        await withMigrated045Site(
          dialect,
          async ({ connection, migrate, beside }) => {
            const other = await beside();
            try {
              let stopped = false;
              // Asked before each statement: the run ends at the first that
              // finds the key gone, with everything before it committed.
              beforeStatement.hook = async () => {
                if (stopped) return;
                const rules = await rulesOf(connectionOf(other), dialect);
                if (rules[stopOnce] !== undefined) return;
                stopped = true;
                throw new Error("stopped by the test");
              };
              await expect(migrate()).rejects.toThrow();
              expect(stopped).toBe(true);
              expect(
                (await rulesOf(connection, dialect))[stopOnce]
              ).toBeUndefined();
              await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
              const left = await libraryOf(connection);

              await migrate();

              expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
              expect(await libraryOf(connection)).toEqual(withoutLeaver(left));
              expect((await migrate()).coreChanged).toBe(false);
            } finally {
              await other.disconnect();
            }
          }
        );
      }
    );
  }
);

/** `count` ids naming no user beside a key that stands, as a load with its checks off leaves them. */
async function writeIdsOfNobody(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect
): Promise<void> {
  await adapter.transaction(async tx => {
    await tx.execute(
      dialect === "mysql"
        ? "SET SESSION foreign_key_checks = 0"
        : "SET LOCAL session_replication_role = replica"
    );
    await tx.execute(
      "UPDATE media SET uploaded_by = 'u-nobody' WHERE uploaded_by = 'u-leaving'"
    );
    if (dialect === "mysql") {
      await tx.execute("SET SESSION foreign_key_checks = 1");
    }
  });
}

describe.each(availableDialects().filter(dialect => dialect === "mysql"))(
  "a missing key whose ids the database will not compare (%s)",
  dialect => {
    /** Gives the uploader another collation of the same character set than a user's id has. */
    async function collateApart(connection: Connection): Promise<void> {
      await connection.run(
        "ALTER TABLE media MODIFY uploaded_by VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL"
      );
      await connection.run(
        "ALTER TABLE users MODIFY id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL"
      );
      // The control: the count itself is what the database refuses.
      await expect(
        connection.run(
          "SELECT COUNT(*) FROM media WHERE NOT EXISTS (SELECT 1 FROM users WHERE users.id = media.uploaded_by)"
        )
      ).rejects.toThrow(/Illegal mix of collations/);
    }

    /** Drops every key on `users.id`, which a change of its collation is refused over. */
    async function dropKeysOnUsers(connection: Connection): Promise<void> {
      const keys = await connection.run(
        "SELECT TABLE_NAME AS t, CONSTRAINT_NAME AS k FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = 'users'"
      );
      for (const { t, k } of keys) {
        await connection.run(
          `ALTER TABLE ${String(t)} DROP FOREIGN KEY ${String(k)}`
        );
      }
    }

    it("is said on each run, which goes on, and is named by the plan", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        await migrate();
        await dropKeysOnUsers(connection);
        await collateApart(connection);
        const before = await libraryOf(connection);

        const { keyRepairs } = await planOf(connection, dialect);
        expect(keyRepairs.map(({ table }) => table)).toEqual([
          "media",
          "media_folders",
        ]);
        expect(keyRepairs[0].refused).toMatch(/Illegal mix of collations/);
        expect(keyRepairs[0].statements).toEqual([]);

        for (const run of ["the first run", "the next"]) {
          const heard = heardLogger();
          await migrate({ logger: heard.logger });
          expect(
            heard.lines.filter(line =>
              line.includes("media.uploaded_by has no foreign key to users")
            ),
            run
          ).toEqual([expect.stringMatching(/Illegal mix of collations/)]);
        }
        expect(await libraryOf(connection)).toEqual(before);
      });
    });
  }
);

describe.each(availableDialects().filter(dialect => dialect !== "sqlite"))(
  "a refused key's rows that cannot be counted again (%s)",
  dialect => {
    it("tells each key's step what the upgrade changed before it, for a run stopped there to say", async () => {
      await withMigrated045Site(dialect, async ({ connection }) => {
        // From an earlier release, so the push runs before the keys are put back.
        await dropBothKeys(connection, dialect);
        const steps: { name: string; after: readonly string[] }[] = [];

        await reconcileCore({
          db: connection.db,
          dialect,
          consent: CONSENT,
          runAsUnit: (_statements, step) => {
            steps.push(step);
            return Promise.resolve();
          },
        });

        const [uploader, creator] = [
          "the foreign key on media.uploaded_by",
          "the foreign key on media_folders.created_by",
        ];
        expect(steps).toEqual([
          { name: uploader, after: ["Nextly's own tables"] },
          { name: creator, after: ["Nextly's own tables", uploader] },
        ]);
      });
    });

    it("does not end the run", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        await migrate();
        await dropBothKeys(connection, dialect);
        await connection.run("DELETE FROM users WHERE id = 'u-leaving'");
        refusedKeys.on = true;
        refusedCounts.after = 1;
        const heard = heardLogger();

        await migrate({ logger: heard.logger });

        const said = heard.lines.filter(line =>
          line.includes("no foreign key to users")
        );
        expect(said).toHaveLength(2);
        // What it emptied is not claimed where the database would not say.
        expect(said[0]).toMatch(/3 rows .*may have/);
      });
    });

    it("is no failure of a sync or a start, which say it and go on", async () => {
      await withMigrated045Site(
        dialect,
        async ({ connection, migrate, adapter }) => {
          await migrate();
          await dropBothKeys(connection, dialect);
          refusedKeys.on = true;
          const heard = heardLogger();

          const done = await updateCoreTables({
            adapter,
            logger: heard.logger,
            bounds: BRIEF,
          });

          expect(done.failure).toBeUndefined();
          expect(done.missing).toMatchObject({
            tables: [],
            columns: [],
            changes: [],
            rules: [],
          });
          expect(done.missing.keys).toHaveLength(2);
          expect(
            heard.lines.filter(line => line.includes("no foreign key to users"))
          ).toHaveLength(2);
        }
      );
    });
  }
);

describe.each(availableDialects().filter(dialect => dialect !== "sqlite"))(
  "ids of nobody beside a key that still stands (%s)",
  dialect => {
    it("are named by the plan, since the database may refuse the changed key over them", async () => {
      await withMigrated045Site(dialect, async ({ connection, adapter }) => {
        expect((await planOf(connection, dialect)).idsOfNobody).toEqual([]);
        await writeIdsOfNobody(adapter, dialect);
        // The control: the key stands beside them.
        expect((await rulesOf(connection, dialect)).uploader).toBe("cascade");

        expect((await planOf(connection, dialect)).idsOfNobody).toEqual([
          { table: "media", column: "uploaded_by", rows: 3 },
        ]);
      });
    });
  }
);

describe.each(availableDialects().filter(dialect => dialect === "postgresql"))(
  "the two keys and a push that comes after them (%s)",
  dialect => {
    it("keep their rules where the push cannot be planned, as the refusal says", async () => {
      await withMigrated045Site(dialect, async ({ connection, migrate }) => {
        // Another core key under another rule than declared, which drizzle-kit reads as a rename
        // to ask about, so it plans nothing.
        const folder = await keyNameOf(
          connection,
          dialect,
          "media",
          "folder_id"
        );
        await connection.run(
          `ALTER TABLE media DROP CONSTRAINT "${folder}", ADD CONSTRAINT "${folder}" FOREIGN KEY (folder_id) REFERENCES media_folders (id) ON DELETE CASCADE`
        );

        const refused = await migrate().catch((error: unknown) => error);

        expect(refused).toMatchObject({
          code: "NEXTLY_CORE_UPGRADE_UNSUPPORTED",
        });
        expect(textOf(refused)).toContain("changed nothing");
        expect(await rulesOf(connection, dialect)).toEqual(RULES_BEFORE);
      });
    });

    it("are named as changed where the push then stops on a busy table", async () => {
      await withMigrated045Site(
        dialect,
        async ({ connection, migrate, adapter, beside }) => {
          // A table the push changes, and the keys' step does not.
          const held = (await planOf(connection, dialect)).statements
            .map(statement => /^ALTER TABLE "(\w+)"/.exec(statement)?.[1] ?? "")
            .find(table => table !== "" && !table.startsWith("media"));
          expect(held).toBeDefined();
          const other = await beside();
          let release = () => {};
          const released = new Promise<void>(resolve => (release = resolve));
          let holding = () => {};
          const isHeld = new Promise<void>(resolve => (holding = resolve));
          const holder = other.transaction(async tx => {
            await tx.execute(`SELECT 1 FROM "${held}"`);
            holding();
            await released;
          });
          let ended: unknown;
          try {
            await Promise.race([isHeld, holder]);
            ended = await migrate({
              reconcileCoreFn: boundedReconcileCore(adapter, BRIEF, () => {}),
            }).catch((error: unknown) => error);
          } finally {
            release();
            await holder;
            await other.disconnect();
          }

          expect(ended).toMatchObject({ code: "NEXTLY_TABLE_BUSY" });
          expect(textOf(ended)).not.toContain("Nothing was applied before it");
          expect(textOf(ended)).toMatch(
            /Applied before it in this run: .*delete rules/
          );
          expect((await rulesOf(connection, dialect)).uploader).toBe(
            "set null"
          );

          await migrate();
          expect(await rulesOf(connection, dialect)).toEqual(RULES_AFTER);
        }
      );
    });
  }
);

describe("the same upgrade stopped after its first statement (sqlite)", () => {
  it("changes nothing, and the next run finishes it", async () => {
    await with045Database("sqlite", async connect => {
      const setup = await connect();
      await storeTwoUsersLibraries(setup, "sqlite");
      const before = await libraryOf(setup);
      await setup.close();

      // The first run: its database handle closed once the first statement
      // has run, as a killed process leaves it.
      const first = await connect();
      let checks = 0;
      beforeStatement.hook = async () => {
        checks += 1;
        if (checks === 2) await first.close();
      };
      await expect(
        reconcileCore({ db: first.db, dialect: "sqlite", consent: CONSENT })
      ).rejects.toThrow();
      beforeStatement.hook = undefined;
      expect(checks).toBeGreaterThanOrEqual(2);

      // Nothing changed: the old rules, and every folder and file.
      const between = await connect();
      try {
        expect(await rulesOf(between, "sqlite")).toEqual(RULES_BEFORE);
        expect(await libraryOf(between)).toEqual(before);
      } finally {
        await between.close();
      }

      // The next run finishes it, keeping every row.
      const second = await connect();
      try {
        await reconcileCore({
          db: second.db,
          dialect: "sqlite",
          consent: CONSENT,
        });
        expect(await rulesOf(second, "sqlite")).toEqual(RULES_AFTER);
        expect(await libraryOf(second)).toEqual(before);
      } finally {
        await second.close();
      }
    });
  });
});
