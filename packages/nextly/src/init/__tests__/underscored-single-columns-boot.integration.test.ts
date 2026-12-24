/**
 * A start on a database whose code-first Single tables still hold a column an earlier release
 * named with a leading underscore names exactly those columns, and changes nothing.
 *
 * The tables are made the way that database has them: today's table for each Single, built by the
 * push's own builder and created by its DDL emitter, then the one column renamed to the name the
 * earlier release gave it (or a second column added beside it, the state a re-synced table is in),
 * with the shared rename and add-column renderers. A translated field's column is on its
 * translations table, made by the production companion builder, and where the earlier release's
 * underscored column is left on the main table beside it, that is the third finding. Decoys stand
 * beside the three: a field whose name starts in lower case and a Single with no capital-first
 * field, each next to a column with a leading underscore, and a translated field with no leftover
 * column, so a check that matched on the column name, or on translation, alone would name them too.
 *
 * Reached the way a start reaches it, through `ensureFirstRunSetup`'s already-initialized branch,
 * in both the production start's check and the development start's, since each reads the live
 * columns on its own path. On every dialect with a database in this run, because the live read
 * has a branch per dialect, and a wrong branch does not fail loudly: the check is bounded, so a
 * failure becomes a debug line and the warning simply never appears.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  availableDialects,
  buildCurrentCoreSchema,
  type FreshDatabase,
  withFreshDatabase,
} from "../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import {
  companionTableOf,
  deriveCompanionSpec,
} from "../../domains/i18n/migration/derive-companion-spec";
import { buildCompanionCreateOnlySql } from "../../domains/i18n/migration/generate-up";
import { storesPerLanguage } from "../../domains/i18n/per-language-storage";
import {
  countNulls,
  countRows,
} from "../../domains/schema/pipeline/classifier/count-helpers";
import { emitDdl } from "../../domains/schema/pipeline/ddl-emitter";
import { buildDesiredTableFromFields } from "../../domains/schema/pipeline/diff/build-from-fields";
import { introspectLiveSnapshot } from "../../domains/schema/pipeline/diff/introspect-live";
import type { TableSpec } from "../../domains/schema/pipeline/diff/types";
import { generateSQL } from "../../domains/schema/pipeline/sql-templates";
import { resolveSingleTableName } from "../../domains/singles/services/resolve-single-table-name";
import { ensureFirstRunSetup } from "../first-run";
import type { DeclaredSingle } from "../underscored-single-columns";

// Written for per-language storage as every installation runs it (`storage-layout`): a translated
// field's column is on the translations table, as it is on every site.
perLanguageStorageSuite();

// The production start's translated-date check, which runs after this one in the same bound,
// reads the registry through a full adapter (the registry services), which this start's
// stand-in does not build: on PostgreSQL, the one dialect it acts on, it would throw inside the
// bound and turn the whole check into a debug line. It has its own tests; here it does nothing,
// so the bound reports what the underscored-columns check does and nothing else.
vi.mock(
  "../../domains/i18n/runtime/zoned-date-companions",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../domains/i18n/runtime/zoned-date-companions")
    >()),
    convertZonedDateCompanions: vi.fn(async () => []),
  })
);

afterEach(() => {
  vi.unstubAllEnvs();
});

// `SiteTitle` is the column to rename; `tagline` and `HeroText` are decoys (lower case first, and
// translated with no leftover column on this table).
const SITE_SETTINGS: DeclaredSingle = {
  slug: "site-settings",
  fields: [
    { name: "SiteTitle", type: "text", localized: false },
    { name: "tagline", type: "number" },
    { name: "HeroText", type: "text" },
  ],
};
// Both names stand on this table: the conflict.
const BRAND: DeclaredSingle = {
  slug: "brand",
  fields: [{ name: "BrandName", type: "text", localized: false }],
};
// No capital-first field at all.
const HOME: DeclaredSingle = {
  slug: "home",
  fields: [{ name: "headline", type: "text", localized: false }],
};
// `Intro` is translated, so it is read from the translations table, while the main table keeps
// the earlier release's `_intro`: stranded.
const ABOUT: DeclaredSingle = {
  slug: "about",
  fields: [{ name: "Intro", type: "text" }],
};
const SINGLES = [SITE_SETTINGS, BRAND, HOME, ABOUT];

const SITE_TABLE = resolveSingleTableName(SITE_SETTINGS);
const BRAND_TABLE = resolveSingleTableName(BRAND);
const HOME_TABLE = resolveSingleTableName(HOME);
const ABOUT_TABLE = resolveSingleTableName(ABOUT);
const TABLES = [
  SITE_TABLE,
  BRAND_TABLE,
  HOME_TABLE,
  ABOUT_TABLE,
  companionTableOf(SITE_TABLE),
  companionTableOf(ABOUT_TABLE),
];

/** Today's table for `single`, as the push builds and creates it. */
async function createSingleTable(
  fresh: FreshDatabase,
  single: DeclaredSingle
): Promise<TableSpec> {
  const spec = buildDesiredTableFromFields(
    resolveSingleTableName(single),
    (single.fields ?? []) as unknown as Parameters<
      typeof buildDesiredTableFromFields
    >[1],
    fresh.dialect,
    {
      builtBy: "codeFirst",
      hasStatus: single.status === true,
      localized: storesPerLanguage(single),
    }
  );
  for (const statement of emitDdl(
    [{ type: "add_table", table: spec }],
    fresh.dialect
  )) {
    await fresh.exec(statement);
  }
  return spec;
}

