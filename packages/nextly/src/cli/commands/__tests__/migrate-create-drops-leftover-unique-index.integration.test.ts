/**
 * A field that stops being unique, written by `nextly migrate:create` and run by `nextly migrate`
 * on other databases, on every configured dialect, where an older table holds the field's column
 * unique under a second index Nextly did not name (`lu_posts_code_key`):
 *
 * - `migrate:create` reads that index from the database it can read, says it will drop it, by
 *   name, as one the user may have made, and writes its drop into the file;
 * - a database that holds the index under that name ends with the column no longer unique, as
 *   the database the change was made on does;
 * - the drop is guarded by the name: a database without that index runs the file all the same;
 * - on a database where the name is anything else (an index on another column or table, one over
 *   more than the column, a CHECK), or where a foreign key needs the index, the run is refused with
 *   nothing changed, for a file written before its snapshot recorded the drop too;
 * - what the drop reaches is looked at again just before it runs.
 *
 * The commands are driven themselves (`runMigrateCreate`, `runMigrate`) against a project
 * directory, as `migrate-create-lists-deletions.integration.test.ts` drives them. The databases
 * the file is replayed on are made for the test: a second SQLite file, or a scratch database on
 * the server.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { computeMigrationHash } from "../../../domains/schema/migrate-create/snapshot-io";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { toCliError } from "../../errors/from-thrown";
import { formatCliError } from "../../errors/render";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";

/** The config the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

// This file's own table, and the index an older table holds beside Nextly's own.
const POSTS = "lu_posts";
const TABLE = `dc_${POSTS}`;
const LEFTOVER = "lu_posts_code_key";

/** A database the test can reach and drop. */
interface Target {
  url: string;
  drop: () => Promise<void>;
}

let dir: string;
let instance: TestNextly | undefined;
const made: Target[] = [];
let previousDialect: string | undefined;
let previousUrl: string | undefined;
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-leftover-unique-"));
  mkdirSync(join(dir, "migrations"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 20, 12, 0, 0, 0)));
});

afterEach(async () => {
  vi.useRealTimers();
  await instance?.destroy();
  instance = undefined;
  for (const target of made.splice(0)) await target.drop();
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** Points the commands at `url`. */
function use(dialect: TestDialect, url: string): void {
  process.env.DB_DIALECT = dialect;
  process.env.DATABASE_URL = url;
  _resetEnvCache();
}

/**
 * The database the change is made against, booted, and the URL the commands reach it through.
 * SQLite runs on a file in the test's directory, since an in-memory database is unreachable from
 * the commands' connection.
 */
async function boot(dialect: TestDialect): Promise<string> {
  if (dialect !== "sqlite") {
    instance = await createTestNextly({ dialect });
    return String(process.env.DATABASE_URL);
  }
  const url = `file:${join(dir, "made-on.db")}`;
  use(dialect, url);
  const adapter = await createAdapter({ type: "sqlite", url } as Parameters<
    typeof createAdapter
  >[0]);
  instance = await createTestNextly({ adapter });
  return url;
}

/** Another database the file is replayed on, empty, removed after the test. */
async function another(dialect: TestDialect, name: string): Promise<string> {
  if (dialect === "sqlite") {
    const url = `file:${join(dir, `${name}.db`)}`;
    made.push({ url, drop: () => Promise.resolve() });
    return url;
  }
  const scratch = await createScratchDatabase(dialect, `lu_${name}`);
  made.push(scratch);
  return scratch.url;
}

/** A statement on the database `url` names, through an adapter of its own. */
async function on(
  dialect: TestDialect,
  url: string,
  ...statements: string[]
): Promise<Record<string, unknown>[]> {
  const adapter = await createAdapter({
    type: dialect,
    url,
  } as Parameters<typeof createAdapter>[0]);
  try {
    let rows: Record<string, unknown>[] = [];
    for (const statement of statements) {
      rows = await (
        adapter as unknown as {
          executeQuery(sql: string): Promise<Record<string, unknown>[]>;
        }
      ).executeQuery(statement);
    }
    return rows;
  } finally {
    await (adapter as unknown as { disconnect(): Promise<void> }).disconnect();
  }
}

/** A command's context, with everything it says captured. */
function command(): { context: CommandContext; said: string[] } {
  const said: string[] = [];
  const base = createLogger({ quiet: true });
  const capture = (message: string) => {
    said.push(message);
  };
  return {
    context: {
      logger: {
        ...base,
        info: capture,
        warn: capture,
        success: capture,
        error: capture,
        item: capture,
      },
      options: {},
      cwd: dir,
    } as CommandContext,
    said,
  };
}

/** The migration files written so far, oldest first. */
function files(): string[] {
  return readdirSync(join(dir, "migrations"))
    .filter(f => f.endsWith(".sql"))
    .sort();
}

/** `nextly migrate:create <name> --non-interactive` over `config`: its exit code, and what it said. */
async function migrateCreate(
  config: unknown,
  name: string
): Promise<{ code: number | undefined; said: string }> {
  loaded.config = config;
  clock += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 20, 12, 0, 0, clock)));
  const { context, said } = command();
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  setNonInteractive(true);
  try {
    await runMigrateCreate(name, { cwd: dir }, context);
    return { code: undefined, said: said.join("\n") };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said: said.join("\n") };
    said.push(formatCliError(toCliError(error)));
    return { code: -1, said: said.join("\n") };
  } finally {
    setNonInteractive(false);
    exit.mockRestore();
  }
}

