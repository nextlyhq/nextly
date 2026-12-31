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
import {
  defineCollection,
  defineConfig,
  defineFieldGroup,
  fieldGroup,
  number,
  relationship,
  text,
} from "../../../config";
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
// Linked to the notes many to many, so it owns a table of links besides its own.
const LINKS = "mcr-links";
const LINKS_TABLE = "dc_mcr_links";
const LINKED_TABLE = "mcr_linked_notes";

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
 * `--accept-data-loss=<consent>` and `options` when given, over `config`, at
 * the next millisecond of 2026-11-12 12:00:00 UTC: the code it exited with
 * (none when it wrote its files), and what it said, one entry per call.
 */
async function migrateCreate(
  config: unknown,
  name: string,
  consent?: string,
  options: { acceptRenames?: boolean } = {}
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
        ...options,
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
/** `mcr-docs` with a price kept per language, or shared by every language. */
const priced = (translated: boolean) =>
  defineCollection({
    slug: DOCS,
    fields: [
      text({ name: "title" }),
      number({ name: "price", localized: translated }),
    ],
  });
/** `mcr-links`, each entry linked to many notes through a table of its own. */
const links = () =>
  defineCollection({
    slug: LINKS,
    fields: [
      number({ name: "rank" }),
      relationship({
        name: "related",
        relationTo: NOTES,
        options: {
          relationType: "manyToMany",
          target: NOTES,
          junctionTable: LINKED_TABLE,
        },
      } as never),
    ],
  });
/** `mcr-docs` with a translated relation to one note, or to many. */
const referring = (hasMany: boolean) =>
  defineCollection({
    slug: DOCS,
    fields: [
      text({ name: "title" }),
      relationship({
        name: "source",
        relationTo: NOTES,
        hasMany,
        localized: true,
      } as never),
    ],
  });
/** `mcr-notes` holding the field group `mcr_seo` under `name`. */
const notesWithGroup = (name: string) =>
  defineCollection({
    slug: NOTES,
    fields: [
      number({ name: "rank" }),
      fieldGroup({ name, component: "mcr_seo" }),
    ],
  });
const seoGroup = () =>
  defineFieldGroup({ slug: "mcr_seo", fields: [number({ name: "weight" })] });
const configOf = (collections: unknown[], fieldGroups: unknown[] = []) =>
  defineConfig({
    collections,
    fieldGroups,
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

    // No snapshot records a translations table, so the table changes a run plans never name its
    // drop: the file holds it all the same, and the report says so.
    it("a removed translated entity: its translations table's drop is listed under it", async () => {
      expect(
        (await migrateCreate(configOf([docs(), notes(true)]), "create")).code
      ).toBeUndefined();

      const removed = await migrateCreate(
        configOf([notes(true)]),
        "remove",
        DOCS_TABLE
      );
      expect(removed.code, removed.said.join("\n")).toBeUndefined();
      expect(reportOf(removed.said)).toBe(
        [
          "Wrote 2 files:",
          "  migrations/20261112_120000_002_remove.sql",
          `    ${DOCS} (collection)`,
          `      - drop_table ${DOCS_TABLE}`,
          `      - drop_table ${DOCS_TABLE}_locales`,
          `      ~ settings ${DOCS}: removed`,
          "  migrations/meta/20261112_120000_002_remove.snapshot.json",
        ].join("\n")
      );
    });

    it("a removed entity with a many-to-many relation: the drop of its links is listed under it", async () => {
      expect(
        (await migrateCreate(configOf([links(), notes(true)]), "create")).code
      ).toBeUndefined();

      const removed = await migrateCreate(
        configOf([notes(true)]),
        "remove",
        LINKS_TABLE
      );
      expect(removed.code, removed.said.join("\n")).toBeUndefined();
      expect(reportOf(removed.said)).toBe(
        [
          "Wrote 2 files:",
          "  migrations/20261112_120000_002_remove.sql",
          `    ${LINKS} (collection)`,
          `      - drop_table ${LINKS_TABLE}`,
          // Dropped where it stands: every collection keeps its text per language, so the file
          // cannot rule a translations table out.
          `      - drop_table ${LINKS_TABLE}_locales`,
          `      - drop_table ${LINKED_TABLE}`,
          `      ~ settings ${LINKS}: removed`,
          "  migrations/meta/20261112_120000_002_remove.snapshot.json",
        ].join("\n")
      );
    });

    // A field group's rows are keyed by the field's name in the group's own table, so a rename
    // changes no column: the file re-keys the rows.
    it("a renamed field group: the rows the file moves to the new name are listed", async () => {
      expect(
        (
          await migrateCreate(
            configOf([notesWithGroup("seo")], [seoGroup()]),
            "create"
          )
        ).code
      ).toBeUndefined();

      const renamed = await migrateCreate(
        configOf([notesWithGroup("search")], [seoGroup()]),
        "rename",
        undefined,
        { acceptRenames: true }
      );
      expect(renamed.code, renamed.said.join("\n")).toBeUndefined();
      expect(reportOf(renamed.said)).toBe(
        [
          "Wrote 2 files:",
          "  migrations/20261112_120000_002_rename.sql",
          `    ${NOTES} (collection)`,
          `      ~ values of ${NOTES_TABLE}.seo: renamed to search; its rows in fg_mcr_seo move to the new name`,
          `      ~ settings ${NOTES}: fields.search (added), fields.seo (removed)`,
          "  migrations/meta/20261112_120000_002_rename.snapshot.json",
        ].join("\n")
      );
    });

    // A translated relation's values are on the translations table, which no snapshot records, so
    // the file converts them with statements the planned table changes do not name.
    it("a translated relation that becomes many: the conversion on the translations table is listed", async () => {
      expect(
        (
          await migrateCreate(
            configOf([referring(false), notes(true)]),
            "create"
          )
        ).code
      ).toBeUndefined();

      const switched = await migrateCreate(
        configOf([referring(true), notes(true)]),
        "many",
        "true"
      );
      expect(switched.code, switched.said.join("\n")).toBeUndefined();
      const types = {
        sqlite: "text -> text",
        postgresql: "text -> jsonb",
        mysql: "varchar(36) -> json",
      }[dialect];
      expect(reportOf(switched.said)).toBe(
        [
          "Wrote 2 files:",
          "  migrations/20261112_120000_002_many.sql",
          `    ${DOCS} (collection)`,
          `      ~ change_column_type ${DOCS_TABLE}_locales.source (${types})`,
          `      ~ settings ${DOCS}: fields.source.hasMany`,
          "  migrations/meta/20261112_120000_002_many.snapshot.json",
        ].join("\n")
      );
    });

    // A field that stops being translated archives its other languages in a file that runs before
    // the migration, and drops its translated column in one that runs after: the files are listed
    // as they run, each with what it drops.
    it("a field leaving translation: the files are listed in the order they run, with the column dropped", async () => {
      expect(
        (await migrateCreate(configOf([priced(true), notes(true)]), "create"))
          .code
      ).toBeUndefined();
      const before = filesOnDisk();

      const shared = await migrateCreate(
        configOf([priced(false), notes(true)]),
        "share",
        "true"
      );
      expect(shared.code, shared.said.join("\n")).toBeUndefined();
      const report = reportOf(shared.said);
      expect(report).toBe(
        [
          "Wrote 4 files:",
          "  migrations/20261112_120000_001_archive_localization_mcr_docs.sql",
          `    ${DOCS} (collection)`,
          `      ~ fields leaving translation ${DOCS_TABLE}`,
          "  migrations/20261112_120000_002_share.sql",
          `    ${DOCS} (collection)`,
          `      + add_column ${DOCS_TABLE}.price (${{ sqlite: "integer", postgresql: "int4", mysql: "int" }[dialect]})`,
          `      ~ settings ${DOCS}: fields.price.localized`,
          "  migrations/meta/20261112_120000_002_share.snapshot.json",
          "  migrations/20261112_120000_003_shared_localization_mcr_docs.sql",
          `    ${DOCS} (collection)`,
          `      ~ fields leaving translation ${DOCS_TABLE}`,
          `      - drop_column ${DOCS_TABLE}_locales.price (price stops being translated in ${DOCS}; its other languages are kept in the archive)`,
        ].join("\n")
      );
      expect(filesListed(report)).toEqual(
        filesOnDisk().filter(path => !before.includes(path))
      );
    });
  }
);
