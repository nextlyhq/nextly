/**
 * A Builder save that stops at a step on MySQL, where each schema statement commits as it runs,
 * settles to what applied: the steps before the failing one stay applied, the save's migration
 * file and snapshot hold exactly those steps and are recorded applied, the definition and the
 * registry row describe that shape, and the failure names each change the save asked for as
 * applied or not applied. The next save of the entity is an ordinary change from there, and the
 * folder replayed on an empty database gives the tables the development database has.
 *
 * Each Builder save path in turn. Through its file: a collection's Builder apply, a Single's
 * Builder apply, a field group's Builder apply and the Single schema save. Through the
 * development push: a collection's update. The failure is injected at one statement, by its
 * text, after an earlier statement of the same change has committed; each case first checks that
 * the earlier one did.
 *
 * On PostgreSQL and SQLite the file runs in one transaction, and so does each one's push, so the
 * same failure leaves nothing applied and no file: those legs guard that settling never records a
 * step that rolled back. A save that rolled back whole never reaches the judgement of what applied
 * at all.
 *
 * A collection's update settles the same way on either of its roads, its own file or the push (an
 * update filling the entries already there keeps the push): the collection metadata service hands
 * the writer its registry write for the settle, with the fields that applied, and brings this
 * process's running shape to them, so a write and a read through the API reach what landed.
 *
 * Where what the settle writes fails, the save is left as it stopped, its record that it is in
 * progress kept, and the failure that stopped it is still the one reported, the settle's after it.
 *
 * A collection's update turning Draft/Published on adds columns of the system, not fields, which
 * the judgement of what applied does not name. Stopped part-way on MySQL it is refused as part-way,
 * its file kept and recorded nowhere, and the next save is refused naming `nextly migrate:resolve`;
 * after `--failed-cleanup` and `nextly migrate`, or the rest finished by hand and `--applied`, it is
 * on whole. On PostgreSQL and SQLite the stop rolls back whole and the next save turns it on.
 *
 * Not covered here: a translated field's rename stopped between its two tables; on the push a stop
 * after a drop, since the push drops a column holding data only on the dialog's answer for it;
 * and a translated collection's Builder apply, whose push sends its statements on a connection
 * none of these seams reaches.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { migrateCore } from "../../../../cli/commands/migrate";
import { createLogger } from "../../../../cli/utils/logger";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../../dispatcher/handlers/single-dispatcher";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import { clearRegistryRowCache } from "../../../dynamic-collections/services/collection-row-cache";
import { SchemaEventsRepository } from "../../events/schema-events-repository";
import { MetaService } from "../../../meta/services/meta-service";
import { consoleLogger } from "../../../../shared/types";
import { checksumOf } from "../../migrate/applied-checksums";
import { NO_CONSENT } from "../../migrate/data-loss-consent";
import { resolveMigration } from "../../migrate/resolve";
import { parseSqlSections } from "../../migrate/sql-sections";
import {
  marksNoTransaction,
  splitSqlStatements,
} from "../../migrate/split-sql";
import { parseSnapshotFile } from "../../migrate-create/snapshot-io";
import {
  acquireWriterHold,
  setWriterHoldBounds,
} from "../../migrate-create/writer-hold";
import { introspectLiveSnapshot } from "../../pipeline/diff/introspect-live";
import { DrizzleStatementExecutor } from "../../services/drizzle-statement-executor";
import { calculateSchemaHash } from "../../services/schema-hash";
import { loadUiSchema } from "../../ui-schema/loader";
import { judgeStoppedSave } from "../stopped-save";
import { settleLeftSaves } from "../settle-left-save";
import { settleRegistryWriter } from "../settle-registry";

// The judgement of what a stopped save applied, watched as it runs: a save that rolled back whole
// must never reach it.
vi.mock("../stopped-save", async importOriginal => {
  const actual = await importOriginal<typeof import("../stopped-save")>();
  return { ...actual, judgeStoppedSave: vi.fn(actual.judgeStoppedSave) };
});

// A file written in full under its temporary name, stalled there while `settleStall.at` is set,
// as a process stopped past its lease would be.
const settleStall = vi.hoisted(() => ({
  at: undefined as undefined | ((path: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async importOriginal => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const writeFile = (async (
    ...args: Parameters<typeof real.writeFile>
  ): Promise<void> => {
    await real.writeFile(...args);
    await settleStall.at?.(String(args[0]));
  }) as typeof real.writeFile;
  return { ...real, writeFile, default: { ...real, writeFile } };
});

// The registry writes every save path makes, refused while `registryRefused.when` answers yes.
const registryRefused = vi.hoisted(() => ({ when: (): boolean => false }));
vi.mock("../../schema-version", async importOriginal => {
  const actual = await importOriginal<typeof import("../../schema-version")>();
  const refuse = () => {
    if (registryRefused.when()) {
      throw new Error("injected registry write failure");
    }
  };
  return {
    ...actual,
    writeRegistryRows: ((...args) => {
      refuse();
      return actual.writeRegistryRows(...args);
    }) as typeof actual.writeRegistryRows,
    writeRegistryRowsWith: ((...args) => {
      refuse();
      return actual.writeRegistryRowsWith(...args);
    }) as typeof actual.writeRegistryRowsWith,
  };
});

const HISTORY = "./database/history";
const DEFINITION = "./schema/builder.json";

let current: TestNextly | undefined;
let basePath: string;

beforeEach(() => {
  // The folder outlives each instance, so a second one, on an empty database, can replay it.
  basePath = mkdtempSync(join(tmpdir(), "nextly-stopped-save-"));
});

afterEach(async () => {
  registryRefused.when = () => false;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await current?.destroy();
  current = undefined;
  rmSync(basePath, { recursive: true, force: true });
});

/** A field as the Builder sends it. */
type BuilderField = Record<string, unknown>;

const text = (name: string): BuilderField => ({ name, type: "text" });
// A field of another type than `text`, so a save dropping it while adding a text field is a drop and an
// addition: one field leaving and one of the same type arriving is taken as a rename of it.
const number = (name: string): BuilderField => ({ name, type: "number" });

/** The dialog's answers to a save's questions, in the request body as the admin sends them. */
interface DialogAnswers {
  resolutions?: Record<string, { action: "confirm_drop" }>;
  renameResolutions?: Array<{
    tableName: string;
    fromColumn: string;
    toColumn: string;
    choice: "drop_and_add";
  }>;
}

/** The dialog's confirmation by field name of each drop in `names`. */
function dropsConfirmed(names: readonly string[]): DialogAnswers {
  return {
    resolutions: Object.fromEntries(
      names.map(name => [name, { action: "confirm_drop" as const }])
    ),
  };
}

/**
 * The dialog's answer that `fromColumn`, leaving, is not renamed to `toColumn`, arriving: dropped
 * and the other added, its values given up, as the person answers the rename it offers.
 */
function notRenamed(
  tableName: string,
  fromColumn: string,
  toColumn: string
): DialogAnswers {
  return {
    renameResolutions: [
      { tableName, fromColumn, toColumn, choice: "drop_and_add" },
    ],
  };
}

/** One of the Builder's save paths, and the road it applies its change by. */
interface SavePath {
  name: string;
  /** The kind of entity saved, as its record that a save is in progress names it. */
  kind: "collection" | "single" | "fieldGroup";
  slug: string;
  table: string;
  registry: string;
  /** The development push applies the change, rather than the save's file. */
  push?: boolean;
  create(t: TestNextly, fields: BuilderField[]): Promise<void>;
  /**
   * Save `fields`, with the dialog's `answers` where the save asks questions: a save that runs its
   * file refuses a drop of a column holding values, or a rename it offers, left unanswered.
   */
  save(
    t: TestNextly,
    fields: BuilderField[],
    answers?: DialogAnswers
  ): Promise<unknown>;
  /** Store an entry holding `values`, where the entity has entries of its own. */
  store?(t: TestNextly, values: Record<string, string | number>): Promise<void>;
  /** Read the entry back through the Direct API. */
  read?(t: TestNextly): Promise<Record<string, unknown>>;
}