function columnOf(spec: TableSpec, name: string): TableSpec["columns"][number] {
  const column = spec.columns.find(c => c.name === name);
  if (column === undefined) {
    throw new Error(`${spec.name} has no column ${name}`);
  }
  return column;
}

/** Rename `from` to `to` with the shared rename renderer. */
async function renameColumn(
  fresh: FreshDatabase,
  spec: TableSpec,
  from: string,
  to: string
): Promise<void> {
  const { type } = columnOf(spec, from);
  await fresh.exec(
    generateSQL(
      {
        type: "rename_column",
        tableName: spec.name,
        fromColumn: from,
        toColumn: to,
        fromType: type,
        toType: type,
      },
      fresh.dialect
    )
  );
}

/** Add `name` beside `like`, of its type and accepting NULL, with the shared emitter. */
async function addColumnLike(
  fresh: FreshDatabase,
  spec: TableSpec,
  like: string,
  name: string
): Promise<void> {
  for (const statement of emitDdl(
    [
      {
        type: "add_column",
        tableName: spec.name,
        column: { ...columnOf(spec, like), name, nullable: true },
      },
    ],
    fresh.dialect
  )) {
    await fresh.exec(statement);
  }
}

/**
 * `single`'s translations table, as the localisation steps create it, where it has a translated
 * field: the spec `deriveCompanionSpec` gives and the companion builder's CREATE TABLE.
 */
async function createTranslationsTable(
  fresh: FreshDatabase,
  single: DeclaredSingle
): Promise<void> {
  const spec = deriveCompanionSpec({
    slug: single.slug,
    dbName: resolveSingleTableName(single),
    fields: (single.fields ?? []) as unknown as Parameters<
      typeof deriveCompanionSpec
    >[0]["fields"],
    dialect: fresh.dialect,
    defaultLocale: "en",
    collectionLocalized: true,
    builtBy: "codeFirst",
  });
  if (spec !== null) await fresh.exec(buildCompanionCreateOnlySql(spec));
}

/** Today's tables for every Single, each with its translations table where it has one. */
async function createTodaysTables(
  fresh: FreshDatabase,
  single: DeclaredSingle
): Promise<TableSpec> {
  const spec = await createSingleTable(fresh, single);
  await createTranslationsTable(fresh, single);
  return spec;
}

/** The tables as a database set up by the earlier release has them, holding one row of values. */
async function createEarlierReleaseTables(fresh: FreshDatabase): Promise<void> {
  const site = await createTodaysTables(fresh, SITE_SETTINGS);
  await renameColumn(fresh, site, "site_title", "_site_title");
  await addColumnLike(fresh, site, "tagline", "_tagline");
  await fresh.exec(
    `INSERT INTO ${SITE_TABLE} (id, title, slug, _site_title) VALUES ('00000000-0000-4000-8000-000000000001', 'Site settings', 'site-settings', 'Old title')`
  );

  const brand = await createTodaysTables(fresh, BRAND);
  await addColumnLike(fresh, brand, "brand_name", "_brand_name");

  const home = await createTodaysTables(fresh, HOME);
  await addColumnLike(fresh, home, "headline", "_headline");

  const about = await createTodaysTables(fresh, ABOUT);
  await addColumnLike(fresh, about, "title", "_intro");
}

