/**
 * A translated collection, Single or field group deleted in the Schema
 * Builder is deleted on a deployed database by `nextly migrate`, as the
 * Builder deleted it in development: its tables, its translations table among
 * them, under the data-loss consent that names its table, which lists the
 * translations table with its rows beside it. `migrate:down` of the delete
 * brings the table back with an empty translations table, and its definition
 * with it.
 *
 * Two databases, each the commands reach through `DATABASE_URL` as an app's
 * would: the Builder's, where the entity is created and deleted in
 * development and each save writes its migration, and the deployed one, where
 * `nextly migrate` applies the create, an entry is written, and then
 * `nextly migrate` applies the delete with the data-loss consent.
 *
 * And the same for a translated code-first collection removed from the
 * config: `migrate:create` writes the drop of its translations table.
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

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../../__tests__/helpers/fresh-database";
import { asItsOwnProcess } from "../../../../cli/commands/__tests__/helpers/as-its-own-process";
import { runMigrate } from "../../../../cli/commands/migrate";
import { runMigrateCreate } from "../../../../cli/commands/migrate-create";
import { runMigrateDown } from "../../../../cli/commands/migrate-down";
import type { CommandContext } from "../../../../cli/program";
import type { AcceptDataLossOption } from "../../../../cli/utils/data-loss-consent";
import { createLogger } from "../../../../cli/utils/logger";
import {
  defineCollection,
  defineConfig,
  fieldGroup,
  text,
} from "../../../../config";
import { createAdapter } from "../../../../database/factory";
import { clearServices, shutdownServices } from "../../../../di/register";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../../dispatcher/handlers/single-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { clearRegistryRowCache } from "../../../dynamic-collections/services/collection-row-cache";
import { ensureI18nArchive } from "../../../i18n/migration/ensure-archive";
import type { SingleEntryService } from "../../../singles/services/single-entry-service";
import { resolveSingleTableName } from "../../../singles/services/resolve-single-table-name";
import {
  eachSite,
  seedSite,
} from "../../../field-groups/__tests__/helpers/both-sites";
import { resolveRegistryTableName } from "../../../field-groups/storage/resolve-storage-names";
import {
  type FieldGroupNaming,
  fieldGroupTableNameFor,
} from "../../../field-groups/services/field-group-storage-names";
import { setNonInteractive } from "../can-prompt";

/** The configuration the commands load. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

/**
 * Two switches over the removal of a deleted entity's leftovers, both off
 * unless a case arms them: `earlier` runs a delete as a release before the
 * removal existed did, removing none; `stop` fails the translation rows'
 * removal once, after the field-group values are removed in the same
 * transaction, as a run stopped there would.
 */
const leftovers = vi.hoisted(() => ({
  earlier: false,
  stop: false,
  labelling: false,
  /** A collection whose registry row the next registry write leaves unwritten, as a row that failed. */
  unwritten: undefined as string | undefined,
  /** Loses the schema lock once, in the translation rows' removal, as a run whose lease lapsed. */
  lockLost: false,
}));
// `unwritten` writes every registry row the newest applied snapshot records but that collection's,
// once: the rest of the write, the removal of dropped entities' rows included, is as it was.
vi.mock("../registry-writer", async importOriginal => {
  const actual = await importOriginal<typeof import("../registry-writer")>();
  return {
    ...actual,
    writeRegistryFromSource: (
      ...args: Parameters<typeof actual.writeRegistryFromSource>
    ) => {
      const [source, ...rest] = args;
      const skipped = leftovers.unwritten;
      if (skipped === undefined) return actual.writeRegistryFromSource(...args);
      leftovers.unwritten = undefined;
      const collections = Object.fromEntries(
        Object.entries(source.entities.collections).filter(
          ([slug]) => slug !== skipped
        )
      );
      return actual.writeRegistryFromSource(
        { ...source, entities: { ...source.entities, collections } },
        ...rest
      );
    },
  };
});
// `labelling` fails the older archived translations' labelling once, as a database error would.
vi.mock(
  "../../../i18n/migration/label-legacy-archive-rows",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../../../i18n/migration/label-legacy-archive-rows")
      >();
    return {
      ...actual,
      labelLegacyArchiveRows: (
        ...args: Parameters<typeof actual.labelLegacyArchiveRows>
      ) => {
        if (leftovers.labelling) {
          leftovers.labelling = false;
          return Promise.reject(new Error("the labelling failed"));
        }
        return actual.labelLegacyArchiveRows(...args);
      },
    };
  }
);
vi.mock("../dropped-entity-leftovers", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../dropped-entity-leftovers")>();
  return {
    ...actual,
    removeDroppedEntityLeftovers: (
      ...args: Parameters<typeof actual.removeDroppedEntityLeftovers>
    ) =>
      leftovers.earlier
        ? Promise.resolve({ removed: [], left: [] })
        : actual.removeDroppedEntityLeftovers(...args),
  };
});
vi.mock(
  "../../../i18n/migration/entity-translation-rows",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../../../i18n/migration/entity-translation-rows")
      >();
    return {
      ...actual,
      removeEntityTranslationRows: (
        ...args: Parameters<typeof actual.removeEntityTranslationRows>
      ) => {
        if (leftovers.stop) {
          leftovers.stop = false;
          return Promise.reject(new Error("stopped in the translation rows"));
        }
        if (leftovers.lockLost) {
          leftovers.lockLost = false;
          return import("../../pipeline/schema-lock").then(
            ({ lostLockError }) =>
              Promise.reject(lostLockError("nextly migrate"))
          );
        }
        return actual.removeEntityTranslationRows(...args);
      },
    };
  }
);

const MIGRATIONS = "./migrations";
const DEFINITION = "./schema/builder.json";
const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };
const PROJECT = defineConfig({
  collections: [],
  localization: LOCALIZATION,
  db: { migrationsDir: MIGRATIONS, uiSchemaFile: DEFINITION },
});

const META = "dpl_meta";

/**
 * One kind of translated entity: how the Builder makes and deletes it, and
 * how an entry with a translation is written to it on the deployed site.
 */
interface Kind {
  word: string;
  slug: string;
  table: string;
  /** The registry table its definition is a row of, on `adapter`. */
  registry: (adapter: DrizzleAdapter) => Promise<string>;
  create: () => Promise<unknown>;
  /** Writes an entry and its Spanish translation; none for a field group, which no entry owns here. */
  write?: (site: TestNextly) => Promise<void>;
  remove: () => Promise<unknown>;
}