/** The registry row's schema version, which a Builder apply sends back. */
async function versionOf(
  t: TestNextly,
  registry: string,
  slug: string
): Promise<number> {
  const [row] = await t.adapter.select<{ schemaVersion: unknown }>(registry, {
    where: { and: [{ column: "slug", op: "=", value: slug }] },
  });
  return Number(row?.schemaVersion ?? 1);
}

/**
 * Whether a save on `dialect` keeps the steps that ran before a failing one: MySQL's alone, which
 * commits each schema statement as it runs. PostgreSQL and SQLite run a save's file, and its push,
 * in one transaction.
 */
function keepsPartWay(dialect: TestDialect): boolean {
  return dialect === "mysql";
}

/**
 * The admin's update of a collection that the development push applies: each field the save adds
 * states a default, which fills the entries already there, and an update that fills keeps the push
 * (`updateRunsFile`).
 */
function pushedUpdate(): SavePath {
  // The fields the collection was made with, so the save tells the ones it adds.
  let made = new Set<string>();
  return {
    name: "a collection's update (the push)",
    kind: "collection",
    slug: "sts_notes",
    table: "dc_sts_notes",
    registry: "dynamic_collections",
    push: true,
    create: async (_t, fields) => {
      made = new Set(fields.map(field => String(field.name)));
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: "sts_notes", label: "sts_notes", fields }
      );
    },
    save: (_t, fields) =>
      dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: "sts_notes" },
        {
          fields: fields.map(field =>
            made.has(String(field.name)) ? field : { ...field, default: "x" }
          ),
        }
      ),
    store: async (t, values) => {
      await t.nextly.create({ collection: "sts_notes", data: values } as never);
    },
    read: async t => {
      const found = await t.nextly.find({ collection: "sts_notes" } as never);
      return (found.items[0] ?? {}) as Record<string, unknown>;
    },
  };
}

const PATHS: readonly SavePath[] = [
  {
    name: "a collection's Builder apply",
    kind: "collection",
    slug: "sts_posts",
    table: "dc_sts_posts",
    registry: "dynamic_collections",
    create: async (_t, fields) => {
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: "sts_posts", label: "sts_posts", fields }
      );
    },
    save: async (t, fields, answers) =>
      dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: "sts_posts" },
        {
          fields,
          confirmed: true,
          schemaVersion: await versionOf(t, "dynamic_collections", "sts_posts"),
          ...answers,
        }
      ),
    store: async (t, values) => {
      await t.nextly.create({ collection: "sts_posts", data: values } as never);
    },
    read: async t => {
      const found = await t.nextly.find({ collection: "sts_posts" } as never);
      return (found.items[0] ?? {}) as Record<string, unknown>;
    },
  },
  {
    name: "a Single's Builder apply",
    kind: "single",
    slug: "sts_hero",
    table: "single_sts_hero",
    registry: "dynamic_singles",
    create: async (_t, fields) => {
      await dispatchSingles(
        "createSingle",
        {},
        { slug: "sts_hero", label: "sts_hero", fields }
      );
    },
    save: async (t, fields, answers) =>
      dispatchSingles(
        "applySingleSchemaChanges",
        { slug: "sts_hero" },
        {
          fields,
          confirmed: true,
          schemaVersion: await versionOf(t, "dynamic_singles", "sts_hero"),
          ...answers,
        }
      ),
    store: async (t, values) => {
      // A Single's first write replaces whatever is stored, so it names no version.
      await t.nextly.updateSingle({
        slug: "sts_hero",
        data: { ...values, _overwrite: true },
      } as never);
    },
    read: async t =>
      (await t.nextly.findSingle({ slug: "sts_hero" } as never)) as Record<
        string,
        unknown
      >,
  },
  {
    name: "a field group's Builder apply",
    kind: "fieldGroup",
    slug: "sts_card",
    table: "fg_sts_card",
    registry: "dynamic_field_groups",
    create: async (_t, fields) => {
      await dispatchComponents(
        "createComponent",
        {},
        { slug: "sts_card", label: "sts_card", fields }
      );
    },
    save: async (t, fields, answers) =>
      dispatchComponents(
        "applyComponentSchemaChanges",
        { slug: "sts_card" },
        {
          fields,
          confirmed: true,
          schemaVersion: await versionOf(t, "dynamic_field_groups", "sts_card"),
          ...answers,
        }
      ),
  },
  {
    name: "the Single schema save",
    kind: "single",
    slug: "sts_banner",
    table: "single_sts_banner",
    registry: "dynamic_singles",
    create: async (_t, fields) => {
      await dispatchSingles(
        "createSingle",
        {},
        { slug: "sts_banner", label: "sts_banner", fields }
      );
    },
    save: (_t, fields) =>
      dispatchSingles("updateSingleSchema", { slug: "sts_banner" }, { fields }),
    store: async (t, values) => {
      // A Single's first write replaces whatever is stored, so it names no version.
      await t.nextly.updateSingle({
        slug: "sts_banner",
        data: { ...values, _overwrite: true },
      } as never);
    },
    read: async t =>
      (await t.nextly.findSingle({ slug: "sts_banner" } as never)) as Record<
        string,
        unknown
      >,
  },
  {
    // The admin's update of an untranslated collection, adding fields: its own file.
    name: "a collection's update (its migration file)",
    kind: "collection",
    slug: "sts_items",
    table: "dc_sts_items",
    registry: "dynamic_collections",
    create: async (_t, fields) => {
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: "sts_items", label: "sts_items", fields }
      );
    },
    save: (_t, fields) =>
      dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: "sts_items" },
        { fields }
      ),
    store: async (t, values) => {
      await t.nextly.create({ collection: "sts_items", data: values } as never);
    },
    read: async t => {
      const found = await t.nextly.find({ collection: "sts_items" } as never);
      return (found.items[0] ?? {}) as Record<string, unknown>;
    },
  },
  pushedUpdate(),
];

/**
 * Fail the first statement matching `pattern`, on the adapter, on a transaction, or among those
 * the development push sends, before it runs. Returns how many statements it failed.
 */
function failStatement(
  t: TestNextly,
  pattern: RegExp,
  /** Which matching statement to fail: the first by default, or a later one. */
  nth = 1,
  /**
   * Commit what the connection holds before failing, as MySQL does before it runs any schema
   * statement, so row changes before a failing one stay.
   */
  commitFirst = false
): () => number {
  let failed = 0;
  let met = 0;
  /** Whether `statement` is the one to fail, counting it as failed. */
  const failsHere = (statement: string): boolean => {
    if (failed > 0 || !pattern.test(statement)) return false;
    met += 1;
    if (met < nth) return false;
    failed += 1;
    return true;
  };
  const refuse = async (
    statement: string,
    run: (sql: string) => Promise<unknown>
  ): Promise<void> => {
    if (!failsHere(statement)) return;
    if (commitFirst) await run("COMMIT");
    throw new Error(`injected failure: ${statement}`);
  };
  const adapter = t.adapter;
  const executeQuery = adapter.executeQuery.bind(adapter);
  vi.spyOn(adapter, "executeQuery").mockImplementation(
    async (statement, params) => {
      await refuse(statement, sql => executeQuery(sql));
      return executeQuery(statement, params);
    }
  );
  const transaction = adapter.transaction.bind(adapter);
  vi.spyOn(adapter, "transaction").mockImplementation((work, options) =>
    transaction(
      tx =>
        work(
          new Proxy(tx, {
            get(target, key) {
              if (key === "execute") {
                return async (
                  statement: string,
                  params?: Parameters<TransactionContext["execute"]>[1]
                ) => {
                  await refuse(statement, sql => target.execute(sql));
                  return target.execute(statement, params);
                };
              }
              const value: unknown = Reflect.get(target, key);
              return typeof value === "function" ? value.bind(target) : value;
            },
          })
        ),
      options
    )
  );
  // The push runs its statements through its own executor on a Drizzle transaction the adapter
  // does not see: each is sent alone, so the ones before a failing statement run as they would.
  const run = DrizzleStatementExecutor.prototype.executeStatements;
  vi.spyOn(
    DrizzleStatementExecutor.prototype,
    "executeStatements"
  ).mockImplementation(async function (
    this: DrizzleStatementExecutor,
    tx: unknown,
    statements: string[]
  ) {
    for (const statement of statements) {
      await refuse(statement, sql => run.call(this, tx, [sql]));
      await run.call(this, tx, [statement]);
    }
  });
  return () => failed;
}