/** `nextly migrate --non-interactive` over `config`; whether it was refused, and what it said. */
async function migrate(
  config: unknown,
  options: { dryRun?: boolean } = {}
): Promise<{ refused: boolean; said: string }> {
  loaded.config = config;
  const { context, said } = command();
  setNonInteractive(true);
  try {
    await runMigrate({ cwd: dir, throwOnFailure: true, ...options }, context);
    return { refused: false, said: said.join("\n") };
  } catch (error) {
    said.push(formatCliError(toCliError(error)));
    return { refused: true, said: said.join("\n") };
  } finally {
    setNonInteractive(false);
  }
}

const q = (dialect: TestDialect, name: string): string =>
  dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

/** Whether the database `url` names takes a second row with the first's code. */
async function takesARepeat(
  dialect: TestDialect,
  url: string
): Promise<boolean> {
  const row = (id: string) =>
    `INSERT INTO ${q(dialect, TABLE)} (${q(dialect, "id")}, ${q(dialect, "slug")}, ${q(dialect, "title")}, ${q(dialect, "code")}) VALUES ('${id}', '${id}', 'T', 'same')`;
  await on(dialect, url, row("r1"));
  return on(dialect, url, row("r2")).then(
    () => true,
    () => false
  );
}

const configWith = (unique: boolean, index = false, dbName?: string) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: POSTS,
        ...(dbName === undefined ? {} : { dbName }),
        fields: [
          text({ name: "title" }),
          text({ name: "code", unique, index, maxLength: 64 }),
        ],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  } as Parameters<typeof defineConfig>[0]);

describe.each(getConfiguredTestDialects())(
  "a field that stops being unique drops the older unique index on its column, by name (%s)",
  dialect => {
    it("names the index it drops, and every database holding it under that name ends with the column no longer unique", async () => {
      const madeOn = await boot(dialect);
      const elsewhere = await another(dialect, "elsewhere");
      const without = await another(dialect, "without");
      const before = configWith(true);

      // The field made unique, applied to each database, and the older index added beside
      // Nextly's on the two whose table is an older one.
      const created = await migrateCreate(before, "create");
      expect(created.code, created.said).toBeUndefined();
      for (const url of [madeOn, elsewhere, without]) {
        use(dialect, url);
        const applied = await migrate(before);
        expect(applied.refused, applied.said).toBe(false);
      }
      for (const url of [madeOn, elsewhere]) {
        await on(
          dialect,
          url,
          `CREATE UNIQUE INDEX ${q(dialect, LEFTOVER)} ON ${q(dialect, TABLE)} (${q(dialect, "code")})`
        );
      }

      // Unique turned off, written against the database the change is made on.
      use(dialect, madeOn);
      const after = configWith(false);
      const written = await migrateCreate(after, "code_not_unique");
      expect(written.code, written.said).toBeUndefined();
      expect(files()).toHaveLength(2);
      // It says which index it drops, as one the user may have made.
      expect(written.said).toContain(LEFTOVER);
      expect(
        readFileSync(join(dir, "migrations", files()[1]), "utf-8")
      ).toContain(LEFTOVER);

      // Replayed on a database that holds the older index under that name: the column is no
      // longer unique there.
      use(dialect, elsewhere);
      const replayed = await migrate(after);
      expect(replayed.refused, replayed.said).toBe(false);
      expect(await takesARepeat(dialect, elsewhere)).toBe(true);

      // And on one without it: the drop is guarded by the name, so the file runs all the same.
      use(dialect, without);
      const guarded = await migrate(after);
      expect(guarded.refused, guarded.said).toBe(false);
      expect(await takesARepeat(dialect, without)).toBe(true);
    }, 240_000);
  }
);

