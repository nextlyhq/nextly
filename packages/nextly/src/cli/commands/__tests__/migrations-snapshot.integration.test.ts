/**
 * `nextly migrations snapshot`, driven through the command line's own program against a project
 * directory and a database of the test's own, on every configured dialect: it records a snapshot
 * that accounts for a hand-written migration once its question is answered with `--yes`, after
 * which the history is verifiable again, and it writes nothing where nothing is to be recorded or
 * nobody could answer it.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineConfig,
  group,
  number,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CORE_OPERATIONS } from "../../../operations/core";
import { _resetEnvCache } from "../../../shared/lib/env";
import { parsedValue } from "../../../shared/lib/json-column-value";
import { toCliError } from "../../errors/from-thrown";
import { formatCliError } from "../../errors/render";
import { createProgram, type CommandContext } from "../../program";
import type { JsonDocument } from "../../render/json-document";
import { createLogger } from "../../utils/logger";
import { runMigrate } from "../migrate";
import { runMigrateCheck } from "../migrate-check";
import { runMigrateCreate } from "../migrate-create";
import { runMigrateDown } from "../migrate-down";

/** The configuration every load answers with, as the project stands now. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

// This file's own table.
const POSTS = "ms_posts";
const POSTS_TABLE = `dc_${POSTS}`;

/** The project with `fields` on its one collection, beside its title. */
const postsWith = (fields: string[]) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: POSTS,
        fields: [
          text({ name: "title" }),
          // Kept on the collection's own table, where the hand-written migrations add them: a
          // translatable field's column is its translations table's.
          ...fields.map(name => text({ name, localized: false })),
        ],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  } as Parameters<typeof defineConfig>[0]);
const BASE = postsWith([]);

/** The project with a group per entry of `groups`, each holding its numbers, beside the title. */
const postsGrouped = (groups: Record<string, string[]>) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: POSTS,
        fields: [
          text({ name: "title" }),
          ...Object.entries(groups).map(([name, inside]) =>
            group({ name, fields: inside.map(each => number({ name: each })) })
          ),
        ],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  } as Parameters<typeof defineConfig>[0]);

