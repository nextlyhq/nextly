/**
 * What `nextly migrate:create` reports once it has written its files, on every
 * configured dialect: every file it wrote, by its path from the project,
 * and under each migration the entities it captures with what changed in
 * each, in the words every report of pending changes uses
 * (`pendingChangeLines`). A deletion and a settings-only change are listed
 * like any other change.
 *
 * The expected reports are written out rather than built by the code that
 * builds them, so a report that drops or misplaces a line cannot agree with
 * itself; and the files it names are compared with the files on disk, so a
 * file written but not listed, or listed but not written, is caught. The
 * first migration is then applied, so the files listed are the ones that run.
 *
 * On per-language storage, as every installation keeps its translated fields: the
 * translated collection's per-language table is a file of its own beside the migration.
 *
 * The commands are driven themselves (`runMigrateCreate`, `runMigrate`)
 * against a project directory and a database of the test's own, as
 * `migrate-create-lists-deletions.integration.test.ts` drives them.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineConfig, number, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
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

perLanguageStorageSuite();

/** The config the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
}));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

// This file's own tables: `mcr-docs` is translated, `mcr-notes` is not (it
// declares no text). The hyphens are on purpose: the files are named in
// underscores whatever the slug.
const DOCS = "mcr-docs";
const NOTES = "mcr-notes";
const DOCS_TABLE = "dc_mcr_docs";
const NOTES_TABLE = "dc_mcr_notes";

let dir: string;
let instance: TestNextly | undefined;
let previousDialect: string | undefined;
let previousUrl: string | undefined;
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-create-report-"));
  mkdirSync(join(dir, "migrations"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
  clock = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(async () => {
  vi.useRealTimers();
  await instance?.destroy();
  instance = undefined;
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A booted instance the commands reach through `DATABASE_URL`. SQLite runs on
 * a file in the test's directory, since an in-memory database is unreachable
 * from the commands' connection.
 */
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

/** A command's context, with everything it says captured, one entry per call. */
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

/**
 * `nextly migrate:create <name> --non-interactive`, with
 * `--accept-data-loss=<consent>` when given, over `config`, at the next
 * millisecond of 2026-11-12 12:00:00 UTC: the code it exited with (none when
 * it wrote its files), and what it said, one entry per call.
 */
async function migrateCreate(
  config: unknown,
  name: string,
  consent?: string
): Promise<{ code: number | undefined; said: string[] }> {
  loaded.config = config;
  clock += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 12, 12, 0, 0, clock)));
  const { context, said } = command();
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  setNonInteractive(true);
  try {
    await runMigrateCreate(
      name,
      {
        cwd: dir,
        ...(consent === undefined ? {} : { acceptDataLoss: consent }),
      },
      context
    );
    return { code: undefined, said };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said };
    said.push(formatCliError(toCliError(error)));
    return { code: -1, said };
  } finally {
    setNonInteractive(false);
    exit.mockRestore();
  }
}

/** `nextly migrate --non-interactive` over `config`; whether it was refused. */
async function migrate(
  config: unknown
): Promise<{ refused: boolean; said: string }> {
  loaded.config = config;
  const { context, said } = command();
  setNonInteractive(true);
  try {
    await runMigrate({ cwd: dir, throwOnFailure: true }, context);
    return { refused: false, said: said.join("\n") };
  } catch (error) {
    said.push(formatCliError(toCliError(error)));
    return { refused: true, said: said.join("\n") };
  } finally {
    setNonInteractive(false);
  }
}

/** Every file under the migrations folder, by its path from the project. */
function filesOnDisk(): string[] {
  const files: string[] = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(relative(dir, path));
    }
  };
  walk(join(dir, "migrations"));
  return files.sort();
}

/** The report a run ends with: the one message that starts by counting the files it wrote. */
function reportOf(said: readonly string[]): string {
  const reports = said.filter(message => /^Wrote \d+ files?:/.test(message));
  expect(reports, said.join("\n")).toHaveLength(1);
  return reports[0];
}