/** The indexes of `table` on the database, by name, each with its columns in order. */
async function indexesOf(
  dialect: TestDialect,
  url: string,
  table = TABLE
): Promise<Record<string, string>> {
  const query = {
    postgresql: `SELECT indexname AS name, indexdef AS cols FROM pg_indexes WHERE schemaname = current_schema() AND tablename = '${table}'`,
    mysql: `SELECT INDEX_NAME AS name, GROUP_CONCAT(COALESCE(COLUMN_NAME, 'expression') ORDER BY SEQ_IN_INDEX) AS cols FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}' GROUP BY INDEX_NAME`,
    sqlite: `SELECT name, COALESCE(sql, 'inline') AS cols FROM sqlite_master WHERE type = 'index' AND tbl_name = '${table}'`,
  }[dialect];
  const rows = await on(dialect, url, query);
  return Object.fromEntries(
    rows.map(row => [String(row.name), String(row.cols)]).sort()
  );
}

/**
 * What a migration would change of `table` on the database: its columns, its indexes, and the
 * record of the migration files that ran, each read as rows.
 */
async function standsAt(dialect: TestDialect, url: string, table: string) {
  const columns = {
    postgresql: `SELECT column_name AS name, data_type AS type, is_nullable AS nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}' ORDER BY column_name`,
    mysql: `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}' ORDER BY COLUMN_NAME`,
    sqlite: `SELECT name, type, "notnull" AS nullable FROM pragma_table_info('${table}') ORDER BY name`,
  }[dialect];
  const stands = {
    columns: await on(dialect, url, columns),
    indexes: await indexesOf(dialect, url, table),
    record: await on(
      dialect,
      url,
      "SELECT filename, status, sha256 FROM nextly_schema_events WHERE filename IS NOT NULL ORDER BY filename, status"
    ),
  };
  // The reads reach the table and the record: comparing two empty answers would say nothing.
  expect(stands.columns.length).toBeGreaterThan(0);
  expect(Object.keys(stands.indexes)).toContain(LEFTOVER);
  expect(stands.record.length).toBeGreaterThan(0);
  return stands;
}

const makes = (
  dialect: TestDialect,
  over: string,
  { name = LEFTOVER, table = TABLE, unique = true, where = "" } = {}
) =>
  `CREATE ${unique ? "UNIQUE " : ""}INDEX ${q(dialect, name)} ON ${q(dialect, table)} (${over})${where}`;

/**
 * The file that turns unique off, written against a database that holds the older index, and another
 * database at the point before it, with `prepared` run there: what the name is on that one.
 */
async function pendingOn(
  dialect: TestDialect,
  ...prepared: string[]
): Promise<{ url: string; after: unknown; file: string; said: string }> {
  return pendingTo(dialect, configWith(false), prepared);
}

/** `pendingOn` for a file that brings the project to `after`. */
async function pendingTo(
  dialect: TestDialect,
  after: unknown,
  prepared: string[],
  {
    before = configWith(true),
    table = TABLE,
    name = LEFTOVER as string | undefined,
  } = {}
): Promise<{ url: string; after: unknown; file: string; said: string }> {
  const madeOn = await another(dialect, "made");
  const url = await another(dialect, "target");
  use(dialect, madeOn);
  const created = await migrateCreate(before, "create");
  expect(created.code, created.said).toBeUndefined();
  for (const each of [madeOn, url]) {
    use(dialect, each);
    const applied = await migrate(before);
    expect(applied.refused, applied.said).toBe(false);
  }
  if (name !== undefined) {
    await on(
      dialect,
      madeOn,
      makes(dialect, q(dialect, "code"), { table, name })
    );
  }
  if (prepared.length > 0) await on(dialect, url, ...prepared);
  use(dialect, madeOn);
  const written = await migrateCreate(after, "code_not_unique");
  expect(written.code, written.said).toBeUndefined();
  use(dialect, url);
  return { url, after, file: files()[1], said: written.said };
}