/** A statement of the file that adds `column` to `table`, in any dialect's quoting. */
const adding = (table: string, column: string) =>
  new RegExp(`${table}["\`]?\\s.*ADD (COLUMN )?["\`]${column}["\`]`);

/** What a save answered: the error it was refused with, or that it went through. */
async function outcomeOf(
  attempt: Promise<unknown>
): Promise<{ failed: true; error: unknown } | { failed: false }> {
  try {
    const answer = await attempt;
    // A dispatcher may answer a failure as a response rather than throw it.
    if (answer instanceof Response && !answer.ok) {
      return { failed: true, error: await answer.json() };
    }
    return { failed: false };
  } catch (error) {
    return { failed: true, error };
  }
}

/** One change a stopped save's failure names: the field, what the save asked of it, and whether it applied. */
interface NamedChange {
  field: string;
  change: "add" | "drop" | "rename" | "retype" | "settings";
  applied: boolean;
  /** A rename's old name. */
  from?: string;
}

/**
 * The changes the failure names, from a thrown `NextlyError`'s public data or the error envelope a
 * response carries, each kept to what the report promises and ordered by field, so a change named
 * twice, missing or extra fails the comparison; undefined where the failure names none.
 */
function namedChanges(error: unknown): NamedChange[] | undefined {
  const changes = NextlyError.is(error)
    ? (error.publicData as { changes?: unknown } | undefined)?.changes
    : (error as { error?: { data?: { changes?: unknown } } }).error?.data
        ?.changes;
  if (!Array.isArray(changes)) return undefined;
  return (changes as NamedChange[])
    .map(({ field, change, applied, from }) => ({
      field,
      change,
      applied,
      ...(from === undefined ? {} : { from }),
    }))
    .sort((a, b) => a.field.localeCompare(b.field));
}

/** The message a failure is told with: a thrown `NextlyError`'s, or a response's error envelope's. */
function messageOf(error: unknown): string {
  if (NextlyError.is(error)) return error.publicMessage;
  return String(
    (error as { error?: { message?: unknown } }).error?.message ?? error
  );
}

/** Every file below `dir`, relative to it. */
function filesBelow(dir: string): string[] {
  const found: string[] = [];
  const walk = (at: string, prefix: string) => {
    if (!existsSync(at)) return;
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory())
        walk(join(at, entry.name), `${prefix}${entry.name}/`);
      else found.push(`${prefix}${entry.name}`);
    }
  };
  walk(dir, "");
  return found.sort();
}