/** The files a report lists: its lines naming a path under the migrations folder. */
function filesListed(report: string): string[] {
  return report
    .split("\n")
    .filter(line => /^ {2}migrations\//.test(line))
    .map(line => line.trim())
    .sort();
}

const docs = (description?: string) =>
  defineCollection({
    slug: DOCS,
    ...(description === undefined ? {} : { description }),
    fields: [text({ name: "title" }), number({ name: "price" })],
  });
const notes = (withViews: boolean) =>
  defineCollection({
    slug: NOTES,
    fields: [
      number({ name: "rank" }),
      ...(withViews ? [number({ name: "views" })] : []),
    ],
  });
const configOf = (collections: unknown[]) =>
  defineConfig({
    collections,
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    db: { migrationsDir: "./migrations" },
  } as Parameters<typeof defineConfig>[0]);

describe.each(getConfiguredTestDialects())(
  "migrate:create lists every file it wrote, with what it captures (%s)",
  dialect => {
    beforeEach(async () => {
      instance = await boot(dialect);
    });

    it("a localized collection: every file on disk is listed, with what it captures", async () => {
      const first = configOf([docs(), notes(true)]);
      const created = await migrateCreate(first, "create");
      expect(created.code, created.said.join("\n")).toBeUndefined();

      const report = reportOf(created.said);
      expect(report).toBe(
        [
          "Wrote 3 files:",
          "  migrations/20261112_120000_001_create.sql",
          // A new entity's settings are recorded with its table.
          `    ${DOCS} (collection)`,
          `      + add_table ${DOCS_TABLE}`,
          `      ~ settings ${DOCS}: added`,
          `    ${NOTES} (collection)`,
          `      + add_table ${NOTES_TABLE}`,
          `      ~ settings ${NOTES}: added`,
          "  migrations/meta/20261112_120000_001_create.snapshot.json",
          `  migrations/20261112_120000_002_create_localization_mcr_docs.sql`,
          `    ${DOCS} (collection)`,
          `      ~ translations table ${DOCS_TABLE}`,
        ].join("\n")
      );
      // Every file on disk, and nothing else, by its path from the project.
      expect(filesListed(report)).toEqual(filesOnDisk());
      for (const message of created.said) expect(message).not.toContain(dir);

      // The files listed are the ones that run: the ledger records each
      // listed migration applied, with how long its statements took, which
      // `migrate:status` shows.
      const applied = await migrate(first);
      expect(applied.refused, applied.said).toBe(false);
      const ledger = await new SchemaEventsRepository(
        instance!.adapter.getDrizzle(),
        dialect
      ).listFileApplies();
      const appliedRows = ledger.filter(row => row.status === "applied");
      expect(appliedRows.map(row => row.filename).sort()).toEqual(
        filesListed(report)
          .filter(path => path.endsWith(".sql"))
          .map(path => path.slice("migrations/".length))
      );
      for (const row of appliedRows) {
        expect(row.durationMs, row.filename ?? "").toEqual(expect.any(Number));
        expect(row.durationMs).toBeGreaterThanOrEqual(0);
      }
    });

    it("a deletion and a settings change are listed under their entity", async () => {
      expect(
        (await migrateCreate(configOf([docs(), notes(true)]), "create")).code
      ).toBeUndefined();
      const before = filesOnDisk();

      const edited = await migrateCreate(
        configOf([docs("Reference pages"), notes(false)]),
        "edit",
        `${NOTES_TABLE}.views`
      );
      expect(edited.code, edited.said.join("\n")).toBeUndefined();

      const report = reportOf(edited.said);
      expect(report).toBe(
        [
          "Wrote 2 files:",
          "  migrations/20261112_120000_002_edit.sql",
          `    ${DOCS} (collection)`,
          `      ~ settings ${DOCS}: description`,
          `    ${NOTES} (collection)`,
          `      - drop_column ${NOTES_TABLE}.views`,
          `      ~ settings ${NOTES}: fields.views (removed)`,
          "  migrations/meta/20261112_120000_002_edit.snapshot.json",
        ].join("\n")
      );
      expect(filesListed(report)).toEqual(
        filesOnDisk().filter(path => !before.includes(path))
      );
    });

    it("a settings-only change: its migration is listed with the setting", async () => {
      expect(
        (await migrateCreate(configOf([docs(), notes(true)]), "create")).code
      ).toBeUndefined();
      const before = filesOnDisk();

      const described = await migrateCreate(
        configOf([docs("Reference pages"), notes(true)]),
        "describe"
      );
      expect(described.code, described.said.join("\n")).toBeUndefined();

      const report = reportOf(described.said);
      expect(report).toBe(
        [
          "Wrote 2 files:",
          "  migrations/20261112_120000_002_describe.sql",
          `    ${DOCS} (collection)`,
          `      ~ settings ${DOCS}: description`,
          "  migrations/meta/20261112_120000_002_describe.snapshot.json",
        ].join("\n")
      );
      expect(filesListed(report)).toEqual(
        filesOnDisk().filter(path => !before.includes(path))
      );
    });
  }
);