const sqlOf = (file: string) => join(dir, "migrations", file);
const snapshotOf = (file: string) =>
  join(dir, "migrations", "meta", file.replace(/\.sql$/, ".snapshot.json"));

/**
 * `file` as `migrate:create` wrote it before snapshots recorded the drop: no record, no line naming
 * it, and on MySQL the drop that looks for the name alone. Unedited: its hash is of this text.
 */
function asWrittenBefore(file: string): void {
  const content = readFileSync(sqlOf(file), "utf-8")
    .replace(/^-- Also drops the unique index.*\n/m, "")
    .replace(
      /COUNT\(\*\) = 1 AND SUM\(NON_UNIQUE = 0 AND SUB_PART IS NULL AND COLUMN_NAME = 'code'\) = 1/,
      "COUNT(*) > 0"
    );
  writeFileSync(sqlOf(file), content);
  const snapshot = JSON.parse(readFileSync(snapshotOf(file), "utf-8")) as {
    migrationHash: string;
    leftoverUniqueDrops?: unknown;
  };
  delete snapshot.leftoverUniqueDrops;
  snapshot.migrationHash = computeMigrationHash(content);
  writeFileSync(snapshotOf(file), JSON.stringify(snapshot, null, 2));
}

/** Takes the generated drop of the index `name` out of `file`, as a person keeping it would. */
function takeOutDrop(dialect: TestDialect, file: string, name: string): void {
  const drop = new RegExp(
    dialect === "mysql"
      ? `^SET @nextly_ddl = [^;]*INDEX_NAME = '${name}'[^;]*;\\s*PREPARE[^;]*;\\s*EXECUTE[^;]*;\\s*DEALLOCATE[^;]*;\\n`
      : `^(ALTER TABLE [^;]* "${name}"; )?DROP INDEX IF EXISTS "${name}";\\n`,
    "m"
  );
  const content = readFileSync(sqlOf(file), "utf-8");
  expect(content).toMatch(drop);
  writeFileSync(sqlOf(file), content.replace(drop, ""));
}

const edit = (file: string) =>
  writeFileSync(
    sqlOf(file),
    `${readFileSync(sqlOf(file), "utf-8")}\n-- reviewed\n`
  );