describe.each(getConfiguredTestDialects())(
  "a Builder save that stops at a step (%s)",
  (dialect: TestDialect) => {
    const history = () => join(basePath, HISTORY);

    /**
     * Boot in development, as the Builder runs, over the shared folder: on the earlier layout, or
     * with `perLanguage` keeping translatable values per language, as every installation does.
     */
    async function boot({
      perLanguage = false,
    }: { perLanguage?: boolean } = {}): Promise<TestNextly> {
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        dialect,
        basePath,
        db: { migrationsDir: HISTORY, uiSchemaFile: DEFINITION },
        ...(perLanguage ? { perLanguageStorage: true } : {}),
      });
      return current;
    }

    /** The columns `table` has in the database `t` runs on. */
    async function liveColumns(
      t: TestNextly,
      table: string
    ): Promise<string[]> {
      const live = await introspectLiveSnapshot(
        t.adapter.getDrizzle(),
        t.adapter.dialect,
        [table]
      );
      return (live.tables.find(each => each.name === table)?.columns ?? [])
        .map(column => column.name)
        .sort();
    }

    /** The record that a save of the entity is in progress, as the database holds it. */
    async function recordOf(
      t: TestNextly,
      path: SavePath
    ): Promise<{ definitionAfter?: string; files?: string[] } | undefined> {
      const entry = await new MetaService(t.adapter, consoleLogger).getEntry(
        `builder-save-in-progress:${path.kind}:${path.slug}`
      );
      return entry.present
        ? (entry.value as { definitionAfter?: string; files?: string[] })
        : undefined;
    }

    /** The field names the registry row records for the entity. */
    async function registryFields(
      t: TestNextly,
      path: SavePath
    ): Promise<string[]> {
      clearRegistryRowCache();
      const [row] = await t.adapter.select<{ fields: unknown }>(path.registry, {
        columns: ["fields"],
        where: { and: [{ column: "slug", op: "=", value: path.slug }] },
      });
      const fields = (
        typeof row?.fields === "string" ? JSON.parse(row.fields) : row?.fields
      ) as { name?: string }[] | undefined;
      return (fields ?? []).map(field => String(field.name)).sort();
    }

    /** The registry row's stored fields, as saved, and its schema hash. */
    async function storedRowOf(
      t: TestNextly,
      path: SavePath
    ): Promise<{ fields: unknown; schemaHash: unknown }> {
      clearRegistryRowCache();
      const [row] = await t.adapter.select<{
        fields: unknown;
        schemaHash: unknown;
      }>(path.registry, {
        columns: ["fields", "schemaHash"],
        where: { and: [{ column: "slug", op: "=", value: path.slug }] },
      });
      return {
        fields:
          typeof row?.fields === "string"
            ? JSON.parse(row.fields)
            : row?.fields,
        schemaHash: row?.schemaHash,
      };
    }

    /** The registry row's migration status. */
    async function migrationStatusOf(
      t: TestNextly,
      path: SavePath
    ): Promise<unknown> {
      clearRegistryRowCache();
      const [row] = await t.adapter.select<{ migrationStatus: unknown }>(
        path.registry,
        {
          columns: ["migrationStatus"],
          where: { and: [{ column: "slug", op: "=", value: path.slug }] },
        }
      );
      return row?.migrationStatus;
    }

    /** The field names the definition file records for the entity. */
    function definedFields(path: SavePath): string[] {
      const file = join(basePath, DEFINITION);
      if (!existsSync(file)) return [];
      type Entity = { slug: string; fields: { name?: string }[] };
      const definition = JSON.parse(readFileSync(file, "utf8")) as Record<
        string,
        unknown
      >;
      // Collections, Singles and field groups are each a list of entities by slug.
      const entity = Object.values(definition)
        .filter((each): each is Entity[] => Array.isArray(each))
        .flat()
        .find(each => each.slug === path.slug);
      return (entity?.fields ?? [])
        .map((field: { name?: string }) => String(field.name))
        .sort();
    }

    /** The files the ledger records applied. */
    async function appliedFiles(t: TestNextly): Promise<string[]> {
      const repo = new SchemaEventsRepository(
        t.adapter.getDrizzle() as never,
        t.adapter.dialect
      );
      return (await repo.listFileApplies())
        .filter(row => row.status === "applied")
        .map(row => String(row.filename))
        .sort();
    }

    /** The columns the snapshot written beside `sqlFile` records for `table`. */
    function snapshotColumns(sqlFile: string, table: string): string[] {
      const name = sqlFile.replace(/\.sql$/, ".snapshot.json");
      const content = readFileSync(join(history(), "meta", name), "utf8");
      const { snapshot } = parseSnapshotFile(content, name);
      return (snapshot.tables.find(each => each.name === table)?.columns ?? [])
        .map(column => column.name)
        .sort();
    }

    /** `nextly migrate` over the folder, on the database `t` runs on. */
    function migrated(t: TestNextly) {
      const adapter = t.adapter as unknown as DrizzleAdapter;
      return migrateCore({
        extensionSchema: undefined,
        dialect: adapter.getCapabilities().dialect,
        db: adapter.getDrizzle(),
        adapter: adapter as never,
        migrationsDir: history(),
        logger: createLogger({ quiet: true }),
        lockMode: "fail-fast",
        consent: NO_CONSENT,
        interactive: false,
      } as never);
    }

    /**
     * Replay the folder on an empty database and compare `table` with the development
     * database's, which `expected` holds.
     */
    async function expectReplayGives(
      path: SavePath,
      expected: string[]
    ): Promise<void> {
      await current?.destroy();
      current = undefined;
      vi.unstubAllEnvs();
      const fresh = await boot();
      await migrated(fresh);
      expect(
        await liveColumns(fresh, path.table),
        "the folder replayed on an empty database"
      ).toEqual(expected);
    }

    // Turning Draft/Published on adds the column that records when an entry was first published,
    // then the status column: columns of the system, not fields, which the judgement of a stopped
    // save (`judgeStoppedSave`) does not name. Stopped between the two, the save's file runs in one
    // transaction on PostgreSQL and SQLite, rolled back whole; on MySQL the first column stays, and
    // the save is refused as part-way, its file kept, for `nextly migrate:resolve`.
    const drafts = {
      name: "Draft/Published",
      table: "dc_sts_drafts",
    } as SavePath;

    /** Turn Draft/Published on for the collection, as the admin's update sends it. */
    const turnOn = () =>
      dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: "sts_drafts" },
        { fields: [text("heading")], status: true }
      );

    /** Whether the registry records Draft/Published on for the collection. */
    async function statusRegistered(t: TestNextly): Promise<boolean> {
      clearRegistryRowCache();
      const [row] = await t.adapter.select<{ status: unknown }>(
        "dynamic_collections",
        {
          columns: ["status"],
          where: { and: [{ column: "slug", op: "=", value: "sts_drafts" }] },
        }
      );
      return row?.status === true || Number(row?.status) === 1;
    }

    /**
     * A collection holding an entry whose update turning Draft/Published on stopped at its status
     * column: the save's answer, and the migration files it left beside the ones before it.
     */
    async function stoppedTurningOn(t: TestNextly) {
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name: "sts_drafts", label: "sts_drafts", fields: [text("heading")] }
      );
      await t.nextly.create({
        collection: "sts_drafts",
        data: { heading: "Hello" },
      } as never);
      const folderBefore = filesBelow(history());
      const failed = failStatement(t, adding(drafts.table, "status"));

      const outcome = await outcomeOf(turnOn());

      expect(failed(), "no statement adding `status` was met").toBe(1);
      vi.restoreAllMocks();
      vi.stubEnv("NODE_ENV", "development");
      const left = filesBelow(history()).filter(
        f => f.endsWith(".sql") && !folderBefore.includes(f)
      );
      return { outcome, left };
    }

    /** The collection with Draft/Published on, whole: both columns, the registry, every file applied. */
    async function expectTurnedOnWhole(t: TestNextly): Promise<void> {
      const after = await liveColumns(t, drafts.table);
      expect(after).toEqual(
        expect.arrayContaining(["first_published_at", "status"])
      );
      expect(await statusRegistered(t)).toBe(true);
      const applied = await appliedFiles(t);
      expect(
        filesBelow(history()).filter(
          f => f.endsWith(".sql") && !f.includes("/") && !applied.includes(f)
        )
      ).toEqual([]);
      expect(
        (await t.nextly.find({ collection: "sts_drafts" } as never)).items
      ).toEqual([expect.objectContaining({ heading: "Hello" })]);
      await expectReplayGives(drafts, after);
    }

    it.skipIf(dialect === "mysql")(
      "a collection's update turning Draft/Published on, stopped at its status column, rolls back whole and saves again whole",
      async () => {
        const t = await boot();
        const { outcome, left } = await stoppedTurningOn(t);

        expect(outcome.failed, "the save was reported as going through").toBe(
          true
        );
        const live = await liveColumns(t, drafts.table);
        expect(live).not.toContain("first_published_at");
        expect(live).not.toContain("status");
        expect(left, "the files of a save that changed nothing").toEqual([]);

        const again = await outcomeOf(turnOn());

        expect(
          again.failed ? messageOf(again.error) : undefined,
          "the save again"
        ).toBeUndefined();
        await expectTurnedOnWhole(t);
      },
      300_000
    );

    /**
     * On MySQL, the stopped save's refusal and the next save's: each names the kept file and
     * `nextly migrate:resolve`, and nothing is recorded, adopted or undone.
     */
    async function refusedAsPartWay(t: TestNextly): Promise<string> {
      const { outcome, left } = await stoppedTurningOn(t);
      expect(outcome.failed, "the save was reported as going through").toBe(
        true
      );
      // The staging: the first column committed before the failing statement ran.
      const live = await liveColumns(t, drafts.table);
      expect(live).toContain("first_published_at");
      expect(live).not.toContain("status");
      expect(left, "the save's kept file").toHaveLength(1);
      const file = left[0]!;
      expect(outcome.failed && messageOf(outcome.error)).toMatch(
        new RegExp(`${file} failed part-way.*nextly migrate:resolve`, "s")
      );
      expect(await appliedFiles(t)).not.toContain(file);
      expect(await statusRegistered(t)).toBe(false);

      const again = await outcomeOf(turnOn());

      expect(again.failed, "the save again went through").toBe(true);
      expect(again.failed && messageOf(again.error)).toMatch(
        new RegExp(`${file} has an unresolved attempt.*migrate:resolve`, "s")
      );
      expect(await liveColumns(t, drafts.table)).toEqual(live);
      expect(await appliedFiles(t)).not.toContain(file);
      return file;
    }

    /** `nextly migrate:resolve` on `file`, as the command runs it, verified against its snapshot. */
    function resolveFile(
      t: TestNextly,
      file: string,
      mode: "applied" | "failed-cleanup"
    ) {
      const content = () => readFileSync(join(history(), file), "utf8");
      return resolveMigration({
        mode,
        filename: file,
        dialect,
        repo: new SchemaEventsRepository(
          t.adapter.getDrizzle() as never,
          dialect
        ),
        fileExists: () => Promise.resolve(existsSync(join(history(), file))),
        loadTargetSnapshot: async () => {
          const name = file.replace(/\.sql$/, ".snapshot.json");
          const { snapshot } = parseSnapshotFile(
            readFileSync(join(history(), "meta", name), "utf8"),
            name
          );
          return {
            ...snapshot,
            tables: snapshot.tables.filter(each => each.name === drafts.table),
          };
        },
        marksNoTransaction: () =>
          Promise.resolve(marksNoTransaction(content())),
        fileChecksum: () => Promise.resolve(checksumOf(content())),
        introspectLive: () =>
          introspectLiveSnapshot(t.adapter.getDrizzle(), t.adapter.dialect, [
            drafts.table,
          ]),
      });
    }

    it.runIf(dialect === "mysql")(
      "a collection's update turning Draft/Published on, stopped at its status column, is refused as part-way, and after `--failed-cleanup` `nextly migrate` turns it on whole",
      async () => {
        const t = await boot();
        const file = await refusedAsPartWay(t);

        // The statements that ran reversed by hand, the attempt cleaned up, and the file run again.
        await t.adapter.executeQuery(
          `ALTER TABLE \`${drafts.table}\` DROP COLUMN \`first_published_at\``
        );
        await resolveFile(t, file, "failed-cleanup");
        await migrated(t);

        expect(await appliedFiles(t)).toContain(file);
        // The save asked again has nothing left to do.
        const again = await outcomeOf(turnOn());
        expect(
          again.failed ? messageOf(again.error) : undefined,
          "the save again"
        ).toBeUndefined();
        await expectTurnedOnWhole(t);
      },
      300_000
    );

    it.runIf(dialect === "mysql")(
      "a collection's update turning Draft/Published on, stopped at its status column, is refused as part-way, and once finished by hand and resolved applied is on whole",
      async () => {
        const t = await boot();
        const file = await refusedAsPartWay(t);

        // The file's remaining statements run by hand, and the file marked applied.
        const statements = splitSqlStatements(
          parseSqlSections(readFileSync(join(history(), file), "utf8")).upSql
        )
          .map(statement => statement.trim())
          .filter(statement => statement.length > 0);
        const remaining = statements.slice(
          statements.findIndex(statement =>
            adding(drafts.table, "status").test(statement)
          )
        );
        expect(remaining.length, statements.join("\n")).toBeGreaterThan(0);
        for (const statement of remaining) {
          await t.adapter.executeQuery(statement);
        }
        await resolveFile(t, file, "applied");

        expect(await appliedFiles(t)).toContain(file);
        const again = await outcomeOf(turnOn());
        expect(
          again.failed ? messageOf(again.error) : undefined,
          "the save again"
        ).toBeUndefined();
        await expectTurnedOnWhole(t);
      },
      300_000
    );

    // Where values are kept per language a save that stops while its process lives is not judged: it
    // is left as it stopped, its file as written and recorded nowhere, for `nextly migrate:resolve`.
    // Asked of the roads that settle such a stop at all there: the update a push applies, and the
    // Single schema save. The Builder's own apply hands no settle where the registry row is written
    // after the file.
    it
      .runIf(dialect === "mysql")
      .each(["a collection's update (the push)", "the Single schema save"])(
      "%s, kept per language, stopped at its second addition while its process lives, is not judged: its file stays as written",
      async name => {
        const path = PATHS.find(each => each.name === name)!;
        // Shared, so the save changes the main table alone, in one file.
        const shared = (field: string) => ({
          ...text(field),
          localized: false,
        });
        const t = await boot({ perLanguage: true });
        await path.create(t, [shared("heading")]);
        const folderBefore = filesBelow(history());
        const failed = failStatement(t, adding(path.table, "beta"));
        vi.mocked(judgeStoppedSave).mockClear();

        const outcome = await outcomeOf(
          path.save(t, [shared("heading"), shared("alpha"), shared("beta")])
        );

        expect(failed(), "no statement adding `beta` was met").toBe(1);
        expect(outcome.failed, "the save was reported as going through").toBe(
          true
        );
        expect(
          await liveColumns(t, path.table),
          "the first addition stayed"
        ).toContain("alpha");
        expect(
          vi.mocked(judgeStoppedSave),
          "what applied was judged"
        ).not.toHaveBeenCalled();
        const written = filesBelow(history()).filter(
          file => file.endsWith(".sql") && !folderBefore.includes(file)
        );
        expect(written, "the save's one file").toHaveLength(1);
        const up = readFileSync(join(history(), written[0]!), "utf8").split(
          "-- DOWN"
        )[0]!;
        expect(up, "both additions, as it was written").toMatch(/alpha/);
        expect(up, "both additions, as it was written").toMatch(/beta/);
        expect(await appliedFiles(t), "recorded applied").not.toContain(
          written[0]
        );
      },
      300_000
    );

    describe.each(PATHS)("$name", path => {
      beforeEach(() => {
        vi.mocked(judgeStoppedSave).mockClear();
      });
      // Settled to what applied, the save writes another definition than the one it set out to:
      // its record says so first, so a process stopped after that write leaves a record a later
      // settle judges against what is on disk, not the shape first asked for.
      (keepsPartWay(dialect) && path.push !== true ? it : it.skip)(
        "brings its record to the applied shape before the definition is written to it",
        async () => {
          const t = await boot();
          await path.create(t, [text("heading")]);
          const definitionFile = join(basePath, DEFINITION);
          const onDisk = () =>
            existsSync(definitionFile)
              ? readFileSync(definitionFile, "utf8")
              : null;
          // Each change to the save's record, with the definition as it stood at that moment.
          const amended: { definitionAfter?: string; then: string | null }[] =
            [];
          const compareAndSet = MetaService.prototype.compareAndSet;
          vi.spyOn(MetaService.prototype, "compareAndSet").mockImplementation(
            async function (
              this: MetaService,
              ...args: Parameters<MetaService["compareAndSet"]>
            ) {
              if (args[0].startsWith("builder-save-in-progress:")) {
                amended.push({
                  definitionAfter: (args[2] as { definitionAfter?: string })
                    .definitionAfter,
                  then: onDisk(),
                });
              }
              return compareAndSet.apply(this, args);
            }
          );
          const failed = failStatement(t, adding(path.table, "beta"));

          const outcome = await outcomeOf(
            path.save(t, [text("heading"), text("alpha"), text("beta")])
          );

          expect(failed(), "no statement adding `beta` was met").toBe(1);
          expect(outcome.failed, "the save was reported as going through").toBe(
            true
          );
          const settled = onDisk();
          expect(definedFields(path), "the definition").toEqual([
            "alpha",
            "heading",
          ]);
          // The first change that gave the record the applied shape came before the definition held it.
          const first = amended.find(a => a.definitionAfter === settled);
          expect(
            first,
            "the record never held the applied shape"
          ).toBeDefined();
          expect(
            first?.then,
            "the record took it only once the definition was written"
          ).not.toBe(settled);
        },
        300_000
      );

      (keepsPartWay(dialect) ? it : it.skip)(
        "stopped at its second addition, keeps the first: one file for it, recorded applied, the definition and the registry at that shape",
        async () => {
          const t = await boot();
          await path.create(t, [text("heading")]);
          await path.store?.(t, { heading: "Hello" });
          const folderBefore = filesBelow(history());
          const appliedBefore = await appliedFiles(t);
          const failed = failStatement(t, adding(path.table, "beta"));

          const outcome = await outcomeOf(
            path.save(t, [text("heading"), text("alpha"), text("beta")])
          );

          expect(failed(), "no statement adding `beta` was met").toBe(1);
          expect(
            vi.mocked(judgeStoppedSave),
            "the stop was never judged"
          ).toHaveBeenCalled();
          vi.restoreAllMocks();
          vi.stubEnv("NODE_ENV", "development");
          // The staging: `alpha`'s statement committed before `beta`'s failed.
          const live = await liveColumns(t, path.table);
          expect(live, "`alpha` was not added before `beta` failed").toContain(
            "alpha"
          );
          expect(live).not.toContain("beta");

          expect(outcome.failed, "the save was reported as going through").toBe(
            true
          );
          if (!outcome.failed) return;

          // Each property of the settled save is checked on its own, so a failure lists them all.
          // One file and its snapshot, holding `alpha`'s addition alone.
          const written = filesBelow(history()).filter(
            f => !folderBefore.includes(f)
          );
          const sql = written.filter(f => f.endsWith(".sql"));
          expect(sql, "the save's files").toHaveLength(1);
          expect(
            written.filter(f => f.endsWith(".snapshot.json")),
            "the save's snapshots"
          ).toHaveLength(1);
          const up = readFileSync(join(history(), sql[0]!), "utf8").split(
            "-- DOWN"
          )[0]!;
          expect.soft(up, "the file's UP").toMatch(adding(path.table, "alpha"));
          expect.soft(up, "the file's UP").not.toMatch(/["`]beta["`]/);
          expect
            .soft(snapshotColumns(sql[0]!, path.table), "the snapshot")
            .toEqual(live);
          expect
            .soft(await appliedFiles(t), "the ledger")
            .toEqual([...appliedBefore, sql[0]!].sort());

          // The definition and the registry describe the tables as they are.
          expect
            .soft(definedFields(path), "the definition")
            .toEqual(["alpha", "heading"]);
          expect
            .soft(await registryFields(t, path), "the registry row")
            .toEqual(["alpha", "heading"]);
          if (path.read !== undefined) {
            expect.soft(await path.read(t)).toMatchObject({ heading: "Hello" });
          }
          if (path.push === true) {
            // The update's row records what landed as applied, not the request.
            expect
              .soft(await migrationStatusOf(t, path), "the row's status")
              .toBe("applied");
            // Its schema hash is the one of the fields it holds, not of those asked for.
            const stored = await storedRowOf(t, path);
            expect
              .soft(stored.schemaHash, "the row's schema hash")
              .toBe(
                calculateSchemaHash(
                  stored.fields as Parameters<typeof calculateSchemaHash>[0]
                )
              );
            // This process's running shape reaches what landed: a value written to `alpha`
            // through the API is read back.
            await path.store?.(t, { heading: "Second", alpha: "Landed" });
            const found = (await t.nextly.find({
              collection: path.slug,
            } as never)) as { items: Record<string, unknown>[] };
            expect
              .soft(
                found.items.map(item => item.alpha),
                "`alpha` read through the API"
              )
              .toContain("Landed");
          }
          // The failure names each change the save asked for, as applied or not.
          expect(namedChanges(outcome.error), "the report").toEqual([
            { field: "alpha", change: "add", applied: true },
            { field: "beta", change: "add", applied: false },
          ]);

          // `nextly migrate` finds nothing to run, and the next save adds the rest.
          await migrated(t);
          expect(await appliedFiles(t)).toEqual(
            [...appliedBefore, sql[0]!].sort()
          );
          await path.save(t, [text("heading"), text("alpha"), text("beta")]);
          expect(await registryFields(t, path)).toEqual([
            "alpha",
            "beta",
            "heading",
          ]);
          const after = await liveColumns(t, path.table);
          expect(after).toContain("beta");
          // Two files now, the stopped save's and the next one's, each recorded applied.
          const saved = filesBelow(history()).filter(
            f => f.endsWith(".sql") && !folderBefore.includes(f)
          );
          expect(saved).toHaveLength(2);
          const appliedNow = await appliedFiles(t);
          expect(saved.filter(f => !appliedNow.includes(f))).toEqual([]);

          await expectReplayGives(path, after);
        },
        300_000
      );

      // A save whose settings name a field (the title it uses, say) is settled only where the
      // definition with what landed still holds: one naming a field that did not land is left as
      // it stopped, for `nextly migrate:resolve`, and the definition still loads.
      (keepsPartWay(dialect) && path.push === true ? it : it.skip)(
        "whose title names the field that did not land, is not settled, keeps its files and still loads",
        async () => {
          const t = await boot();
          await path.create(t, [text("heading")]);
          const folderBefore = filesBelow(history());
          const appliedBefore = await appliedFiles(t);
          const failed = failStatement(t, adding(path.table, "beta"));

          const outcome = await outcomeOf(
            dispatchCollections(
              {} as ServiceContainer,
              "updateCollection",
              { collectionName: path.slug },
              {
                // Each added field states a default, which fills the entries already there and
                // keeps the update on the push, as `pushedUpdate`'s saves do.
                fields: [
                  text("heading"),
                  { ...text("alpha"), default: "x" },
                  { ...text("beta"), default: "x" },
                ],
                useAsTitle: "beta",
              }
            )
          );

          expect(failed(), "no statement adding `beta` was met").toBe(1);
          vi.restoreAllMocks();
          vi.stubEnv("NODE_ENV", "development");
          // The staging: `alpha`'s statement committed before `beta`'s failed.
          const live = await liveColumns(t, path.table);
          expect(live, "`alpha` was not added before `beta` failed").toContain(
            "alpha"
          );
          expect(live).not.toContain("beta");
          expect(outcome.failed, "the save was reported as going through").toBe(
            true
          );
          if (!outcome.failed) return;
          // Not settled: the stopped file kept, recorded nowhere, the row as before.
          const sql = filesBelow(history()).filter(
            f => f.endsWith(".sql") && !folderBefore.includes(f)
          );
          expect(sql, "the save's files").toHaveLength(1);
          expect(
            readFileSync(join(history(), sql[0]!), "utf8").split("-- DOWN")[0]
          ).toMatch(/["`]beta["`]/);
          expect
            .soft(await appliedFiles(t), "the ledger")
            .toEqual(appliedBefore);
          expect
            .soft(await registryFields(t, path), "the registry row")
            .toEqual(["heading"]);
          // The definition still loads.
          await expect(
            loadUiSchema({ projectRoot: basePath, uiSchemaFile: DEFINITION }),
            "the definition"
          ).resolves.toBeDefined();
        },
        300_000
      );

      // The push drops a column holding data only on the dialog's answer for it, which these
      // saves do not send: on the push its drops are judged by the push's own tests.
      it.runIf(keepsPartWay(dialect) && path.push !== true)(
        "stopped at an addition after a drop committed, stops naming the dropped field and keeps reading the rest",
        async () => {
          const t = await boot();
          await path.create(t, [text("heading"), number("old_note")]);
          await path.store?.(t, { heading: "Hello", old_note: 7 });
          const folderBefore = filesBelow(history());
          const failed = failStatement(t, adding(path.table, "beta"));

          // Offered as a rename, answered as the drop and the addition it is.
          const outcome = await outcomeOf(
            path.save(
              t,
              [text("heading"), text("beta")],
              notRenamed(path.table, "old_note", "beta")
            )
          );

          expect(failed(), "no statement adding `beta` was met").toBe(1);
          vi.restoreAllMocks();
          vi.stubEnv("NODE_ENV", "development");
          const live = await liveColumns(t, path.table);
          // The staging: the drop ran before the addition that failed.
          expect(
            live,
            "`old_note` was not dropped before `beta` failed"
          ).not.toContain("old_note");

          expect(outcome.failed).toBe(true);
          if (!outcome.failed) return;
          const sql = filesBelow(history()).filter(
            f => f.endsWith(".sql") && !folderBefore.includes(f)
          );
          expect(sql, "the save's files").toHaveLength(1);
          expect
            .soft(snapshotColumns(sql[0]!, path.table), "the snapshot")
            .toEqual(live);
          expect
            .soft(definedFields(path), "the definition")
            .toEqual(["heading"]);
          expect
            .soft(await registryFields(t, path), "the registry row")
            .toEqual(["heading"]);
          if (path.read !== undefined) {
            const entry = await path.read(t);
            expect.soft(entry).toMatchObject({ heading: "Hello" });
            expect.soft(entry).not.toHaveProperty("old_note");
          }
          expect(namedChanges(outcome.error), "the report").toEqual([
            { field: "beta", change: "add", applied: false },
            { field: "old_note", change: "drop", applied: true },
          ]);

          await expectReplayGives(path, live);
        },
        300_000
      );

      // Settling removes the stopped file before it writes the replacement: overtaken by another
      // writer before any of the replacement is in place, it puts the stopped file back, so no
      // history the ledger names is lost.
      it.runIf(keepsPartWay(dialect) && path.push !== true)(
        "overtaken while it settles, before its replacement is in place, puts the stopped file back",
        async () => {
          const restoreBounds = setWriterHoldBounds({
            waitMs: 30_000,
            leaseSeconds: 1,
            renewMs: 600_000,
          });
          try {
            const t = await boot();
            await path.create(t, [text("heading"), number("old_note")]);
            await path.store?.(t, { heading: "Hello", old_note: 7 });
            const folderBefore = filesBelow(history());
            const failed = failStatement(t, adding(path.table, "beta"));
            let overtaken = false;
            // The first file written once the statement has failed: the settle's replacement.
            settleStall.at = async written => {
              if (overtaken || failed() === 0) return;
              if (!written.startsWith(history()) || !written.endsWith(".tmp")) {
                return;
              }
              overtaken = true;
              await new Promise(resolve => setTimeout(resolve, 1_200));
              const other = await acquireWriterHold({
                migrationsDir: history(),
                command: "migrate:create",
                whenHeld: "wait",
              });
              await other.release();
            };

            // Offered as a rename, answered as the drop and the addition it is.
            const outcome = await outcomeOf(
              path.save(
                t,
                [text("heading"), text("beta")],
                notRenamed(path.table, "old_note", "beta")
              )
            );
            settleStall.at = undefined;

            expect(failed(), "no statement adding `beta` was met").toBe(1);
            expect(
              overtaken,
              "the settle never stalled on its replacement"
            ).toBe(true);
            expect(outcome.failed).toBe(true);
            // The stopped file is back, the only one the save left.
            const sql = filesBelow(history()).filter(
              f => f.endsWith(".sql") && !folderBefore.includes(f)
            );
            expect(sql, "the stopped save's file, put back").toHaveLength(1);
            // And the record that the save is in progress describes it again: the shape the save
            // asked for, not the applied one the settle took it to before it wrote.
            expect(
              (await recordOf(t, path))?.definitionAfter,
              "the record's definition, put back"
            ).toContain('"beta"');
          } finally {
            settleStall.at = undefined;
            restoreBounds();
          }
        },
        300_000
      );

      // Overtaken once its replacement's file is in place, the settle leaves the stopped file set
      // aside for the stop to be settled again, and the record goes back to describing that stop.
      it.runIf(keepsPartWay(dialect) && path.push !== true)(
        "overtaken once its replacement's file is in place, keeps the stop aside and puts the record back",
        async () => {
          const restoreBounds = setWriterHoldBounds({
            waitMs: 30_000,
            leaseSeconds: 1,
            renewMs: 600_000,
          });
          try {
            const t = await boot();
            await path.create(t, [text("heading"), number("old_note")]);
            await path.store?.(t, { heading: "Hello", old_note: 7 });
            const folderBefore = filesBelow(history());
            const failed = failStatement(t, adding(path.table, "beta"));
            let overtaken = false;
            // The definition's write once the statement has failed: the settle writes it after its
            // replacement's files are in place.
            settleStall.at = async path_ => {
              if (overtaken || failed() === 0) return;
              if (!path_.includes("builder.json") || !path_.endsWith(".tmp")) {
                return;
              }
              overtaken = true;
              await new Promise(resolve => setTimeout(resolve, 1_200));
              const other = await acquireWriterHold({
                migrationsDir: history(),
                command: "migrate:create",
                whenHeld: "wait",
              });
              await other.release();
            };

            const outcome = await outcomeOf(
              path.save(
                t,
                [text("heading"), text("beta")],
                notRenamed(path.table, "old_note", "beta")
              )
            );
            settleStall.at = undefined;

            expect(failed(), "no statement adding `beta` was met").toBe(1);
            expect(overtaken, "the settle never stalled after its file").toBe(
              true
            );
            expect(outcome.failed).toBe(true);
            // The kept-aside answer, not the put-back one: the replacement was in place.
            expect(
              outcome.failed ? messageOf(outcome.error) : "",
              "the stop kept set aside"
            ).toMatch(/was kept, set aside/);
            expect(
              (await recordOf(t, path))?.definitionAfter,
              "the record's definition, put back"
            ).toContain('"beta"');
            // Nor does it name the replacement left in the folder as the save's.
            const replacement = filesBelow(history()).filter(
              f => f.endsWith(".sql") && !folderBefore.includes(f)
            );
            expect(
              replacement.length,
              "the replacement left in place"
            ).toBeGreaterThan(0);
            expect(
              (await recordOf(t, path))?.files ?? [],
              "the record's files"
            ).not.toEqual(expect.arrayContaining([replacement[0]]));
          } finally {
            settleStall.at = undefined;
            restoreBounds();
          }
        },
        300_000
      );

      // As above: the push drops a column holding data only on the dialog's answer for it.
      it.runIf(keepsPartWay(dialect) && path.push !== true)(
        "whose second drop fails after the first committed, names that column again with its values readable",
        async () => {
          const t = await boot();
          await path.create(t, [text("heading"), text("old_a"), text("old_b")]);
          await path.store?.(t, {
            heading: "Hello",
            old_a: "Kept a",
            old_b: "Kept b",
          });
          const folderBefore = filesBelow(history());
          // The file drops before it adds, so the step before a failing drop is another drop.
          const failed = failStatement(
            t,
            new RegExp(
              `${path.table}["\`]?\\s.*DROP (COLUMN )?["\`]old_[ab]["\`]`
            ),
            2
          );

          const outcome = await outcomeOf(
            path.save(t, [text("heading")], dropsConfirmed(["old_a", "old_b"]))
          );

          expect(failed(), "no second drop was met").toBe(1);
          vi.restoreAllMocks();
          vi.stubEnv("NODE_ENV", "development");
          const live = await liveColumns(t, path.table);
          // The staging: one of the two drops committed before the other failed.
          const kept = ["old_a", "old_b"].filter(name => live.includes(name));
          expect(kept, "not exactly one drop committed").toHaveLength(1);
          const keptName = kept[0]!;
          const droppedName = keptName === "old_a" ? "old_b" : "old_a";

          expect(outcome.failed).toBe(true);
          if (!outcome.failed) return;
          const sql = filesBelow(history()).filter(
            f => f.endsWith(".sql") && !folderBefore.includes(f)
          );
          expect(sql, "the save's files").toHaveLength(1);
          expect
            .soft(snapshotColumns(sql[0]!, path.table), "the snapshot")
            .toEqual(live);
          expect
            .soft(definedFields(path), "the definition")
            .toEqual(["heading", keptName]);
          expect
            .soft(await registryFields(t, path), "the registry row")
            .toEqual(["heading", keptName]);
          if (path.read !== undefined) {
            const entry = await path.read(t);
            expect.soft(entry).toMatchObject({
              heading: "Hello",
              [keptName]: keptName === "old_a" ? "Kept a" : "Kept b",
            });
            expect.soft(entry).not.toHaveProperty(droppedName);
          }
          expect(namedChanges(outcome.error), "the report").toEqual(
            [
              { field: droppedName, change: "drop", applied: true },
              { field: keptName, change: "drop", applied: false },
            ].sort((a, b) => a.field.localeCompare(b.field))
          );

          await expectReplayGives(path, live);
        },
        300_000
      );

      it.runIf(!keepsPartWay(dialect))(
        "stopped at its second addition, rolls back whole and records no step",
        async () => {
          const t = await boot();
          await path.create(t, [text("heading")]);
          const folderBefore = filesBelow(history());
          const appliedBefore = await appliedFiles(t);
          const columnsBefore = await liveColumns(t, path.table);
          const failed = failStatement(t, adding(path.table, "beta"));

          const outcome = await outcomeOf(
            path.save(t, [text("heading"), text("alpha"), text("beta")])
          );

          expect(failed(), "no statement adding `beta` was met").toBe(1);
          expect(
            vi.mocked(judgeStoppedSave),
            "a save that rolled back whole was judged for what applied"
          ).not.toHaveBeenCalled();
          vi.restoreAllMocks();
          expect(outcome.failed).toBe(true);
          if (!outcome.failed) return;
          expect(namedChanges(outcome.error), "the report").toBeUndefined();
          expect(await liveColumns(t, path.table)).toEqual(columnsBefore);
          expect(filesBelow(history())).toEqual(folderBefore);
          expect(await appliedFiles(t)).toEqual(appliedBefore);
          expect(definedFields(path)).toEqual(["heading"]);
          expect(await registryFields(t, path)).toEqual(["heading"]);
        },
        300_000
      );

      (keepsPartWay(dialect) ? it : it.skip)(
        "whose settle fails at its ledger write, is put back as it stopped, recorded in progress, and reports the stop first",
        async () => {
          const t = await boot();
          await path.create(t, [text("heading")]);
          const folderBefore = filesBelow(history());
          const failed = failStatement(t, adding(path.table, "beta"));
          // Once the save's own statement failed, the ledger refuses the settle's record of what
          // applied.
          const markApplied = SchemaEventsRepository.prototype.markApplied;
          vi.spyOn(
            SchemaEventsRepository.prototype,
            "markApplied"
          ).mockImplementation(async function (
            this: SchemaEventsRepository,
            ...args: Parameters<typeof markApplied>
          ) {
            if (failed() > 0) {
              throw new NextlyError({
                code: "NEXTLY_MIGRATION_CONCURRENT_RUN",
                publicMessage: "Another run recorded the file first.",
              });
            }
            return markApplied.apply(this, args);
          });

          const outcome = await outcomeOf(
            path.save(t, [text("heading"), text("alpha"), text("beta")])
          );

          expect(failed(), "no statement adding `beta` was met").toBe(1);
          expect(
            vi.mocked(judgeStoppedSave),
            "the stop was never judged"
          ).toHaveBeenCalled();
          vi.restoreAllMocks();
          vi.stubEnv("NODE_ENV", "development");
          expect(outcome.failed).toBe(true);
          if (!outcome.failed) return;
          // The stop's own failure first, then the settle's, never the settle's alone. Through the
          // push the stop is told as the push's failure, through a file as the file's.
          expect(messageOf(outcome.error)).toMatch(
            path.push === true
              ? /^(?!Recording).+ Recording what of it applied failed too, so the save stays recorded as in progress, to be settled again: Another run recorded the file first\.$/s
              : /failed part-way, and the statements before the failure stayed applied: .*Recording what of it applied failed too, so the save stays recorded as in progress, to be settled again: Another run recorded the file first\.$/s
          );
          expect(namedChanges(outcome.error), "a report").toBeUndefined();
          // The stopped file, its snapshot and the definition as the save left them, and no
          // replacement: the stop stays as it was for `nextly migrate:resolve`.
          const written = filesBelow(history()).filter(
            f => !folderBefore.includes(f)
          );
          const sql = written.filter(f => f.endsWith(".sql"));
          expect(sql, "the save's files").toHaveLength(1);
          expect(
            written.filter(f => f.endsWith(".snapshot.json")),
            "the save's snapshots"
          ).toHaveLength(1);
          expect(
            readFileSync(join(history(), sql[0]!), "utf8").split("-- DOWN")[0]
          ).toMatch(/["`]beta["`]/);
          expect(definedFields(path), "the definition").toEqual([
            "alpha",
            "beta",
            "heading",
          ]);
          // Its record that it is in progress stays, for the next settle.
          const record = await new MetaService(
            t.adapter,
            consoleLogger
          ).getEntry(`builder-save-in-progress:${path.kind}:${path.slug}`);
          expect(record.present, "the record that it is in progress").toBe(
            true
          );
        },
        300_000
      );
    });

    describe.each(PATHS.filter(path => path.push !== true))(
      "$name, whose settle fails at its registry write",
      path => {
        it.runIf(dialect === "mysql")(
          "records nothing of the settle, is put back as it stopped, and reports the stop first",
          async () => {
            const t = await boot();
            await path.create(t, [text("heading")]);
            const folderBefore = filesBelow(history());
            const appliedBefore = await appliedFiles(t);
            const failed = failStatement(t, adding(path.table, "beta"));
            // Once the save's own statement failed, the registry write that records the settle fails.
            registryRefused.when = () => failed() > 0;

            const outcome = await outcomeOf(
              path.save(t, [text("heading"), text("alpha"), text("beta")])
            );

            expect(failed(), "no statement adding `beta` was met").toBe(1);
            registryRefused.when = () => false;
            vi.restoreAllMocks();
            vi.stubEnv("NODE_ENV", "development");
            expect(outcome.failed).toBe(true);
            if (!outcome.failed) return;
            expect(messageOf(outcome.error)).toMatch(
              /failed part-way, and the statements before the failure stayed applied: .*Recording what of it applied failed too/s
            );
            // Nothing of the settle recorded: the ledger as before, the registry at the old shape.
            expect
              .soft(await appliedFiles(t), "the ledger")
              .toEqual(appliedBefore);
            expect
              .soft(await registryFields(t, path), "the registry row")
              .toEqual(["heading"]);
            // The stopped file, its snapshot and the definition as the save left them.
            const written = filesBelow(history()).filter(
              f => !folderBefore.includes(f)
            );
            const sql = written.filter(f => f.endsWith(".sql"));
            expect(sql, "the save's files").toHaveLength(1);
            expect(
              written.filter(f => f.endsWith(".snapshot.json")),
              "the save's snapshots"
            ).toHaveLength(1);
            expect(
              readFileSync(join(history(), sql[0]!), "utf8").split("-- DOWN")[0]
            ).toMatch(/["`]beta["`]/);
            expect(definedFields(path), "the definition").toEqual([
              "alpha",
              "beta",
              "heading",
            ]);
          },
          300_000
        );
      }
    );

    // A delete of the rows a field made required has no value for runs as a row change on MySQL,
    // which commits it before the next schema statement runs. Where that statement then fails, the
    // rows are gone and the table's shape is as it was: the runner recorded a statement it made
    // durable, so the save is kept as partly applied, never withdrawn, and the next start's settle
    // keeps its file and its record rather than reading the unchanged shape as nothing applied.
    it.runIf(dialect === "mysql")(
      "a collection save whose delete committed before its schema statement failed keeps its file through the next start's settle",
      async () => {
        const path = PATHS[0]!;
        const t = await boot();
        await path.create(t, [text("heading"), text("note")]);
        await path.store?.(t, { heading: "Kept", note: "n" });
        await path.store?.(t, { heading: "Deleted" });
        const folderBefore = filesBelow(history());
        // The statement making `note` required, which runs after the delete: MySQL commits the
        // delete before it runs any schema statement, and the statement then fails.
        const failed = failStatement(t, /EXECUTE nextly_ddl/, 1, true);

        const outcome = await outcomeOf(
          dispatchCollections(
            {} as ServiceContainer,
            "applySchemaChanges",
            { collectionName: path.slug },
            {
              fields: [
                text("heading"),
                { name: "note", type: "text", required: true },
              ],
              confirmed: true,
              schemaVersion: await versionOf(t, path.registry, path.slug),
              eventResolutions: [
                {
                  kind: "delete_nonconforming",
                  eventId: `add_not_null_with_nulls:${path.table}.note`,
                },
              ],
            }
          )
        );

        expect(failed(), "no statement making `note` required was met").toBe(1);
        vi.restoreAllMocks();
        vi.stubEnv("NODE_ENV", "development");
        expect(outcome.failed).toBe(true);
        // The staging: the delete committed before the schema statement failed.
        const rows = await t.adapter.executeQuery<{ heading: string }>(
          `SELECT heading FROM ${path.table} ORDER BY heading`
        );
        expect(
          (rows as Array<{ heading: string }>).map(r => r.heading),
          "the delete did not commit before `note` was made required"
        ).toEqual(["Kept"]);
        const sql = filesBelow(history()).filter(
          f => f.endsWith(".sql") && !folderBefore.includes(f)
        );
        expect(sql, "the save's files").toHaveLength(1);
        const applied = await appliedFiles(t);
        const record = await recordOf(t, path);
        expect(record, "the failed save's record").toBeDefined();

        // The next development start, over the same database and folder.
        const settled = await settleLeftSaves({
          adapter: t.adapter as unknown as DrizzleAdapter,
          projectRoot: basePath,
          migrationsDir: history(),
          logger: { info: () => undefined, warn: () => undefined },
          writeRegistry: settleRegistryWriter(
            t.adapter as unknown as DrizzleAdapter
          ),
        });

        expect(settled.map(s => s.outcome)).not.toContain("none");
        // Left as it stands, its record kept for a settle that can tell what its rows did.
        expect(settled.find(s => s.slug === path.slug)?.outcome).toBe("left");
        expect(await recordOf(t, path), "its record stays").toEqual(record);
        expect(
          filesBelow(history()).filter(
            f => f.endsWith(".sql") && !folderBefore.includes(f)
          ),
          "the file the delete ran from"
        ).toEqual(sql);
        expect(await appliedFiles(t), "nothing recorded applied").toEqual(
          applied
        );
      },
      300_000
    );

    // A fill runs as a row change on MySQL, which commits as it runs: rows it filled before a
    // later statement failed are changed whatever the table's shape reads as, so the save is not
    // judged from its shape. It keeps its files, as before, and names no report.
    it.runIf(dialect === "mysql")(
      "a collection save carrying a fill that stopped after the fill committed keeps its files and is not judged",
      async () => {
        const path = PATHS[0]!;
        const t = await boot();
        await path.create(t, [text("heading"), text("note")]);
        await path.store?.(t, { heading: "Hello" });
        const folderBefore = filesBelow(history());
        vi.mocked(judgeStoppedSave).mockClear();
        // The statement making `note` required, which runs after its fill: MySQL commits the
        // fill before it runs any schema statement, and the statement then fails.
        const failed = failStatement(t, /EXECUTE nextly_ddl/, 1, true);

        const outcome = await outcomeOf(
          dispatchCollections(
            {} as ServiceContainer,
            "applySchemaChanges",
            { collectionName: path.slug },
            {
              fields: [
                text("heading"),
                { name: "note", type: "text", required: true },
                text("beta"),
              ],
              confirmed: true,
              schemaVersion: await versionOf(t, path.registry, path.slug),
              resolutions: {
                note: { action: "provide_default", value: "Filled" },
              },
            }
          )
        );

        expect(failed(), "no statement making `note` required was met").toBe(1);
        expect(
          vi.mocked(judgeStoppedSave),
          "a save whose fill committed was judged from its shape"
        ).not.toHaveBeenCalled();
        vi.restoreAllMocks();
        vi.stubEnv("NODE_ENV", "development");
        // The staging: the fill committed before `beta`'s statement failed.
        expect(
          await path.read?.(t),
          "the fill did not commit before `note` was made required"
        ).toMatchObject({ note: "Filled" });
        expect(outcome.failed).toBe(true);
        if (!outcome.failed) return;
        expect(namedChanges(outcome.error), "a report").toBeUndefined();
        // Its file is kept as written, for `nextly migrate:resolve`.
        const sql = filesBelow(history()).filter(
          f => f.endsWith(".sql") && !folderBefore.includes(f)
        );
        expect(sql, "the save's files").toHaveLength(1);
        expect(readFileSync(join(history(), sql[0]!), "utf8")).toMatch(
          /Filled/
        );
      },
      300_000
    );
  }
);