/** What a change to the database would move: the tables' shape and the row's stored value. */
async function databaseState(fresh: FreshDatabase) {
  return {
    tables: await introspectLiveSnapshot(fresh.db, fresh.dialect, TABLES),
    rows: await countRows(fresh.db, fresh.dialect, SITE_TABLE),
    emptyTitles: await countNulls(
      fresh.db,
      fresh.dialect,
      SITE_TABLE,
      "_site_title"
    ),
  };
}

async function boot(fresh: FreshDatabase) {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const adapter = {
    dialect: fresh.dialect,
    getDrizzle: () => fresh.db,
    // The probe table exists on this database, so this is the initialized path. A table is
    // present when the catalogue has columns for it.
    tableExists: async (table: string) =>
      (await fresh.columnsOf(table)).length > 0,
    executeQuery: async (statement: string) => fresh.exec(statement),
    // The production start's translated-date check asks the dialect this way, as the real
    // adapter answers it; without it that check throws inside the bound.
    getCapabilities: () => ({ dialect: fresh.dialect }),
  };
  const result = await ensureFirstRunSetup({
    adapter,
    logger,
    // The initialized path never reaches the lock.
    holdSchemaLock: work => work(),
    declaredSingles: SINGLES,
  });
  expect(result).toEqual({ ranSetup: false, reason: "already_initialized" });
  // The check ran to its end: neither bound turned it into a debug line.
  expect(logger.debug).not.toHaveBeenCalledWith(
    expect.stringContaining("Core schema check")
  );
  expect(logger.debug).not.toHaveBeenCalledWith(
    expect.stringContaining("Could not check core schema state")
  );
  return logger;
}

function underscoreWarnings(logger: { warn: ReturnType<typeof vi.fn> }) {
  return logger.warn.mock.calls
    .map(([message]) => String(message))
    .filter(message => message.includes("leading underscore"));
}

/** The lines of a warning that name a Single's table. */
function namedColumns(warning: string | undefined): string[] {
  return (warning ?? "")
    .split("\n")
    .filter(line => line.startsWith("  single_"))
    .map(line => line.trim());
}

describe.each(availableDialects())(
  "a start on Single tables an earlier release named a column of with a leading underscore (%s)",
  dialect => {
    const fresh = (body: (fresh: FreshDatabase) => Promise<void>) =>
      withFreshDatabase(dialect, "nextly_underscored_single", async db => {
        await buildCurrentCoreSchema(db);
        await body(db);
      });

    it.each([
      ["a production start", "test"],
      ["a development start", "development"],
    ])(
      "%s names exactly those columns and changes nothing",
      async (_start, nodeEnv) => {
        vi.stubEnv("NODE_ENV", nodeEnv);
        await fresh(async db => {
          await createEarlierReleaseTables(db);
          const before = await databaseState(db);

          const logger = await boot(db);

          const [warning, ...rest] = underscoreWarnings(logger);
          expect(rest).toEqual([]);
          expect(namedColumns(warning)).toEqual([
            `${SITE_TABLE}._site_title  (field "SiteTitle"; read as site_title)`,
            `${BRAND_TABLE}.brand_name and ${BRAND_TABLE}._brand_name both exist  (field "BrandName"; read as brand_name)`,
            `${ABOUT_TABLE}._intro  (field "Intro"; read from ${companionTableOf(ABOUT_TABLE)}.intro)`,
          ]);
          expect(await databaseState(db)).toEqual(before);
          expect(before.rows).toBe(1);
          expect(before.emptyTitles).toBe(0);
        });
      },
      120_000
    );

    it("stays quiet on tables today's release made", async () => {
      await fresh(async db => {
        for (const single of SINGLES) await createTodaysTables(db, single);

        const logger = await boot(db);

        expect(underscoreWarnings(logger)).toEqual([]);
      });
    }, 120_000);
  }
);