const NOTES = "dpl_notes";
const HERO = "dpl_hero";
const CARD = "dpl_card";

const KINDS: Kind[] = [
  {
    word: "collection",
    slug: NOTES,
    registry: () => Promise.resolve("dynamic_collections"),
    table: `dc_${NOTES}`,
    create: async () => {
      await dispatchComponents(
        "createComponent",
        {},
        { slug: META, label: META, fields: [text({ name: "note" })] }
      );
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        {
          name: NOTES,
          label: NOTES,
          localized: true,
          fields: [
            text({ name: "body", localized: true }),
            fieldGroup({ name: "meta", component: META }),
          ],
        }
      );
    },
    write: async site => {
      const entry = await site.nextly.create({
        collection: NOTES as never,
        data: { body: "Hello", meta: { note: "n" } } as never,
      });
      await site.nextly.update({
        collection: NOTES as never,
        id: (entry.item as { id: string }).id as never,
        locale: "es",
        data: { body: "Hola", _overwrite: true } as never,
      });
    },
    remove: () =>
      dispatchCollections(
        {} as ServiceContainer,
        "deleteCollection",
        { collectionName: NOTES },
        undefined
      ),
  },
  {
    word: "Single",
    slug: HERO,
    registry: () => Promise.resolve("dynamic_singles"),
    table: resolveSingleTableName({ slug: HERO }),
    create: () =>
      dispatchSingles(
        "createSingle",
        {},
        {
          slug: HERO,
          label: HERO,
          localized: true,
          fields: [text({ name: "body", localized: true })],
        }
      ),
    write: async site => {
      const singles: SingleEntryService = site.getService("singleEntryService");
      for (const [locale, body] of [
        ["en", "Hello"],
        ["es", "Hola"],
      ] as const) {
        const written = await singles.update(
          HERO,
          { body, _overwrite: true },
          { overrideAccess: true, locale }
        );
        expect(written.success, JSON.stringify(written)).toBe(true);
      }
    },
    remove: () => dispatchSingles("deleteSingle", { slug: HERO }, {}),
  },
  {
    word: "field group",
    slug: CARD,
    registry: resolveRegistryTableName,
    get table() {
      return fieldGroupTableNameFor(siteNaming, CARD);
    },
    create: () =>
      dispatchComponents(
        "createComponent",
        {},
        {
          slug: CARD,
          label: CARD,
          localized: true,
          fields: [text({ name: "caption", localized: true })],
        }
      ),
    remove: () => dispatchComponents("deleteComponent", { slug: CARD }, {}),
  },
];

/**
 * The names the case's site keeps its field groups on: what its Builder saves write its history on,
 * and so what the database it deploys to is set up on.
 */
let siteNaming: FieldGroupNaming = "current";

let dir: string;
let closers: Array<() => Promise<void>> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-deployed-delete-"));
  mkdirSync(join(dir, "migrations"));
  // As a deploy runs it: a consent that does not cover a deletion is refused at once, never asked.
  setNonInteractive(true);
});