const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${String(code)}`);
  }
}

let dir: string;
let instance: TestNextly | undefined;
let previousDialect: string | undefined;
let previousUrl: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-migrations-snapshot-"));
  mkdirSync(join(dir, "migrations"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
});

afterEach(async () => {
  await instance?.destroy();
  instance = undefined;
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** A booted instance the commands reach through `DATABASE_URL`; SQLite on a file in the test's directory. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  if (dialect !== "sqlite") return createTestNextly({ dialect });
  const url = `file:${join(dir, "test.db")}`;
  process.env.DB_DIALECT = "sqlite";
  process.env.DATABASE_URL = url;
  _resetEnvCache();
  const adapter = await createAdapter({ type: "sqlite", url } as Parameters<
    typeof createAdapter
  >[0]);
  return createTestNextly({ adapter });
}

/** How a command written as a function ended: refused or not, and all it said. */
async function command(
  config: unknown,
  work: (context: CommandContext) => Promise<void>
): Promise<{ refused: boolean; exit?: number; said: string }> {
  loaded.config = config;
  const said: string[] = [];
  const base = createLogger({ quiet: true });
  const capture = (message: string) => {
    said.push(message);
  };
  const context = {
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
  } as CommandContext;
  try {
    await work(context);
    return { refused: false, said: said.join("\n") };
  } catch (error) {
    const exited = /^exit (\d+)$/.exec((error as Error).message);
    if (exited === null) said.push(formatCliError(toCliError(error)));
    return {
      refused: (error as Error).message !== "exit 0",
      ...(exited === null ? {} : { exit: Number(exited[1]) }),
      said: said.join("\n"),
    };
  }
}

const migrateCreate = (config: unknown, name: string, blank = false) =>
  command(config, context =>
    runMigrateCreate(name, { cwd: dir, ...(blank ? { blank } : {}) }, context)
  );
const migrateCheck = (config: unknown, dialect: TestDialect) =>
  command(config, context => runMigrateCheck({ cwd: dir, dialect }, context));
const migrate = (config: unknown) =>
  command(config, context =>
    runMigrate({ cwd: dir, throwOnFailure: true }, context)
  );

/** `nextly migrations snapshot <args> --json` over `config`, in the test's project: its exit code and document. */
async function snapshot(
  config: unknown,
  args: string[]
): Promise<{ code: number; document: JsonDocument<unknown> }> {
  loaded.config = config;
  const stdout: string[] = [];
  const write = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      stdout.push(String(chunk));
      const done = rest.find(each => typeof each === "function");
      if (typeof done === "function") (done as () => void)();
      return true;
    });
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const program = createProgram({ operations: [...CORE_OPERATIONS] });
  program.exitOverride();
  let code = 0;
  try {
    await program.parseAsync([
      "node",
      "nextly",
      "migrations",
      "snapshot",
      ...args,
      "--json",
      "--cwd",
      dir,
    ]);
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    code = error.code ?? 0;
  } finally {
    write.mockRestore();
    exit.mockRestore();
  }
  return {
    code,
    document: JSON.parse(stdout.join("")) as JsonDocument<unknown>,
  };
}

/** The migration files in the folder, in run order. */
const sqlFiles = () =>
  readdirSync(join(dir, "migrations"))
    .filter(f => f.endsWith(".sql"))
    .sort();

/** The migration whose name ends `_<name>.sql`. */
const fileOf = (name: string) =>
  sqlFiles().find(file => file.endsWith(`_${name}.sql`)) ?? `no ${name}`;

/** A hand-written migration named `name`, as a developer writes one: `migrate:create --blank`, then `up` in its UP section. */
async function handWritten(
  name: string,
  up: string,
  down?: string
): Promise<string> {
  const created = await migrateCreate(BASE, name, true);
  expect(created.refused, created.said).toBe(false);
  const file = fileOf(name);
  const path = join(dir, "migrations", file);
  const content = readFileSync(path, "utf-8");
  const written = content.replace("-- UP\n", `-- UP\n${up}\n`);
  writeFileSync(
    path,
    down === undefined
      ? written
      : written.replace("-- DOWN\n", `-- DOWN\n${down}\n`)
  );
  return file;
}

describe.each(getConfiguredTestDialects())(
  "nextly migrations snapshot (%s)",
  dialect => {
    /** The type a text field's column has on this database. */
    const textType = dialect === "mysql" ? "varchar(255)" : "text";

    beforeEach(async () => {
      setNonInteractive(true);
      vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      vi.spyOn(console, "error").mockImplementation(() => {});
      instance = await boot(dialect);
      const created = await migrateCreate(BASE, "base");
      expect(created.refused, created.said).toBe(false);
      const applied = await migrate(BASE);
      expect(applied.refused, applied.said).toBe(false);
      // A later file is named for a later millisecond.
      await pause(5);
    });

    afterEach(() => {
      setNonInteractive(false);
      vi.restoreAllMocks();
    });

    it("all generated: nothing to record, exit 0", async () => {
      const before = sqlFiles();
      const { code, document } = await snapshot(BASE, []);
      expect(code).toBe(0);
      expect(document.result).toEqual({
        migrations: [],
        differences: [],
        written: null,
      });
      expect(sqlFiles()).toEqual(before);
    }, 120_000);

    it("no terminal, no --yes: nothing written, names the flag", async () => {
      await handWritten(
        "add_summary",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN summary ${textType};`
      );
      const before = sqlFiles();
      const { code, document } = await snapshot(postsWith(["summary"]), []);
      expect(code).toBe(2);
      expect(document.errors[0]?.code).toBe("RUN_CONFIRMATION_REQUIRED");
      expect(document.errors[0]?.next).toContain("--yes");
      expect(sqlFiles()).toEqual(before);
    }, 120_000);

    it("--json --yes: one document, its result holding the migrations named and the snapshot written; the history is verifiable again", async () => {
      const file = await handWritten(
        "add_summary",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN summary ${textType};`
      );
      const handWrittenText = readFileSync(
        join(dir, "migrations", file),
        "utf-8"
      );
      const config = postsWith(["summary"]);

      const { code, document } = await snapshot(config, ["--yes"]);

      expect(code, JSON.stringify(document)).toBe(0);
      const result = document.result as {
        migrations: string[];
        written: { migration: string; snapshot: string } | null;
      };
      expect(result.migrations).toEqual([file]);
      // Named from the project, and there: the record's own two files.
      expect(result.written?.migration).toMatch(
        /^migrations\/\d+_\d+_\d+_record_snapshot\.sql$/
      );
      expect(result.written?.snapshot).toMatch(
        /^migrations\/meta\/\d+_\d+_\d+_record_snapshot\.snapshot\.json$/
      );
      expect(existsSync(join(dir, result.written?.migration ?? ""))).toBe(true);
      expect(existsSync(join(dir, result.written?.snapshot ?? ""))).toBe(true);
      // The hand-written migration is left byte for byte.
      expect(readFileSync(join(dir, "migrations", file), "utf-8")).toBe(
        handWrittenText
      );
      // Verifiable again: the check passes, and create writes nothing.
      const checked = await migrateCheck(config, dialect);
      expect(checked.refused, checked.said).toBe(false);
      const files = sqlFiles();
      const created = await migrateCreate(config, "after");
      expect(created.said).not.toContain("MIGRATION_HISTORY_UNVERIFIABLE");
      expect(sqlFiles()).toEqual(files);
      // The database, at the earlier snapshot, takes the hand-written migration and the record.
      const applied = await migrate(config);
      expect(applied.refused, applied.said).toBe(false);
      expect(applied.said).not.toContain("SCHEMA_DRIFT");
      const live = await introspectLiveSnapshot(
        (instance?.adapter as unknown as DrizzleAdapter).getDrizzle(),
        dialect,
        [POSTS_TABLE]
      );
      expect(live.tables[0]?.columns.map(column => column.name)).toContain(
        "summary"
      );
      // And a second run has nothing left to record.
      const again = await snapshot(config, ["--yes"]);
      expect(again.code).toBe(0);
      expect(
        (again.document.result as { written: unknown }).written
      ).toBeNull();
    }, 120_000);

    // The answer is the developer's word. Where it is not true, here a column of another type than
    // the configuration declares, the database says so when the record is applied.
    it("a yes that is not true of the migration is refused by nextly migrate, naming the column", async () => {
      await handWritten(
        "add_summary",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN summary integer;`
      );
      const config = postsWith(["summary"]);
      const { code, document } = await snapshot(config, ["--yes"]);
      expect(code, JSON.stringify(document)).toBe(0);

      const refused = await migrate(config);
      expect(refused.refused, refused.said).toBe(true);
      expect(refused.said).toContain("(MIGRATION_DRIFT)");
      expect(refused.said).toContain(`${POSTS_TABLE}.summary`);
    }, 120_000);

    // Recorded a second time beside the first record, the check would pass and every database that
    // runs the three files would be refused: the first record's schema is one they no longer make.
    it("a migration edited after it was accounted for is not recorded a second time beside the first record", async () => {
      const file = await handWritten(
        "add_summary",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN summary ${textType};`
      );
      expect((await snapshot(postsWith(["summary"]), ["--yes"])).code).toBe(0);
      const record = fileOf("record_snapshot");
      const path = join(dir, "migrations", file);
      writeFileSync(
        path,
        readFileSync(path, "utf-8").replace(
          "-- UP\n",
          `-- UP\nALTER TABLE ${POSTS_TABLE} ADD COLUMN extra ${textType};\n`
        )
      );

      // The configuration and the newest snapshot agree, and neither holds the added column.
      const checked = await migrateCheck(postsWith(["summary"]), dialect);
      expect(checked.refused, checked.said).toBe(true);

      const both = postsWith(["summary", "extra"]);
      const before = sqlFiles();
      const refused = await snapshot(both, ["--yes"]);
      expect(refused.code).not.toBe(0);
      expect(refused.document.errors[0]?.code).toBe(
        "MIGRATION_HISTORY_UNVERIFIABLE"
      );
      expect(refused.document.errors[0]?.cause).toContain(
        `${file}, edited since ${record}`
      );
      expect(refused.document.errors[0]?.next).toContain(
        `delete \`${record}\``
      );
      expect(sqlFiles()).toEqual(before);

      // As it says, where neither was applied: the record deleted, then recorded again.
      rmSync(join(dir, "migrations", record));
      rmSync(
        join(
          dir,
          "migrations",
          "meta",
          record.replace(/\.sql$/, ".snapshot.json")
        )
      );
      const again = await snapshot(both, ["--yes"]);
      expect(again.code, JSON.stringify(again.document)).toBe(0);
      expect(
        (again.document.result as { migrations: string[] }).migrations
      ).toEqual([file]);
      const passed = await migrateCheck(both, dialect);
      expect(passed.refused, passed.said).toBe(false);
      const applied = await migrate(both);
      expect(applied.refused, applied.said).toBe(false);
    }, 120_000);

    // The record names every branch end, so it would record the merge too, and `nextly migrate`
    // would then run two files that add one column.
    it("branches that both add a column, one with a hand-written migration, are not recorded as merged", async () => {
      // One branch: a generated migration that adds the column, then a hand-written one.
      const first = await migrateCreate(postsWith(["color"]), "color");
      expect(first.refused, first.said).toBe(false);
      await pause(5);
      const index = await handWritten(
        "index_color",
        `CREATE INDEX ms_color ON ${POSTS_TABLE} (title);`
      );
      // The other branch, written from the same migration without them.
      const aside = mkdtempSync(join(tmpdir(), "nextly-branch-aside-"));
      const theirs = [
        fileOf("color"),
        `meta/${fileOf("color").replace(/\.sql$/, ".snapshot.json")}`,
        index,
      ];
      mkdirSync(join(aside, "meta"));
      for (const name of theirs) {
        renameSync(join(dir, "migrations", name), join(aside, name));
      }
      await pause(5);
      const second = await migrateCreate(postsWith(["color"]), "color_too");
      expect(second.refused, second.said).toBe(false);
      for (const name of theirs) {
        renameSync(join(aside, name), join(dir, "migrations", name));
      }
      rmSync(aside, { recursive: true, force: true });
      const before = sqlFiles();
      expect(before).toHaveLength(4);

      const refused = await snapshot(postsWith(["color"]), ["--yes"]);

      expect(refused.code, JSON.stringify(refused.document)).not.toBe(0);
      expect(refused.document.errors[0]?.code).toBe("MIGRATION_HISTORY_FORKED");
      expect(JSON.stringify(refused.document.errors[0])).toContain(
        `${POSTS_TABLE}.color`
      );
      expect(sqlFiles()).toEqual(before);
    }, 120_000);

    // No column tells this merge apart, so it is the fields that are compared, and the hand-written
    // migration on one branch hides neither.
    it("one field two branches move to different groups is refused by migrate:create and by migrations snapshot alike", async () => {
      const start = {
        meta: ["rank", "price"],
        seo: ["depth"],
        extra: ["width"],
      };
      const grouped = await migrateCreate(postsGrouped(start), "groups");
      expect(grouped.refused, grouped.said).toBe(false);
      await pause(5);
      const before = new Set(sqlFiles());
      const toSeo = { ...start, meta: ["rank"], seo: ["depth", "price"] };
      const first = await migrateCreate(postsGrouped(toSeo), "to_seo");
      expect(first.refused, first.said).toBe(false);
      await pause(5);
      await handWritten(
        "index_title",
        `CREATE INDEX ms_slug ON ${POSTS_TABLE} (slug);`
      );
      // The other branch, written from the same migration without them.
      const aside = mkdtempSync(join(tmpdir(), "nextly-branch-aside-"));
      mkdirSync(join(aside, "meta"));
      const theirs = sqlFiles()
        .filter(file => !before.has(file))
        .flatMap(file => [
          file,
          `meta/${file.replace(/\.sql$/, ".snapshot.json")}`,
        ])
        .filter(name => existsSync(join(dir, "migrations", name)));
      for (const name of theirs) {
        renameSync(join(dir, "migrations", name), join(aside, name));
      }
      await pause(5);
      const toExtra = { ...start, meta: ["rank"], extra: ["width", "price"] };
      const second = await migrateCreate(postsGrouped(toExtra), "to_extra");
      expect(second.refused, second.said).toBe(false);
      for (const name of theirs) {
        renameSync(join(aside, name), join(dir, "migrations", name));
      }
      rmSync(aside, { recursive: true, force: true });
      const merged = sqlFiles();

      const created = await migrateCreate(
        postsGrouped(toExtra),
        "record_merge"
      );
      const recorded = await snapshot(postsGrouped(toExtra), ["--yes"]);

      const both = `They both change ${POSTS_TABLE}.meta.price`;
      expect(created.refused, created.said).toBe(true);
      expect(created.said).toContain(both);
      expect(recorded.document.errors[0]?.code).toBe(
        "MIGRATION_HISTORY_FORKED"
      );
      expect(JSON.stringify(recorded.document.errors[0])).toContain(both);
      expect(sqlFiles()).toEqual(merged);
    }, 120_000);

    /** The fields the registry holds of the posts. */
    const registered = async () => {
      const [row] = await instance!.adapter.executeQuery<{ fields: unknown }>(
        `SELECT fields FROM dynamic_collections WHERE slug = '${POSTS}'`
      );
      return (parsedValue(row.fields) as { name: string }[]).map(
        each => each.name
      );
    };
    /** `nextly migrate:down`, `step` migrations back, which must succeed. */
    const back = async (config: unknown, step = 1) => {
      const ended = await command(config, context =>
        runMigrateDown({ cwd: dir, step, acceptDataLoss: true }, context)
      );
      expect(ended.refused, ended.said).toBe(false);
    };
    const addedByHand = (column: string) =>
      handWritten(
        `add_${column}`,
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN ${column} ${textType};`,
        `ALTER TABLE ${POSTS_TABLE} DROP COLUMN ${column};`
      );

    it("rolled back alone, the record leaves registered what the hand-written migration made; that one rolled back takes it away", async () => {
      const file = await addedByHand("summary");
      const config = postsWith(["summary"]);
      const recorded = await snapshot(config, ["--yes"]);
      expect(recorded.code, JSON.stringify(recorded.document)).toBe(0);
      const applied = await migrate(config);
      expect(applied.refused, applied.said).toBe(false);
      expect(await registered()).toContain("summary");

      await back(config);
      // The hand-written migration is still applied, and its column is there.
      expect(await registered()).toContain("summary");

      await back(config);
      expect(await registered()).not.toContain("summary");

      const again = await migrate(config);
      expect(again.refused, again.said).toBe(false);
      expect(again.said).toContain(file);
      expect(await registered()).toContain("summary");
    }, 120_000);

    it("registers no field without its column once one of two hand-written migrations of a record is rolled back", async () => {
      await addedByHand("summary");
      await pause(5);
      await addedByHand("subtitle");
      const config = postsWith(["summary", "subtitle"]);
      const recorded = await snapshot(config, ["--yes"]);
      expect(recorded.code, JSON.stringify(recorded.document)).toBe(0);
      const applied = await migrate(config);
      expect(applied.refused, applied.said).toBe(false);
      expect(await registered()).toEqual(
        expect.arrayContaining(["summary", "subtitle"])
      );

      await back(config, 2);

      // The record and the second of them are gone; the first one's column stays, unregistered.
      const { tables } = await introspectLiveSnapshot(
        instance!.adapter.getDrizzle(),
        dialect,
        [POSTS_TABLE]
      );
      const columns = tables[0].columns.map(column => column.name);
      expect(columns).toContain("summary");
      expect(columns).not.toContain("subtitle");
      // Every field registered can be read: the title is in the translations table, the others here.
      const read = (await registered()).filter(name => name !== "title");
      await expect(
        instance!.adapter.executeQuery(
          `SELECT ${read.join(", ")} FROM ${POSTS_TABLE}`
        )
      ).resolves.toEqual([]);
    }, 120_000);

    it("records with no DATABASE_URL set", async () => {
      const file = await handWritten(
        "add_summary",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN summary ${textType};`
      );
      delete process.env.DATABASE_URL;
      _resetEnvCache();
      const { code, document } = await snapshot(postsWith(["summary"]), [
        "--yes",
      ]);
      expect(code, JSON.stringify(document)).toBe(0);
      expect((document.result as { migrations: string[] }).migrations).toEqual([
        file,
      ]);
    }, 120_000);
  }
);