describe.each(getConfiguredTestDialects())(
  "the older index's name on another database (%s)",
  dialect => {
    const code = q(dialect, "code");
    const other = q(dialect, "created_by");
    const NOTES = "lu_notes";
    const notes = `CREATE TABLE ${q(dialect, NOTES)} (${code} varchar(64))`;

    /** What else the name can be there, with what the refusal says of it. */
    const elsewhere: [string, string[], string][] = [
      ["an index on another column", [makes(dialect, other)], "(created_by)"],
      [
        "an index on that column and another",
        [makes(dialect, `${code}, ${other}`)],
        "(code, created_by)",
      ],
      [
        "an index on an expression",
        [
          makes(
            dialect,
            dialect === "mysql" ? `(lower(${code}))` : `lower(${code})`
          ),
        ],
        "over more than its whole columns",
      ],
      dialect === "mysql"
        ? [
            "an index on a part of each value",
            [makes(dialect, `${code}(5)`)],
            "over more than its whole columns",
          ]
        : [
            "an index on some rows",
            [makes(dialect, code, { where: ` WHERE ${code} <> ''` })],
            "over more than its whole columns",
          ],
      [
        "an index that is not unique",
        [makes(dialect, code, { unique: false })],
        "not unique",
      ],
      ...(dialect === "mysql"
        ? []
        : ([
            [
              "an index on another table",
              [notes, makes(dialect, code, { table: NOTES })],
              NOTES,
            ],
          ] as [string, string[], string][])),
      ...(dialect === "postgresql"
        ? ([
            [
              "a CHECK on the table",
              [
                `ALTER TABLE "${TABLE}" ADD CONSTRAINT "${LEFTOVER}" CHECK ("code" <> 'none')`,
              ],
              "a CHECK constraint",
            ],
          ] as [string, string[], string][])
        : []),
    ];

    it.each(elsewhere)(
      "is %s: the run and the dry run say so, and nothing changes",
      async (_, prepared, said) => {
        const { url, after, file } = await pendingOn(dialect, ...prepared);
        const stood = [
          await indexesOf(dialect, url),
          await indexesOf(dialect, url, NOTES),
        ];

        const dry = await migrate(after, { dryRun: true });
        expect(dry.said).toContain(`a real run would refuse Migration ${file}`);
        expect(dry.said).toContain(said);
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(true);
        expect(ran.said).toContain(file);
        expect(ran.said).toContain(LEFTOVER);
        expect(ran.said).toContain(said);
        expect(ran.said).toContain("no migration file ran");

        expect([
          await indexesOf(dialect, url),
          await indexesOf(dialect, url, NOTES),
        ]).toEqual(stood);
        if (dialect === "postgresql" && said === "a CHECK constraint") {
          const [{ left }] = await on(
            dialect,
            url,
            `SELECT count(*)::int AS left FROM pg_constraint WHERE conname = '${LEFTOVER}'`
          );
          expect(left).toBe(1);
        }
        // The field's own rule stands: the file did not start.
        expect(await takesARepeat(dialect, url)).toBe(false);
      },
      120_000
    );

    if (dialect === "mysql") {
      it("is an index on another table, which MySQL's drop never reaches", async () => {
        const { url, after } = await pendingOn(
          dialect,
          notes,
          makes(dialect, code, { table: NOTES })
        );
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(false);
        expect(await indexesOf(dialect, url, NOTES)).toEqual({
          [LEFTOVER]: "code",
        });
        expect(await takesARepeat(dialect, url)).toBe(true);
      }, 120_000);
    }

    it("is the same index in another case: one name on SQLite and MySQL, another index on PostgreSQL", async () => {
      const spelled = LEFTOVER.toUpperCase();
      const { url, after } = await pendingOn(
        dialect,
        makes(dialect, code, { name: spelled })
      );
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(false);
      const left = Object.keys(await indexesOf(dialect, url));
      expect(left.includes(spelled)).toBe(dialect === "postgresql");
      expect(await takesARepeat(dialect, url)).toBe(dialect !== "postgresql");
    }, 120_000);

    it("names, in the file, the dry run and the run, the index that goes and what changes for its column; a second run changes nothing", async () => {
      const { url, after, file, said } = await pendingOn(
        dialect,
        makes(dialect, code)
      );
      const words = `drops the unique index ${LEFTOVER} on ${TABLE} (code), which Nextly did not name. Values in ${TABLE}.code will no longer have to be unique`;
      expect(said).toContain(words);
      const content = readFileSync(sqlOf(file), "utf-8");
      expect(content).toContain(`-- Also ${words}.`);
      expect(
        (
          JSON.parse(readFileSync(snapshotOf(file), "utf-8")) as {
            leftoverUniqueDrops?: unknown;
          }
        ).leftoverUniqueDrops
      ).toEqual([{ table: TABLE, index: LEFTOVER, column: "code" }]);
      expect((await migrate(after, { dryRun: true })).said).toContain(words);

      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(false);
      expect(ran.said).toContain(words);
      const stood = await indexesOf(dialect, url);
      expect(Object.keys(stood)).not.toContain(LEFTOVER);
      expect(await takesARepeat(dialect, url)).toBe(true);

      const again = await migrate(after);
      expect(again.refused, again.said).toBe(false);
      expect(again.said).not.toContain(words);
      expect(await indexesOf(dialect, url)).toEqual(stood);
    }, 120_000);

    it("is needed by a foreign key pointing at the column: refused before the file starts, on every database", async () => {
      const own = `uq_${TABLE}_code`;
      const { url, after } = await pendingOn(
        dialect,
        // PostgreSQL ties the key to the first unique index it finds, so the older one stands alone
        // while the key is made.
        ...(dialect === "postgresql"
          ? [`ALTER TABLE "${TABLE}" DROP CONSTRAINT IF EXISTS "${own}"`]
          : []),
        ...(dialect === "postgresql" ? [`DROP INDEX IF EXISTS "${own}"`] : []),
        makes(dialect, code),
        `CREATE TABLE ${q(dialect, NOTES)} (${code} varchar(64), CONSTRAINT lu_notes_fk FOREIGN KEY (${code}) REFERENCES ${q(dialect, TABLE)} (${code}))`,
        ...(dialect === "postgresql"
          ? [makes(dialect, code, { name: own })]
          : [])
      );
      const stood = await indexesOf(dialect, url);
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(true);
      expect(ran.said).toContain(NOTES);
      expect(ran.said).toContain("no migration file ran");
      expect(await indexesOf(dialect, url)).toEqual(stood);
    }, 120_000);

    it("stands beside a foreign key over that column and another: dropped, as an index on both serves the key", async () => {
      const pair = `${code}, ${other}`;
      const { url, after } = await pendingOn(
        dialect,
        makes(dialect, pair, { name: "lu_pair" }),
        makes(dialect, code),
        `CREATE TABLE ${q(dialect, NOTES)} (${code} varchar(64), ${other} varchar(64), CONSTRAINT lu_notes_fk FOREIGN KEY (${pair}) REFERENCES ${q(dialect, TABLE)} (${pair}))`
      );
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(false);
      const left = Object.keys(await indexesOf(dialect, url));
      expect(left).not.toContain(LEFTOVER);
      expect(left).toContain("lu_pair");
      // The key still works: a row it allows goes in, one it does not is refused.
      expect(await takesARepeat(dialect, url)).toBe(true);
      const note = (by: string) =>
        on(
          dialect,
          url,
          ...(dialect === "sqlite" ? ["PRAGMA foreign_keys = ON"] : []),
          `UPDATE ${q(dialect, TABLE)} SET ${other} = 'ann' WHERE ${q(dialect, "id")} = 'r1'`,
          `INSERT INTO ${q(dialect, NOTES)} (${pair}) SELECT ${code}, '${by}' FROM ${q(dialect, TABLE)} WHERE ${q(dialect, "id")} = 'r1'`
        );
      await expect(note("ann")).resolves.toBeDefined();
      await expect(note("bob")).rejects.toThrow();
    }, 120_000);

    // SQLite adds no foreign key to a table that stands, and asks for no index on that side of one.
    if (dialect !== "sqlite") {
      it("stands on a column that is itself a foreign key: dropped, but on MySQL only where another index serves the key", async () => {
        const { url, after } = await pendingOn(
          dialect,
          `CREATE TABLE ${q(dialect, NOTES)} (${code} varchar(64) PRIMARY KEY)`,
          makes(dialect, code),
          `ALTER TABLE ${q(dialect, TABLE)} ADD CONSTRAINT lu_posts_fk FOREIGN KEY (${code}) REFERENCES ${q(dialect, NOTES)} (${code})`
        );
        const ran = await migrate(after);
        if (dialect === "mysql") {
          expect(ran.refused, ran.said).toBe(true);
          expect(ran.said).toContain("lu_posts_fk");
          expect(ran.said).toContain("no migration file ran");
          await on(
            dialect,
            url,
            makes(dialect, code, { name: "lu_plain", unique: false })
          );
          const served = await migrate(after);
          expect(served.refused, served.said).toBe(false);
        } else {
          expect(ran.refused, ran.said).toBe(false);
        }
        expect(Object.keys(await indexesOf(dialect, url))).not.toContain(
          LEFTOVER
        );
      }, 120_000);
    }

    if (dialect === "mysql") {
      it("serves a foreign key the file's own plain index takes over: dropped, as the file makes that index first", async () => {
        const { url, after } = await pendingTo(
          dialect,
          configWith(false, true),
          [
            `CREATE TABLE ${q(dialect, NOTES)} (${code} varchar(64) PRIMARY KEY)`,
            makes(dialect, code),
            `ALTER TABLE ${q(dialect, TABLE)} ADD CONSTRAINT lu_posts_fk FOREIGN KEY (${code}) REFERENCES ${q(dialect, NOTES)} (${code})`,
          ]
        );
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(false);
        const left = Object.entries(await indexesOf(dialect, url));
        expect(left.filter(([, over]) => over === "code")).toEqual([
          [`idx_${TABLE}_code`, "code"],
        ]);
      }, 120_000);
    }

    it("has its drop taken out of the file by hand: the file runs, the index stays, and nothing is said of dropping it", async () => {
      const { url, after, file } = await pendingOn(
        dialect,
        makes(dialect, code)
      );
      takeOutDrop(dialect, file, LEFTOVER);

      const dry = await migrate(after, { dryRun: true });
      expect(dry.said).not.toContain("drops the unique index");
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(false);
      expect(ran.said).not.toContain(LEFTOVER);
      const left = Object.keys(await indexesOf(dialect, url));
      expect(left).toContain(LEFTOVER);
      expect(left).not.toContain(`uq_${TABLE}_code`);
      expect(await takesARepeat(dialect, url)).toBe(false);
    }, 120_000);

    it("has the column's own name, in a file that also indexes the column: its drop taken out, the file runs and the index stays", async () => {
      const { url, after, file } = await pendingTo(
        dialect,
        configWith(false, true),
        [makes(dialect, code, { name: "code" })],
        { name: "code" }
      );
      takeOutDrop(dialect, file, "code");
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(false);
      expect(ran.said).not.toContain("drops the unique index");
      expect(Object.keys(await indexesOf(dialect, url))).toEqual(
        expect.arrayContaining(["code", `idx_${TABLE}_code`])
      );
      expect(await takesARepeat(dialect, url)).toBe(false);
    }, 120_000);

    if (dialect === "sqlite") {
      it("is not the only index a person may drop: their own DROP INDEX in a generated file runs", async () => {
        const mine = "old_search_idx";
        const { url, after, file } = await pendingTo(
          dialect,
          configWith(false),
          [makes(dialect, other, { name: mine, unique: false })],
          { name: undefined }
        );
        writeFileSync(
          sqlOf(file),
          readFileSync(sqlOf(file), "utf-8").replace(
            "\n-- DOWN",
            `\nDROP INDEX IF EXISTS "${mine}";\n\n-- DOWN`
          )
        );
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(false);
        expect(Object.keys(await indexesOf(dialect, url))).not.toContain(mine);
        expect(await takesARepeat(dialect, url)).toBe(true);
      }, 120_000);
    }

    it("has its drop rewritten by hand: still looked up", async () => {
      const { url, after, file } = await pendingOn(
        dialect,
        makes(dialect, other)
      );
      const rewritten =
        dialect === "mysql"
          ? `DROP INDEX ${LEFTOVER} ON ${TABLE};`
          : `drop index ${LEFTOVER};`;
      const content = readFileSync(sqlOf(file), "utf-8");
      const [up, down] = content.split("-- DOWN");
      const own = up.slice(0, up.lastIndexOf(LEFTOVER));
      const start =
        dialect === "mysql"
          ? own.lastIndexOf("SET @nextly_ddl")
          : own.lastIndexOf("\n\n");
      writeFileSync(
        sqlOf(file),
        `${up.slice(0, start)}\n\n${rewritten}\n\n-- DOWN${down}`
      );
      const stood = await indexesOf(dialect, url);
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(true);
      expect(ran.said).toContain("(created_by)");
      expect(await indexesOf(dialect, url)).toEqual(stood);
    }, 120_000);

    if (dialect === "postgresql") {
      it("differs in case alone from the table: another table on PostgreSQL", async () => {
        const capitals = `CREATE TABLE "${TABLE.toUpperCase()}" ("code" varchar(64))`;
        const onTable = await pendingOn(
          dialect,
          capitals,
          makes(dialect, code, { table: TABLE.toUpperCase() })
        );
        const table = await migrate(onTable.after);
        expect(table.refused, table.said).toBe(true);
        expect(table.said).toContain(`${TABLE.toUpperCase()} (code)`);
      }, 120_000);

      it("differs in case alone from the column: another column on PostgreSQL", async () => {
        const { url, after } = await pendingOn(
          dialect,
          `ALTER TABLE "${TABLE}" ADD COLUMN "Code" varchar(64)`,
          makes(dialect, `"Code"`)
        );
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(true);
        expect(ran.said).toContain(`${TABLE} (Code)`);
        expect(Object.keys(await indexesOf(dialect, url))).toContain(LEFTOVER);
      }, 120_000);

      it("differs in case alone from Nextly's own index: looked up in a file written before too", async () => {
        const legacy = `uq_${TABLE}_code`.toUpperCase();
        const { url, after, file } = await pendingTo(
          dialect,
          configWith(false),
          [makes(dialect, other, { name: legacy })],
          { name: legacy }
        );
        asWrittenBefore(file);
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(true);
        expect(ran.said).toContain("(created_by)");
        expect(Object.keys(await indexesOf(dialect, url))).toContain(legacy);
      }, 120_000);
    }

    it("is the right index on a table whose own name has capitals", async () => {
      const table = "dc_LU_Posts_Cap";
      const { url, after } = await pendingTo(
        dialect,
        configWith(false, false, table),
        [makes(dialect, code, { table })],
        { before: configWith(true, false, table), table }
      );
      const stood = await standsAt(dialect, url, table);
      const ran = await migrate(after);
      if (dialect === "postgresql") {
        // The schema guard refuses ALTER TABLE on a table whose stored name has capitals on
        // PostgreSQL.
        expect(ran.refused, ran.said).toBe(true);
        expect(ran.said).toContain("(MIGRATION_SQL_UNCHECKABLE)");
        expect(await standsAt(dialect, url, table)).toEqual(stood);
        return;
      }
      expect(ran.refused, ran.said).toBe(false);
      expect(ran.said).toContain("will no longer have to be unique");
      expect(Object.keys(await indexesOf(dialect, url, table))).not.toContain(
        LEFTOVER
      );
    }, 120_000);

    it("changes hands after the run looked: the drop is looked at again just before it", async () => {
      const { url, after, file } = await pendingOn(
        dialect,
        makes(dialect, code)
      );
      // An earlier pending file, written by hand, gives the name to another column's index.
      const drop =
        dialect === "mysql"
          ? `DROP INDEX \`${LEFTOVER}\` ON \`${TABLE}\``
          : `DROP INDEX "${LEFTOVER}"`;
      writeFileSync(
        sqlOf(file.replace(/code_not_unique\.sql$/, "a_swap.sql")),
        `-- UP\n${drop};\n\n${makes(dialect, other)};\n\n-- DOWN\nSELECT 1;\n`
      );
      expect(files()[1]).toContain("a_swap");
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(true);
      expect(ran.said).toContain("(created_by)");
      expect(ran.said).toContain("at statement");
      expect(ran.said).toContain(
        dialect === "mysql" ? "stay applied" : "the file was rolled back"
      );
      const left = await indexesOf(dialect, url);
      expect(left[LEFTOVER]).toContain("created_by");
      // Undone with the file where the database can; MySQL keeps what ran before it.
      expect(Object.keys(left).includes(`uq_${TABLE}_code`)).toBe(
        dialect !== "mysql"
      );
    }, 120_000);

    describe("a file written before its snapshot recorded the drop", () => {
      it("runs where the index is the one it was written for, and names it", async () => {
        const right = await pendingOn(dialect, makes(dialect, code));
        asWrittenBefore(right.file);
        const ran = await migrate(right.after);
        expect(ran.refused, ran.said).toBe(false);
        expect(ran.said).toContain("will no longer have to be unique");
        expect(await takesARepeat(dialect, right.url)).toBe(true);
      }, 120_000);

      it("is refused where the name is on another column, with nothing changed", async () => {
        const { url, after, file } = await pendingOn(
          dialect,
          makes(dialect, other)
        );
        asWrittenBefore(file);
        const stood = await indexesOf(dialect, url);
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(true);
        expect(ran.said).toContain("(created_by)");
        expect(await indexesOf(dialect, url)).toEqual(stood);
      }, 120_000);

      it("is refused, edited, where anything has the name, and says what to check; it runs once nothing has", async () => {
        const { url, after, file } = await pendingOn(
          dialect,
          makes(dialect, code)
        );
        asWrittenBefore(file);
        edit(file);
        const ran = await migrate(after);
        expect(ran.refused, ran.said).toBe(true);
        expect(ran.said).toContain("does not say for certain");
        expect(ran.said).toContain("drop it by hand");
        await on(
          dialect,
          url,
          dialect === "mysql"
            ? `DROP INDEX \`${LEFTOVER}\` ON \`${TABLE}\``
            : `DROP INDEX "${LEFTOVER}"`
        );
        const cleared = await migrate(after);
        expect(cleared.refused, cleared.said).toBe(false);
        expect(await takesARepeat(dialect, url)).toBe(true);
      }, 120_000);
    });

    it("is judged by the record in an edited file too", async () => {
      const { url, after, file } = await pendingOn(
        dialect,
        makes(dialect, other)
      );
      edit(file);
      const ran = await migrate(after);
      expect(ran.refused, ran.said).toBe(true);
      expect((await indexesOf(dialect, url))[LEFTOVER]).toContain("created_by");
      await on(
        dialect,
        url,
        dialect === "mysql"
          ? `DROP INDEX \`${LEFTOVER}\` ON \`${TABLE}\``
          : `DROP INDEX "${LEFTOVER}"`,
        makes(dialect, code)
      );
      const right = await migrate(after);
      expect(right.refused, right.said).toBe(false);
      expect(await takesARepeat(dialect, url)).toBe(true);
    }, 120_000);
  }
);