afterEach(async () => {
  leftovers.earlier = false;
  leftovers.stop = false;
  leftovers.labelling = false;
  leftovers.unwritten = undefined;
  leftovers.lockLost = false;
  setNonInteractive(false);
  await shutdownServices().catch(() => {});
  for (const close of closers.splice(0)) await close();
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** A database of this test's own, by name, and the URL the commands reach it by. */
async function openDatabase(
  dialect: TestDialect,
  name: string
): Promise<{ adapter: DrizzleAdapter; url: string }> {
  let url: string;
  if (dialect === "sqlite") {
    url = `file:${join(dir, `${name}.db`)}`;
  } else {
    const scratch = await createScratchDatabase(dialect, `nextly_dd_${name}`);
    url = scratch.url;
    closers.push(() => scratch.drop());
  }
  const adapter = (await createAdapter({
    type: dialect,
    url,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
  closers.unshift(() => adapter.disconnect().catch(() => {}));
  return { adapter, url };
}

/** Point the commands and the env at `url`. */
function reach(dialect: TestDialect, url: string): void {
  vi.stubEnv("DB_DIALECT", dialect);
  vi.stubEnv("DATABASE_URL", url);
  _resetEnvCache();
}

/** Start the app over `adapter`, with the project's migrations and definition below `dir`. */
async function start(adapter: DrizzleAdapter): Promise<TestNextly> {
  // Cleared, not shut down: shutting the services down would disconnect the
  // adapter they hold, which this test opens once per database and reuses.
  clearServices();
  clearRegistryRowCache();
  return createTestNextly({
    adapter: adapter as never,
    basePath: dir,
    db: { migrationsDir: MIGRATIONS, uiSchemaFile: DEFINITION },
    localization: LOCALIZATION,
  });
}

/**
 * A command over the project, as the CLI runs it: its exit code (undefined
 * when it finished) and everything it said.
 */
async function command(
  run: (context: CommandContext) => Promise<void>
): Promise<{ code: number | undefined; said: string }> {
  const said: string[] = [];
  const capture = (message: string) => {
    said.push(message);
  };
  const context = {
    logger: {
      ...createLogger({ quiet: true }),
      info: capture,
      warn: capture,
      success: capture,
      error: capture,
    },
    options: {},
    cwd: dir,
  } as CommandContext;
  // A failure is printed rather than logged: kept, so a red names it.
  const printed = vi.spyOn(console, "error").mockImplementation(message => {
    said.push(String(message));
  });
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  try {
    await run(context);
    return { code: undefined, said: said.join("\n") };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said: said.join("\n") };
    throw error;
  } finally {
    exit.mockRestore();
    printed.mockRestore();
  }
}

/** `nextly migrate` over the project, with `consent` to losing data. */
function migrate(consent: AcceptDataLossOption = true, config = PROJECT) {
  loaded.config = config;
  return command(context =>
    runMigrate(
      { cwd: dir, acceptDataLoss: consent } as Parameters<typeof runMigrate>[0],
      context
    )
  );
}

/** `nextly migrate --dry-run`, which writes nothing. */
function dryRun() {
  loaded.config = PROJECT;
  return command(context =>
    runMigrate(
      { cwd: dir, dryRun: true } as Parameters<typeof runMigrate>[0],
      context
    )
  );
}

/** `nextly migrate:down` of the last migration, with the data-loss consent, beside the site on `adapter`. */
function migrateDown(adapter: DrizzleAdapter) {
  loaded.config = PROJECT;
  return asItsOwnProcess(adapter, () =>
    command(context =>
      runMigrateDown({ cwd: dir, step: 1, acceptDataLoss: true }, context)
    )
  );
}

/** The Builder's own saves, in development, as its dialogs send them. */
async function builder<T>(work: () => Promise<T>): Promise<T> {
  vi.stubEnv("NODE_ENV", "development");
  try {
    return await work();
  } finally {
    vi.stubEnv("NODE_ENV", "test");
  }
}

/** What `adapter` holds of `table`: whether it and its translations table stand, and the translations. */
async function leftOf(
  adapter: DrizzleAdapter,
  dialect: TestDialect,
  table: string
) {
  const q = (name: string) =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const companion = `${table}_locales`;
  const translationsTable = await adapter.tableExists(companion);
  return {
    table: await adapter.tableExists(table),
    translationsTable,
    translations: translationsTable
      ? Number(
          (
            await adapter.executeQuery<{ n: unknown }>(
              `SELECT COUNT(*) AS n FROM ${q(companion)}`
            )
          )[0]?.n ?? Number.NaN
        )
      : 0,
  };
}

/** The names and types of the fields `adapter`'s registry records for `kind`'s entity, or undefined with no row. */
async function definitionOf(
  adapter: DrizzleAdapter,
  dialect: TestDialect,
  kind: Kind
): Promise<string[] | undefined> {
  const q = (name: string) =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const [row] = await adapter.executeQuery<{ fields: unknown }>(
    `SELECT ${q("fields")} FROM ${q(await kind.registry(adapter))} WHERE ${q("slug")} = '${kind.slug}'`
  );
  if (row === undefined) return undefined;
  const fields = (
    typeof row.fields === "string" ? JSON.parse(row.fields) : row.fields
  ) as { name: string; type: string }[];
  return fields.map(field => `${field.name}: ${field.type}`);
}

describe.each(eachSite())(
  "a translated entity deleted in the Builder, on a deployed database (%s, a site on the %s names)",
  (dialect, naming) => {
    beforeEach(() => {
      siteNaming = naming;
    });

    /**
     * Create the entity in the Builder, apply it to the deployed database with
     * an entry there, delete it in the Builder, and apply the delete to the
     * deployed database with `consent`: what that run answered, and what it
     * left, with the deployed database to go on from.
     */
    async function deleteOnTheDeployedDatabase(
      kind: Kind,
      consent: AcceptDataLossOption = true
    ) {
      const own = await openDatabase(dialect, "builder");
      await seedSite(siteNaming, own.adapter, dialect);
      const deployed = await openDatabase(dialect, "deployed");

      reach(dialect, own.url);
      await start(own.adapter);
      await builder(kind.create);

      // The deploy: the create applied, then an entry written with a translation.
      reach(dialect, deployed.url);
      await start(deployed.adapter);
      const created = await migrate();
      expect(created.code, created.said).toBeUndefined();
      if (kind.write !== undefined) {
        await kind.write(await start(deployed.adapter));
      }
      const before = await leftOf(deployed.adapter, dialect, kind.table);
      const defined = await definitionOf(deployed.adapter, dialect, kind);

      // Deleted in the Builder, which writes the delete's migration.
      reach(dialect, own.url);
      await start(own.adapter);
      await builder(kind.remove);

      // The deploy of the delete.
      reach(dialect, deployed.url);
      await start(deployed.adapter);
      const deleted = await migrate(consent);
      const after = await leftOf(deployed.adapter, dialect, kind.table);
      return { before, defined, deleted, after, deployed };
    }

    describe.each(KINDS)("a $word", kind => {
      it("drops its tables, its translations table among them", async () => {
        const { before, deleted, after } =
          await deleteOnTheDeployedDatabase(kind);
        // Positive control: the deployed database held both.
        expect(before).toMatchObject({ table: true, translationsTable: true });
        const seen = JSON.stringify({ code: deleted.code, before, after });

        expect(deleted.code, `${seen}\n${deleted.said}`).toBeUndefined();
        expect(
          { table: after.table, translationsTable: after.translationsTable },
          seen
        ).toEqual({ table: false, translationsTable: false });
      }, 180_000);

      it("takes the translations table under a consent naming its table", async () => {
        // The translations table is part of the entity's storage: naming the
        // entity's table consents to losing both.
        const { before, deleted, after } = await deleteOnTheDeployedDatabase(
          kind,
          kind.table
        );
        expect(before).toMatchObject({ table: true, translationsTable: true });
        const seen = JSON.stringify({ code: deleted.code, before, after });

        expect(deleted.code, `${seen}\n${deleted.said}`).toBeUndefined();
        expect(
          { table: after.table, translationsTable: after.translationsTable },
          seen
        ).toEqual({ table: false, translationsTable: false });
      }, 180_000);

      it("comes back by migrate:down with its table, an empty translations table and its definition", async () => {
        const {
          defined,
          deleted,
          after: gone,
          deployed,
        } = await deleteOnTheDeployedDatabase(kind);
        expect(deleted.code, deleted.said).toBeUndefined();
        // The delete took both tables, so whatever stands after the DOWN is the DOWN's.
        expect(gone, deleted.said).toMatchObject({
          table: false,
          translationsTable: false,
        });
        expect(defined).not.toBeUndefined();
        expect(
          await definitionOf(deployed.adapter, dialect, kind)
        ).toBeUndefined();

        const down = await migrateDown(deployed.adapter);
        const after = await leftOf(deployed.adapter, dialect, kind.table);

        expect(down.code, down.said).toBeUndefined();
        // The translations the delete took are not in the file to bring back.
        expect(after, down.said).toEqual({
          table: true,
          translationsTable: true,
          translations: 0,
        });
        // Its definition with them, though the file the DOWN returns to, its translations
        // table's, has no snapshot to say it.
        expect(await definitionOf(deployed.adapter, dialect, kind)).toEqual(
          defined
        );
      }, 180_000);
    });

    it("lists a collection's translations table right after its table", async () => {
      const notes = KINDS[0]!;
      const { before, deleted } = await deleteOnTheDeployedDatabase(notes);
      // Positive control: the translations table held the two languages' rows.
      expect(before.translations).toBe(2);
      expect(deleted.code, deleted.said).toBeUndefined();

      // The file drops the translations table first; the listing reads it beside its table,
      // each of the entity's tables with its rows and the translations table as its table's.
      const lines = deleted.said.split("\n").map(line => line.trim());
      const at = lines.indexOf(`- table ${notes.table} (1 row)`);
      expect(at, deleted.said).toBeGreaterThanOrEqual(0);
      expect(lines[at + 1], deleted.said).toBe(
        `- table ${notes.table}_locales (2 rows), belonging to ${notes.table}`
      );
    }, 180_000);

    it("refuses a collection's delete, changing nothing, under a consent that names another table", async () => {
      const notes = KINDS[0]!;
      const { before, deleted, after } = await deleteOnTheDeployedDatabase(
        notes,
        "dpl_another"
      );
      const seen = JSON.stringify({ code: deleted.code, before, after });

      expect(deleted.code, `${seen}\n${deleted.said}`).not.toBeUndefined();
      // Refused before anything runs: the collection and its translations
      // stand as they were.
      expect(after, seen).toEqual(before);
      // Refused by the consent, naming what it does not cover, not by a
      // failure of the file.
      expect(deleted.said).toContain("The consent given does not cover");
      expect(deleted.said).toContain(notes.table);
    }, 180_000);
  }
);

describe.skipIf(!getConfiguredTestDialects().includes("sqlite"))(
  "a translated code-first collection removed from the config (sqlite)",
  () => {
    const LETTERS = "cf_letters";
    const LETTERS_TABLE = `dc_${LETTERS}`;
    const withLetters = defineConfig({
      collections: [
        defineCollection({
          slug: LETTERS,
          localized: true,
          fields: [text({ name: "body", localized: true })],
        }),
      ],
      localization: LOCALIZATION,
      db: { migrationsDir: MIGRATIONS, uiSchemaFile: DEFINITION },
    });

    /** `nextly migrate:create` over `config`. */
    function migrateCreate(name: string, config: unknown) {
      loaded.config = config;
      return command(context =>
        runMigrateCreate(
          name,
          { cwd: dir, acceptDataLoss: true } as Parameters<
            typeof runMigrateCreate
          >[1],
          context
        )
      );
    }

    it("writes the drop of its translations table, which the deployed run applies", async () => {
      const site = await openDatabase("sqlite", "deployed");
      reach("sqlite", site.url);

      const created = await migrateCreate("add_letters", withLetters);
      expect(created.code, created.said).toBeUndefined();
      const applied = await migrate(true, withLetters);
      expect(applied.code, applied.said).toBeUndefined();
      // Positive control: the create made both tables.
      expect(await leftOf(site.adapter, "sqlite", LETTERS_TABLE)).toMatchObject(
        { table: true, translationsTable: true }
      );

      const removed = await migrateCreate("remove_letters", PROJECT);
      expect(removed.code, removed.said).toBeUndefined();
      const file = readdirSync(join(dir, "migrations"))
        .filter(name => name.endsWith("_remove_letters.sql"))
        .map(name => readFileSync(join(dir, "migrations", name), "utf8"))[0];
      expect(file, removed.said).toBeDefined();
      const up = (file ?? "").split(/^-- (?:DOWN|down)\b/m)[0] ?? "";
      const dropsTranslations = up.indexOf(
        `DROP TABLE IF EXISTS "${LETTERS_TABLE}_locales"`
      );
      const dropsTable = up.indexOf(`DROP TABLE "${LETTERS_TABLE}"`);
      // Both dropped, the translations table first.
      expect(dropsTranslations, file).toBeGreaterThanOrEqual(0);
      expect(dropsTable, file).toBeGreaterThan(dropsTranslations);

      const deleted = await migrate(true, PROJECT);
      expect(deleted.code, deleted.said).toBeUndefined();
      expect(await leftOf(site.adapter, "sqlite", LETTERS_TABLE)).toEqual({
        table: false,
        translationsTable: false,
        translations: 0,
      });
    }, 180_000);
  }
);

describe.each(eachSite())(
  "what a deleted translated collection left, on a deployed database (%s, a site on the %s names)",
  (dialect, naming) => {
    beforeEach(() => {
      siteNaming = naming;
    });

    const KEPT = "dpl_kept";
    const META_TABLE = fieldGroupTableNameFor(naming, META);
    const notes = KINDS[0]!;

    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /** What `adapter` holds of NOTES in the tables every entity shares, and KEPT's field-group values. */
    async function sharedLeftOf(adapter: DrizzleAdapter) {
      const count = async (sql: string) =>
        Number(
          (await adapter.executeQuery<{ n: unknown }>(sql))[0]?.n ?? Number.NaN
        );
      const valuesOf = (table: string) =>
        count(
          `SELECT COUNT(*) AS n FROM ${q(META_TABLE)} WHERE ${q("_parent_table")} = '${table}'`
        );
      return {
        registryRow: await count(
          `SELECT COUNT(*) AS n FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${NOTES}'`
        ),
        values: await valuesOf(notes.table),
        archiveRows: (await adapter.tableExists("nextly_i18n_archive"))
          ? await count(
              `SELECT COUNT(*) AS n FROM ${q("nextly_i18n_archive")} WHERE ${q("collection")} = '${NOTES}'`
            )
          : 0,
        keptValues: await valuesOf(`dc_${KEPT}`),
      };
    }

    /**
     * NOTES and KEPT, both placing the META field group, made in the Builder
     * and applied to the deployed database, each with an entry there, NOTES's
     * translated and with an archived translation.
     */
    async function deployNotes(
      /** Archive the translation as a release before the archive recorded kinds did. */
      options: { legacyArchive?: boolean } = {}
    ) {
      const own = await openDatabase(dialect, "builder");
      await seedSite(siteNaming, own.adapter, dialect);
      const deployed = await openDatabase(dialect, "deployed");

      reach(dialect, own.url);
      await start(own.adapter);
      await builder(async () => {
        await notes.create();
        await dispatchCollections(
          {} as ServiceContainer,
          "createCollection",
          {},
          {
            name: KEPT,
            label: KEPT,
            fields: [fieldGroup({ name: "meta", component: META })],
          }
        );
      });

      reach(dialect, deployed.url);
      await start(deployed.adapter);
      const created = await migrate();
      expect(created.code, created.said).toBeUndefined();
      const site = await start(deployed.adapter);
      await notes.write?.(site);
      await site.nextly.create({
        collection: KEPT as never,
        data: { meta: { note: "kept" } } as never,
      });
      await ensureI18nArchive(deployed.adapter, dialect);
      await deployed.adapter.insert("nextly_i18n_archive", {
        collection: NOTES,
        entityKind: options.legacyArchive === true ? "unknown" : "collection",
        entryId: "an-entry",
        locale: "es",
        field: "body",
        value: "Hola",
        // A row without a kind is given an owner only if it was archived well after that owner
        // was made (up to 42 hours on MySQL, for time zones): two days on, as a translation is
        // archived when its field later leaves translation.
        archivedAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      });
      return { own, deployed };
    }

    /** NOTES and KEPT deployed (`deployNotes`), then NOTES deleted in the Builder and the delete applied by `nextly migrate`. */
    async function deleteNotesOnTheDeployedDatabase(
      /** Run just before the delete is applied, on the deployed database: a switch armed for that run alone. */
      arm: (deployed: DrizzleAdapter) => void | Promise<void> = () => {},
      /** Archive the translation as a release before the archive recorded kinds did. */
      options: { legacyArchive?: boolean } = {}
    ) {
      const { own, deployed } = await deployNotes(options);
      const before = await sharedLeftOf(deployed.adapter);

      reach(dialect, own.url);
      await start(own.adapter);
      await builder(notes.remove);

      reach(dialect, deployed.url);
      await start(deployed.adapter);
      await arm(deployed.adapter);
      const deleted = await migrate();
      const after = await sharedLeftOf(deployed.adapter);
      return { own, deployed, before, deleted, after };
    }

    /** The run's line naming what it removed of NOTES. */
    const removedLine = new RegExp(
      `Removed what the deleted collection "${NOTES}" left: 1 field group value, [1-9]\\d* translation rows?\\.`
    );

    it("removes its field-group values and translation rows once it is gone, naming it, and leaves another's", async () => {
      const { before, deleted, after } =
        await deleteNotesOnTheDeployedDatabase();
      // Positive control: the deployed database held each of them.
      expect(before).toMatchObject({
        registryRow: 1,
        values: 1,
        archiveRows: 1,
      });
      expect(before.keptValues).toBe(1);

      expect(deleted.code, deleted.said).toBeUndefined();
      expect(after, deleted.said).toEqual({
        registryRow: 0,
        values: 0,
        archiveRows: 0,
        keptValues: 1,
      });
      expect(deleted.said).toMatch(removedLine);
    }, 180_000);

    it("removes what an earlier delete left on a later run with nothing to apply", async () => {
      // The delete applied as a release before the removal existed applied it.
      const { deployed, deleted, after } =
        await deleteNotesOnTheDeployedDatabase(() => {
          leftovers.earlier = true;
        });
      leftovers.earlier = false;
      expect(deleted.code, deleted.said).toBeUndefined();
      // Positive control: the earlier delete removed the row and left the rest.
      expect(after).toMatchObject({
        registryRow: 0,
        values: 1,
        archiveRows: 1,
      });

      const later = await migrate();
      const cleaned = await sharedLeftOf(deployed.adapter);

      expect(later.code, later.said).toBeUndefined();
      expect(cleaned, later.said).toEqual({
        registryRow: 0,
        values: 0,
        archiveRows: 0,
        keptValues: 1,
      });
      expect(later.said).toMatch(removedLine);
    }, 180_000);

    it("leaves a deleted collection's rows while a table stands under its name, and removes them once it is gone", async () => {
      const { deployed, after } = await deleteNotesOnTheDeployedDatabase(() => {
        leftovers.earlier = true;
      });
      leftovers.earlier = false;
      // Positive control: the earlier delete left them.
      expect(after).toMatchObject({
        registryRow: 0,
        values: 1,
        archiveRows: 1,
      });
      // A table under the deleted collection's name: its rows may be that table's.
      await deployed.adapter.executeQuery(
        `CREATE TABLE ${q(notes.table)} (${q("id")} VARCHAR(36))`
      );

      const standing = await migrate();
      expect(standing.code, standing.said).toBeUndefined();
      expect(await sharedLeftOf(deployed.adapter), standing.said).toEqual(
        after
      );
      expect(standing.said).not.toMatch(removedLine);

      await deployed.adapter.executeQuery(`DROP TABLE ${q(notes.table)}`);
      const gone = await migrate();
      expect(await sharedLeftOf(deployed.adapter), gone.said).toEqual({
        registryRow: 0,
        values: 0,
        archiveRows: 0,
        keptValues: 1,
      });
      expect(gone.said).toMatch(removedLine);
    }, 180_000);

    it("removes an archived translation from before the archive recorded whose it is", async () => {
      const { before, deleted, after } = await deleteNotesOnTheDeployedDatabase(
        () => {},
        {
          legacyArchive: true,
        }
      );
      // Positive control: the row is there, recorded under no kind.
      expect(before.archiveRows).toBe(1);
      expect(deleted.code, deleted.said).toBeUndefined();
      expect(after, deleted.said).toEqual({
        registryRow: 0,
        values: 0,
        archiveRows: 0,
        keptValues: 1,
      });
    }, 180_000);

    /** The kind NOTES's archived translation is recorded under. */
    async function archiveKindOfNotes(adapter: DrizzleAdapter) {
      const [row] = await adapter.executeQuery<{ k: unknown }>(
        `SELECT ${q("entity_kind")} AS k FROM ${q("nextly_i18n_archive")} WHERE ${q("collection")} = '${NOTES}'`
      );
      return row?.k;
    }

    // On SQLite too: the run repairs the registries' timestamps an older migration file wrote in
    // milliseconds before it labels, so the holder's creation time reads right.
    it("labels a live collection's archived translation from before the archive recorded kinds", async () => {
      const { deployed } = await deployNotes({ legacyArchive: true });
      // Positive control: the row is recorded under no kind.
      expect(await archiveKindOfNotes(deployed.adapter)).toBe("unknown");

      const run = await migrate();

      expect(run.code, run.said).toBeUndefined();
      expect(await archiveKindOfNotes(deployed.adapter)).toBe("collection");
    }, 180_000);

    // A live collection whose registry row is missing has it written back by the run's registry
    // write. Labelled before that write, its archived translation would find no holder and be
    // settled as unresolved for good: it waits, and the next run, with the holder back, labels it.
    it("labels a live collection's older archived translation on the run after its missing registry row is written back", async () => {
      const { deployed } = await deployNotes({ legacyArchive: true });
      await deployed.adapter.executeQuery(
        `DELETE FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${NOTES}'`
      );
      const registered = async () =>
        (await sharedLeftOf(deployed.adapter)).registryRow;
      // Positive controls: the holder is gone, and the row is recorded under no kind.
      expect(await registered()).toBe(0);
      expect(await archiveKindOfNotes(deployed.adapter)).toBe("unknown");

      const first = await migrate();

      expect(first.code, first.said).toBeUndefined();
      expect(await registered(), first.said).toBe(1);
      expect(await archiveKindOfNotes(deployed.adapter)).toBe("unknown");

      const second = await migrate();

      expect(second.code, second.said).toBeUndefined();
      expect(await archiveKindOfNotes(deployed.adapter)).toBe("collection");
    }, 180_000);

    it("keeps a deleted collection's rows while a registry row names its table, and removes them once none does", async () => {
      const { deployed, after } = await deleteNotesOnTheDeployedDatabase(() => {
        leftovers.earlier = true;
      });
      leftovers.earlier = false;
      expect(after).toMatchObject({
        registryRow: 0,
        values: 1,
        archiveRows: 1,
      });
      // Another collection's registry row names the deleted collection's table: rows parented to it may be its.
      const point = (table: string) =>
        deployed.adapter.executeQuery(
          `UPDATE ${q("dynamic_collections")} SET ${q("table_name")} = '${table}' WHERE ${q("slug")} = '${KEPT}'`
        );
      await point(notes.table);

      // A run that adds only missing registry rows, as beside a live sync, leaves that row as it is.
      vi.stubEnv("NODE_ENV", "development");
      const claimed = await migrate();
      vi.stubEnv("NODE_ENV", "test");
      expect(claimed.code, claimed.said).toBeUndefined();
      expect(await sharedLeftOf(deployed.adapter), claimed.said).toEqual(after);

      await point(`dc_${KEPT}`);
      const free = await migrate();
      expect(await sharedLeftOf(deployed.adapter), free.said).toEqual({
        registryRow: 0,
        values: 0,
        archiveRows: 0,
        keptValues: 1,
      });
    }, 180_000);

    it("names a deleted collection whose only leftover is its translation transition record", async () => {
      const { deployed } = await deleteNotesOnTheDeployedDatabase(() => {
        leftovers.earlier = true;
      });
      leftovers.earlier = false;
      // Only its transition record left.
      await deployed.adapter.executeQuery(
        `DELETE FROM ${q(META_TABLE)} WHERE ${q("_parent_table")} = '${notes.table}'`
      );
      await deployed.adapter.executeQuery(
        `DELETE FROM ${q("nextly_i18n_archive")} WHERE ${q("collection")} = '${NOTES}'`
      );
      for (const records of [
        "nextly_translation_provenance",
        "nextly_translation_sources",
      ]) {
        if (!(await deployed.adapter.tableExists(records))) continue;
        await deployed.adapter.executeQuery(
          `DELETE FROM ${q(records)} WHERE ${q("scope_slug")} = '${NOTES}'`
        );
      }
      const key = `i18n.transition.collection.${NOTES}`;
      await deployed.adapter.executeQuery(
        `DELETE FROM ${q("nextly_meta")} WHERE ${q("key")} = '${key}'`
      );
      await deployed.adapter.insert("nextly_meta", {
        key,
        value: JSON.stringify({ version: 1 }),
        updatedAt: new Date(),
      });

      const run = await migrate();
      expect(run.code, run.said).toBeUndefined();
      expect(run.said).toContain(
        `Removed what the deleted collection "${NOTES}" left: 0 field group values, 1 translation row.`
      );
      const [left] = await deployed.adapter.executeQuery<{ n: unknown }>(
        `SELECT COUNT(*) AS n FROM ${q("nextly_meta")} WHERE ${q("key")} = '${key}'`
      );
      expect(Number(left?.n)).toBe(0);
    }, 180_000);

    /**
     * The delete file as a release before deletes dropped the translations
     * table wrote it: the main table's drop alone, which on PostgreSQL leaves
     * the translations table standing, its key to the main table dropped by
     * the CASCADE.
     */
    /** Each delete file `asAnOlderDeleteFile` rewrote, with the text the Builder's own database applied. */
    const olderDeleteOriginals = new Map<string, string>();

    function asAnOlderDeleteFile(): void {
      const migrations = join(dir, "migrations");
      const drop = `DROP TABLE IF EXISTS "${notes.table}_locales" CASCADE`;
      olderDeleteOriginals.clear();
      for (const name of readdirSync(migrations)) {
        if (!name.endsWith(".sql")) continue;
        const path = join(migrations, name);
        const text = readFileSync(path, "utf8");
        if (!text.includes(drop)) continue;
        olderDeleteOriginals.set(path, text);
        // Each statement ends in `;`, with a blank line between them (`formatMigrationFile`).
        writeFileSync(
          path,
          text.split(`${drop};\n\n`).join("").split(`${drop};`).join("")
        );
      }
    }

    /** Whether the deployed database still has NOTES's translations table. */
    const translationsStand = (adapter: DrizzleAdapter) =>
      adapter.tableExists(`${notes.table}_locales`);

    it.skipIf(dialect !== "postgresql")(
      "drops the translations table an older delete left, under the consent, naming it",
      async () => {
        const { deployed, deleted } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        expect(deleted.code, deleted.said).toBeUndefined();
        // Positive control: the older delete left it.
        expect(await translationsStand(deployed.adapter)).toBe(true);

        const later = await migrate();

        expect(later.code, later.said).toBeUndefined();
        // Listed with the rows it holds: the collection's two languages.
        expect(later.said).toContain(`- table ${notes.table}_locales (2 rows)`);
        expect(await translationsStand(deployed.adapter)).toBe(false);
        expect(later.said).toContain(
          `Removed what the deleted collection "${NOTES}" left: its translations table ${notes.table}_locales`
        );
      },
      180_000
    );

    it.skipIf(dialect !== "postgresql")(
      "names the translations table an older delete left in a dry run, with the consent a real run needs, and drops nothing",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);

        const preview = await dryRun();

        expect(preview.code, preview.said).toBeUndefined();
        expect(preview.said).toContain("tables deleted entities left");
        expect(preview.said).toContain(
          `deletes data: table ${notes.table}_locales (2 rows): left by the deleted collection "${NOTES}". A real run needs`
        );
        expect(await translationsStand(deployed.adapter)).toBe(true);
      },
      180_000
    );

    // A pending file of the run that makes the collection again leaves it undeleted in the history
    // the run ends at: the metadata pass would not drop its old translations table, so the run
    // does not ask about it.
    it.skipIf(dialect !== "postgresql")(
      "does not ask about the translations table of a collection a pending file makes again",
      async () => {
        const { own, deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        // Made again in the Builder, untranslated, and the file it writes left pending. The
        // Builder's own database applied the delete file as written, so it sees that text while it
        // saves; the deployed database, which applied the older one, sees that one again after.
        const older = new Map(
          [...olderDeleteOriginals.keys()].map(path => [
            path,
            readFileSync(path, "utf8"),
          ])
        );
        for (const [path, written] of olderDeleteOriginals)
          writeFileSync(path, written);
        reach(dialect, own.url);
        await start(own.adapter);
        await builder(async () => {
          await dispatchCollections(
            {} as ServiceContainer,
            "createCollection",
            {},
            { name: NOTES, label: NOTES, fields: [text({ name: "title" })] }
          );
        });
        for (const [path, written] of older) writeFileSync(path, written);
        reach(dialect, deployed.url);
        await start(deployed.adapter);

        const later = await migrate("dpl_another");

        expect(later.code, later.said).toBeUndefined();
        expect(later.said).not.toContain(`table ${notes.table}_locales`);
        // Positive control: the run made the collection again.
        expect(await deployed.adapter.tableExists(notes.table)).toBe(true);
        expect(await translationsStand(deployed.adapter)).toBe(true);
      },
      180_000
    );

    // A drop is not undone by a later failure: a run that dropped the table and then could not
    // remove the collection's rows names both.
    it.skipIf(dialect !== "postgresql")(
      "names the translations table it dropped when the removal of the rows after it fails",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        leftovers.stop = true;

        const later = await migrate();

        expect(leftovers.stop, "the stop was reached").toBe(false);
        expect(later.code, later.said).toBeUndefined();
        expect(await translationsStand(deployed.adapter)).toBe(false);
        expect(later.said).toContain(
          `Removed what the deleted collection "${NOTES}" left: its translations table ${notes.table}_locales.`
        );
        expect(later.said).toContain(
          `Could not remove what the deleted collection "${NOTES}" left`
        );
      },
      180_000
    );

    // Only the table was consented to: a view made on it since is not dropped with it. The drop is
    // refused, naming the view, and the table and the view stay for the operator.
    it.skipIf(dialect !== "postgresql")(
      "leaves the translations table an older delete left, and the view on it, where a view depends on it",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        const view = "dpl_notes_translations_view";
        await deployed.adapter.executeQuery(
          `CREATE VIEW "${view}" AS SELECT * FROM "${notes.table}_locales"`
        );

        const later = await migrate();

        expect(later.code, later.said).toBeUndefined();
        expect(await translationsStand(deployed.adapter)).toBe(true);
        expect(await deployed.adapter.tableExists(view)).toBe(true);
        expect(later.said).toContain("other objects depend on it");
        expect(later.said).toContain(view);
        expect(later.said).toContain(
          `Could not remove what the deleted collection "${NOTES}" left`
        );
      },
      180_000
    );

    // A pending migration of the run that drops the table the run was asked about and makes
    // another of its name, keyed into a table that stands, leaves a table the consent was not for:
    // it is left as it is, with what it holds.
    it.skipIf(dialect !== "postgresql")(
      "leaves a table of the translations table's name that a pending migration made in its place",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        const translations = `${notes.table}_locales`;
        const [idType] = await deployed.adapter.executeQuery<{ t: string }>(
          `SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = '"dc_${KEPT}"'::regclass AND attname = 'id'`
        );
        const [kept] = await deployed.adapter.executeQuery<{ id: string }>(
          `SELECT "id" AS id FROM "dc_${KEPT}" LIMIT 1`
        );
        const name = "29991231_000000_000_dpl_remake_translations";
        writeFileSync(
          join(dir, "migrations", `${name}.sql`),
          [
            `-- Migration: ${name}`,
            "",
            "-- UP",
            `DROP TABLE "${translations}";`,
            "",
            `CREATE TABLE "${translations}" ("_parent" ${idType?.t ?? "text"} NOT NULL REFERENCES "dc_${KEPT}" ("id"), "_locale" varchar(10) NOT NULL, "title" text, PRIMARY KEY ("_parent", "_locale"));`,
            "",
            `INSERT INTO "${translations}" ("_parent", "_locale", "title") VALUES ('${kept?.id ?? ""}', 'es', 'Nuevo');`,
            "",
            "-- DOWN",
            "",
          ].join("\n")
        );

        const later = await migrate();

        expect(later.code, later.said).toBeUndefined();
        expect(later.said).toContain(
          `Left table "${translations}" as it is: it is no longer the translations table`
        );
        const [rows] = await deployed.adapter.executeQuery<{ n: unknown }>(
          `SELECT COUNT(*) AS n FROM "${translations}"`
        );
        expect(Number(rows?.n)).toBe(1);
      },
      180_000
    );

    it.skipIf(dialect !== "postgresql")(
      "takes it under a consent naming the deleted collection's table",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        expect(await translationsStand(deployed.adapter)).toBe(true);

        const later = await migrate(notes.table);

        expect(later.code, later.said).toBeUndefined();
        expect(await translationsStand(deployed.adapter)).toBe(false);
      },
      180_000
    );

    it.skipIf(dialect !== "postgresql")(
      "leaves a table named as its translations table but not made as one",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        // In its place, a table of the same name without a translations table's key.
        await deployed.adapter.executeQuery(
          `DROP TABLE "${notes.table}_locales"`
        );
        await deployed.adapter.executeQuery(
          `CREATE TABLE "${notes.table}_locales" ("id" integer PRIMARY KEY, "note" text)`
        );

        const later = await migrate();

        expect(later.code, later.said).toBeUndefined();
        expect(later.said).not.toContain(`- table ${notes.table}_locales`);
        expect(await translationsStand(deployed.adapter)).toBe(true);
      },
      180_000
    );

    // Columns named as a translations table's key are not its key: a table of the same name keyed
    // otherwise is not one, and is neither listed nor dropped.
    it.skipIf(dialect !== "postgresql")(
      "leaves a table named as its translations table, with its key's columns, but keyed otherwise",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        await deployed.adapter.executeQuery(
          `DROP TABLE "${notes.table}_locales"`
        );
        await deployed.adapter.executeQuery(
          `CREATE TABLE "${notes.table}_locales" ("id" integer PRIMARY KEY, "_parent" text, "_locale" text, "note" text)`
        );

        const later = await migrate();

        expect(later.code, later.said).toBeUndefined();
        expect(later.said).not.toContain(`- table ${notes.table}_locales`);
        expect(await translationsStand(deployed.adapter)).toBe(true);
      },
      180_000
    );

    it.skipIf(dialect !== "postgresql")(
      "refuses the run, keeping it, where no consent covers it",
      async () => {
        const { deployed } =
          await deleteNotesOnTheDeployedDatabase(asAnOlderDeleteFile);
        expect(await translationsStand(deployed.adapter)).toBe(true);

        const later = await migrate("dpl_another");

        expect(later.code, later.said).not.toBeUndefined();
        expect(later.said).toContain("The consent given does not cover");
        expect(later.said).toContain(`${notes.table}_locales`);
        expect(await translationsStand(deployed.adapter)).toBe(true);
      },
      180_000
    );

    it("stops the metadata pass before the registry write when the labelling fails, keeping the deleted collection registered, and the next run finishes", async () => {
      const { deployed, deleted, after } =
        await deleteNotesOnTheDeployedDatabase(() => {
          leftovers.labelling = true;
        });
      expect(leftovers.labelling, "the labelling was reached").toBe(false);
      // The metadata pass stops and says so, and the run goes no further with it.
      expect(deleted.said).toContain(
        "Migration metadata was not recorded: the labelling failed"
      );
      // Nothing of the registry changed: the row that names the collection is there for the next
      // run's labelling, and its rows with it.
      expect(after).toMatchObject({
        registryRow: 1,
        values: 1,
        archiveRows: 1,
      });

      const next = await migrate();
      expect(next.code, next.said).toBeUndefined();
      expect(await sharedLeftOf(deployed.adapter), next.said).toEqual({
        registryRow: 0,
        values: 0,
        archiveRows: 0,
        keptValues: 1,
      });
    }, 180_000);

    // The removal of what a deleted entity left labels nothing: its registry row is gone, and the
    // archive's other rows wait for a labelling that can place them. Here another collection's
    // registry row is missing and its write fails, so a labelling run by the removal would settle
    // that collection's older archived translation as unresolved for good.
    it("leaves another collection's older archived translation unlabelled when it removes what a deleted one left", async () => {
      const { deployed, deleted } = await deleteNotesOnTheDeployedDatabase(
        async adapter => {
          await adapter.insert("nextly_i18n_archive", {
            collection: KEPT,
            entityKind: "unknown",
            entryId: "a-kept-entry",
            locale: "es",
            field: "title",
            value: "Guardado",
            archivedAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
          });
          await adapter.executeQuery(
            `DELETE FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${KEPT}'`
          );
          leftovers.unwritten = KEPT;
        }
      );
      // Positive controls: the deleted collection's leftovers were removed, and the other
      // collection's registry row was not written back.
      expect(deleted.code, deleted.said).toBeUndefined();
      expect(deleted.said).toMatch(removedLine);
      const [held] = await deployed.adapter.executeQuery<{ n: unknown }>(
        `SELECT COUNT(*) AS n FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${KEPT}'`
      );
      expect(Number(held?.n)).toBe(0);

      const [kept] = await deployed.adapter.executeQuery<{ k: unknown }>(
        `SELECT ${q("entity_kind")} AS k FROM ${q("nextly_i18n_archive")} WHERE ${q("collection")} = '${KEPT}'`
      );
      expect(kept?.k).toBe("unknown");
    }, 180_000);

    // A run with nothing to apply that could not remove what a deleted collection left says so,
    // and does not report the database up to date: the next run owes the removal.
    it("does not report a run with nothing to apply up to date when what a deleted collection left could not be removed", async () => {
      await deleteNotesOnTheDeployedDatabase(() => {
        leftovers.earlier = true;
      });
      leftovers.earlier = false;
      leftovers.stop = true;

      const later = await migrate();

      expect(leftovers.stop, "the stop was reached").toBe(false);
      expect(later.code, later.said).toBeUndefined();
      expect(later.said).toContain(
        `Could not remove what the deleted collection "${NOTES}" left`
      );
      expect(later.said).not.toContain("Database is up to date");
      expect(later.said).toContain("No migration files to apply.");
    }, 180_000);

    // A run that loses the schema lock while removing what a deleted collection left stops there:
    // it may change nothing further, so it is never passed over as one entity's failure.
    it("stops the run when it loses the schema lock while removing what a deleted collection left", async () => {
      await deleteNotesOnTheDeployedDatabase(() => {
        leftovers.earlier = true;
      });
      leftovers.earlier = false;
      leftovers.lockLost = true;

      const later = await migrate();

      expect(leftovers.lockLost, "the lock loss was reached").toBe(false);
      expect(later.code, later.said).not.toBeUndefined();
      expect(later.said).toContain("lost the schema lock");
      expect(later.said).not.toContain(
        `Could not remove what the deleted collection "${NOTES}" left`
      );
    }, 180_000);

    it("removes none of its rows in a run stopped part-way through them, and all of them in the next", async () => {
      const { deployed, before, deleted, after } =
        await deleteNotesOnTheDeployedDatabase(() => {
          leftovers.stop = true;
        });
      expect(leftovers.stop, "the stop was reached").toBe(false);
      expect(deleted.code, deleted.said).toBeUndefined();
      // The field-group values went first in the same transaction, and came back with it.
      expect(after, deleted.said).toEqual({ ...before, registryRow: 0 });
      expect(deleted.said).toContain(
        `Could not remove what the deleted collection "${NOTES}" left`
      );

      const next = await migrate();
      const cleaned = await sharedLeftOf(deployed.adapter);

      expect(next.code, next.said).toBeUndefined();
      expect(cleaned, next.said).toEqual({
        registryRow: 0,
        values: 0,
        archiveRows: 0,
        keptValues: 1,
      });
    }, 180_000);
  }
);
