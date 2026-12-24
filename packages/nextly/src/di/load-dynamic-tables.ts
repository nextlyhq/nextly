/**
 * Boot-time helper that reads `dynamic_collections`, `dynamic_singles`,
 * and `dynamic_components` rows and re-registers their runtime Drizzle
 * tables with the schema registry, so the framework can talk to those
 * tables on the very first request after a restart.
 *
 * This complements the dispatcher's create-time `registerDynamicSchema`
 * call — the dispatcher path keeps the resolver fresh in the current
 * Node process, but loses the registration after a restart. This boot
 * pass picks them back up by reading from the `dynamic_*` registry table.
 *
 * Extracted from `register.ts` so the contract can be unit-tested
 * directly without spinning up the full DI container.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { FieldConfig } from "../collections/fields/types";
import { isRemovedFromCode } from "../domains/dynamic-collections/services/removed-from-code";
import {
  isFieldGroupRegistry,
  resolveFieldGroupRegistryName,
  type FieldGroupRegistryName,
} from "../domains/field-groups/storage/resolve-storage-names";
import { storesPerLanguage } from "../domains/i18n/per-language-storage";
import { tableExistsAtStart } from "../domains/schema/pipeline/diff/start-catalog-scope";
import {
  configTheCodeOwns,
  configWithRecordedHandOvers,
  isCodeOwned,
} from "../domains/schema/pipeline/registered-collections";
import {
  builderWorkflowTarget,
  judgeWorkflowAttachments,
  type BuilderWorkflowTarget,
  type WorkflowJudgement,
} from "../domains/workflows/registry";
import { NextlyError } from "../errors/nextly-error";
import { STORAGE_FORMAT } from "../schemas/storage-format";

import type { StartRegistry } from "./start-reads";

/**
 * Row shape returned by the `SELECT table_name, fields, slug, status FROM
 * dynamic_<*>` queries this helper runs. `status` is optional because
 * `dynamic_components` doesn't have one — the SELECT branches by table.
 */
export type DynamicTableRow = {
  table_name: string;
  fields: string;
  slug: string;
  status?: boolean | number | null;
  /** The stored history setting, read for the workflows registry (`loadBuilderEntities`). */
  versions?: unknown;
  /** The review workflow a Builder entity names, where the registry has the column. */
  workflow?: string | null;
  /** The hash of the stored fields, read for the workflows registry (`loadBuilderEntities`). */
  schema_hash?: string | null;
  localized?: boolean | number | null;
  /**
   * Ownership, as the registry recorded it. These tables hold code-first and plugin-owned rows
   * alongside Builder-made ones, and the two are built by different creators that size a text
   * column differently — so a caller describing a column has to be able to tell them apart.
   */
  source?: string | null;
  locked?: boolean | number | null;
  /**
   * Where the row's definition came from. `demoted-from-code` on a Schema Builder row marks a
   * collection a demote handed over (`isHandedToBuilder`), whose code entry is then ignored.
   */
  config_path?: string | null;
};

/**
 * Read every row of `sourceTable` and call `register` for each. The
 * callback decides how to translate the row into a runtime Drizzle table
 * (Collections / Singles use `generateRuntimeSchema`; Components use
 * `FieldGroupSchemaService.generateRuntimeSchema`).
 *
 * Why an empty-field row still calls register: a freshly-created UI
 * Single is committed with `fields: []` and the user adds fields one
 * at a time in the Builder. The framework still needs the resolver to
 * know about the table so /api/singles/<slug> requests can find it.
 * The system columns (id/title/slug/timestamps/status) alone form a
 * valid Drizzle table — having no user-defined fields is NOT a reason
 * to skip registration.
 */
/** Why one row, or the read itself, produced no registration. */
export interface DynamicTableLoadFailure {
  scope: "read" | "row";
  /** The row's table, when a single row is at fault. */
  tableName?: string;
  error: unknown;
}

/**
 * What one pass over a registry table actually did.
 *
 * 🔴 Returned rather than signalled through callbacks, because this function
 * has THREE outcomes and used to collapse them into `Promise<void>`: the read
 * failed, some rows failed, or everything registered. Both swallows are RIGHT
 * for the caller they were written for — a fresh database has no registry table
 * yet, and one corrupt row must not cost every other dynamic table its
 * registration — and wrong for a caller that has just migrated, which must not
 * report a reload as done while an entity it registered is unaddressable.
 *
 * A caller that does not care ignores the value and keeps exactly the old
 * behaviour; a caller that does gets the evidence rather than inferring it from
 * silence. An earlier revision used an `onReadError` callback, which answered
 * only the first of the three and would have needed a second callback for the
 * second — two ad-hoc channels where the function has one outcome to describe.
 */
export interface DynamicTableLoadResult {
  /** How many rows registered a runtime schema. */
  registered: number;
  failures: DynamicTableLoadFailure[];
}

/** What a caller tells the loader about the configuration it runs under. */
export interface DynamicTableLoadOptions {
  /**
   * The slugs the running configuration declares for this registry's kind.
   *
   * Given, a row removed from code (`isRemovedFromCode`) is registered only while every table it owns exists: its
   * main table and, where it has translatable columns, its translation table. Registering a
   * localized entity creates a missing translation table, so registering one
   * whose tables a migration dropped would bring part of it back, empty. One
   * whose tables are all there is registered as before, so its rows can still
   * be read. Left out, every row registers, as for field groups.
   */
  declaredSlugs?: ReadonlySet<string>;
  /**
   * The registries a production start read once (`di/start-reads`). Given, the rows are taken
   * from there, with the columns this read would have selected, rather than read again.
   */
  registry?: StartRegistry;
}

/**
 * A registry's rows as a read of the columns `select` chooses would return them, taken from the
 * start's one reading of it (`di/start-reads`). `select` is told which columns the table has and
 * answers what the read would have selected, or undefined where that read would have failed for
 * a missing column. Undefined when the catalog does not describe the table, so the caller reads
 * it itself; a table that is not there fails as reading it failed.
 */
async function startRegistryRows(
  registry: StartRegistry,
  table: string,
  select: (has: (column: string) => boolean) => string[] | undefined
): Promise<DynamicTableRow[] | undefined> {
  const read = await registry.read(table);
  if (!read.exists) {
    throw NextlyError.internal({
      logContext: { reason: "registry-table-missing", table },
    });
  }
  const columns = read.columns;
  if (columns === undefined) return undefined;
  const selected = select(column => columns.has(column));
  if (selected === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "registry-column-missing", table },
    });
  }
  return (await read.rows()).map(
    row =>
      Object.fromEntries(
        selected.map(column => [column, row[column]])
      ) as DynamicTableRow
  );
}

/**
 * Whether every table a registry row owns exists: its main table, and its
 * translation table when it owns one.
 *
 * Whether it owns one is asked of the same specification that creates it. A
 * localized entity whose every field is shared has no translatable column, so
 * nothing ever creates its translation table, and requiring one would leave
 * its standing main table unregistered.
 */
async function ownedTablesExist(
  adapter: DrizzleAdapter,
  row: { slug: string; tableName: string },
  fields: unknown[],
  localized: boolean
): Promise<boolean> {
  if (!(await tableExistsAtStart(adapter, row.tableName))) return false;
  // Imported here, on the one path that needs it: only a removed entity whose
  // main table stands ever reaches this question.
  const { deriveCompanionSpec } = await import(
    "../domains/i18n/migration/derive-companion-spec"
  );
  const companion = deriveCompanionSpec({
    slug: row.slug,
    dbName: row.tableName,
    fields: fields as Parameters<typeof deriveCompanionSpec>[0]["fields"],
    dialect: adapter.getCapabilities().dialect,
    // Read only to seed existing rows; deciding whether a table exists reads
    // neither this nor the builder, which shape its columns.
    defaultLocale: "en",
    // It owns a companion where its translatable values are kept per language: translated, or
    // any entity under `experimental.perLanguageStorage`.
    collectionLocalized: storesPerLanguage({ localized }),
    builtBy: "codeFirst",
  });
  if (companion === null) return true;
  return await tableExistsAtStart(
    adapter,
    `${row.tableName}${STORAGE_FORMAT.companionSuffix}`
  );
}

export async function loadDynamicTables(
  adapter: DrizzleAdapter,
  sourceTable:
    | "dynamic_collections"
    | "dynamic_singles"
    | FieldGroupRegistryName,
  register: (
    tableName: string,
    fields: unknown[],
    hasStatus: boolean,
    localized: boolean,
    /**
     * Whether the Schema Builder owns this row, rather than code or a plugin. Passed because a
     * caller that emits DDL has to describe a column the way its creator built it, and these
     * tables hold both kinds. `undefined` where the registry is too old to say.
     */
    builderOwned: boolean | undefined,
    /** The entity's slug, which its content and history are addressed by. */
    slug: string
  ) => Promise<void>,
  options: DynamicTableLoadOptions = {}
): Promise<DynamicTableLoadResult> {
  // Components have no `status` column (they're not Draft/Published) — selecting it
  // would fail. They DO carry `localized` (i18n). Collections/singles carry both.
  // Asked under both registry spellings: the storage migration renames this
  // table, and comparing against the legacy name alone would add `status` to the
  // select the moment it has run.
  const hasStatusColumn = !isFieldGroupRegistry(sourceTable);

  // Every column this read wants, in the order it gives them up.
  //
  // A registry older than the code is missing the newest columns, and the read has to survive that:
  // letting the error reach the outer catch would disable EVERY dynamic table app-wide over one
  // absent column. Ownership is dropped first because it is the newest and the least costly to
  // lose — without it a caller describes a column the way the pipeline would, which is the reading
  // every code-first table already gets.
  //
  // Written as one projection with optional tiers rather than three hand-written statements, so the
  // column list and the table name are stated once and the rungs cannot drift apart.
  const required = ["table_name", "fields", "slug"];
  const optionalTiers = [
    hasStatusColumn ? ["status"] : [],
    ["localized"],
    ["source", "locked"],
  ].filter(tier => tier.length > 0);

  const candidateSelects = optionalTiers
    .map((_, dropped) => optionalTiers.slice(0, optionalTiers.length - dropped))
    .concat([[]])
    .map(
      tiers =>
        `SELECT ${[...required, ...tiers.flat()].join(", ")} FROM ${sourceTable}`
    );

  const readRows = async (): Promise<DynamicTableRow[]> => {
    // The longest run of tiers the registry has, as the selects below settle on.
    const shared = options.registry
      ? await startRegistryRows(options.registry, sourceTable, has => {
          if (!required.every(has)) return undefined;
          const selected = [...required];
          for (const tier of optionalTiers) {
            if (!tier.every(has)) break;
            selected.push(...tier);
          }
          return selected;
        })
      : undefined;
    if (shared !== undefined) return shared;
    let lastError: unknown;
    for (const sql of candidateSelects) {
      try {
        return await adapter.executeQuery<DynamicTableRow>(sql);
      } catch (err) {
        // Only a MISSING column may step down. A transient, permission, or genuinely-missing-table
        // error must propagate (to the outer catch) instead of being converted into a registration
        // with the wrong runtime schema for the table.
        const msg = err instanceof Error ? err.message : String(err);
        if (
          !/localized|source|locked|no such column|does not exist|unknown column/i.test(
            msg
          )
        ) {
          throw err;
        }
        lastError = err;
      }
    }
    throw lastError;
  };

  const result: DynamicTableLoadResult = { registered: 0, failures: [] };

  try {
    const rows = await readRows();

    for (const row of rows) {
      try {
        const fields =
          typeof row.fields === "string" ? JSON.parse(row.fields) : row.fields;

        if (!Array.isArray(fields)) {
          // Recorded rather than skipped in silence: the entity ends up
          // unregistered either way, and a caller that has just migrated must
          // not call that a completed reload.
          result.failures.push({
            scope: "row",
            tableName: String(row.table_name),
            error: new Error("stored `fields` is not an array"),
          });
          continue;
        }

        // Coerce dialect-specific representations into a JS boolean.
        // sqlite returns 0/1, postgres returns booleans, mysql may return
        // 0/1 as numbers — same dance as the registry deserializer.
        const hasStatus = row.status === 1 || row.status === true;
        const localized = row.localized === 1 || row.localized === true;
        // A removed entity whose tables are gone, wholly or in part, is left
        // unregistered: see `DynamicTableLoadOptions.declaredSlugs`.
        if (
          options.declaredSlugs !== undefined &&
          isRemovedFromCode(
            sourceTable === "dynamic_singles" ? "single" : "collection",
            row,
            options.declaredSlugs
          ) &&
          !(await ownedTablesExist(
            adapter,
            { slug: row.slug, tableName: row.table_name },
            fields,
            localized
          ))
        ) {
          continue;
        }
        // `undefined` when the registry could not report ownership at all, which is different from
        // reporting "not the Builder": the caller treats the unknown case as the pipeline's, the
        // same reading every code-first table already gets.
        const builderOwned =
          row.source === undefined && row.locked === undefined
            ? undefined
            : !isCodeOwned({
                source: row.source ?? undefined,
                locked: row.locked === 1 || row.locked === true,
              });
        await register(
          row.table_name,
          fields,
          hasStatus,
          localized,
          builderOwned,
          String(row.slug)
        );
        result.registered += 1;
      } catch (err) {
        // Still skipped rather than thrown: one row that cannot generate a
        // schema must not cost every other dynamic table its registration.
        // Recorded, so a caller that needs to know can ask.
        result.failures.push({
          scope: "row",
          tableName: String(row.table_name),
          error: err,
        });
      }
    }
  } catch (err) {
    // Dynamic table may not exist yet (fresh database), which is why this is
    // still swallowed rather than thrown.
    result.failures.push({ scope: "read", error: err });
  }

  return result;
}

/** Slug sets for the dynamic (Builder/UI + previously-synced) entities. */
export interface DynamicSlugSets {
  /** All dynamic entity slugs (collections + singles + components) — valid extend targets. */
  all: Set<string>;
  /** Dynamic collection slugs only — valid `relationTo` targets. */
  collections: Set<string>;
}

/**
 * Read the slugs of every dynamic collection/single/component from the DB
 * registry tables. Used at boot (P8) to resolve plugin `extend`/relation targets
 * that point at Builder-made entities — which the fold deferred because they
 * aren't code/plugin entities and aren't knowable until the DB is reachable.
 * Best-effort: a missing table (fresh DB) yields empty sets.
 */
export async function loadDynamicSlugs(
  adapter: DrizzleAdapter
): Promise<DynamicSlugSets> {
  const all = new Set<string>();
  const collections = new Set<string>();
  const read = async (
    table: "dynamic_collections" | "dynamic_singles" | FieldGroupRegistryName,
    into?: Set<string>
  ): Promise<void> => {
    try {
      const rows = await adapter.executeQuery<{ slug: string }>(
        `SELECT slug FROM ${table}`
      );
      for (const row of rows) {
        if (typeof row.slug === "string") {
          all.add(row.slug);
          into?.add(row.slug);
        }
      }
    } catch {
      // Table may not exist yet (fresh database) — leave the sets as-is.
    }
  };
  await read("dynamic_collections", collections);
  await read("dynamic_singles");
  try {
    await read(await resolveFieldGroupRegistryName(adapter));
  } catch {
    // Same contract as `read` itself: a catalog probe that cannot answer leaves
    // the sets as they are rather than failing the boot that called it.
  }
  return { all, collections };
}

/** A Builder entity loaded with everything the boot reconciler needs. */
export interface LoadedBuilderEntity {
  slug: string;
  tableName: string;
  /** Parsed `fields` JSON (user fields + any previously-persisted plugin fields). */
  fields: FieldConfig[];
  /** Draft/Published flag (collections/singles; always false for components). */
  status: boolean;
  /**
   * Whether the entity is marked translatable. Read so a column added to it at boot lands where
   * its values live (`storesPerLanguage`); false where the registry is too old to record it.
   */
  localized: boolean;
  /**
   * Who made the row: `ui` for the Schema Builder, `code`, or
   * `plugin:<name>`. A plugin scope reaches only the Builder's rows, and a
   * row an uninstalled plugin left behind still names that plugin.
   */
  source?: string;
  /**
   * Where the row's definition came from, where the registry records it. With `source`, it tells a
   * collection a demote handed to the Schema Builder (`isHandedToBuilder`): the checks a start, a
   * reload and `db:sync` make of the configuration leave such a collection's code entry out.
   */
  configPath?: string;
  /**
   * The stored history setting, as resolved (collections and Singles): what the workflows
   * registry judges whether a named workflow keeps the drafts it needs by. Absent on components.
   */
  versions?: { drafts?: { enabled?: boolean } } | null;
  /**
   * The review workflow the entity names, by slug (collections and Singles, where the registry
   * has the column); absent where it names none.
   */
  workflow?: string;
  /**
   * The hash of the stored fields (collections and Singles, where the registry has the column): a
   * workflow fallback for a refused attachment records it with the row's localized flag, so the
   * question asked of the entity tells the row it judged from one changed since
   * (`unjudgedBuilderWorkflow`).
   */
  schemaHash?: string;
}

/**
 * `config` as code still owns it (`configTheCodeOwns`), judged from the registry's collections as
 * the configuration checks read them (`loadBuilderEntities`): a collection a demote handed to the
 * Schema Builder is left out, so a pass reading the configuration's entities ignores its code entry
 * as the schema syncs do. A registry that cannot be read yields no rows, which leaves every entry
 * in.
 */
export async function configTheCodeOwnsIn<
  C extends Parameters<typeof configTheCodeOwns>[0],
>(adapter: DrizzleAdapter, config: C): Promise<C> {
  const registered = await loadBuilderEntities(adapter);
  return configTheCodeOwns(config, registered.collections);
}

/**
 * `config` with each collection a demote handed to the Schema Builder described by its registry row
 * (`configWithRecordedHandOvers`), for a compile of the extension schema. Reads the registry as the
 * configuration checks do (`loadBuilderEntities`); one that cannot be read yields no rows, which
 * leaves every entry as the configuration declares it.
 */
export async function configWithRecordedHandOversIn<
  C extends Parameters<typeof configWithRecordedHandOvers>[0],
>(adapter: DrizzleAdapter, config: C): Promise<C> {
  const registered = await loadBuilderEntities(adapter);
  return configWithRecordedHandOvers(config, registered.collections);
}

export interface LoadedBuilderEntities {
  collections: LoadedBuilderEntity[];
  singles: LoadedBuilderEntity[];
  components: LoadedBuilderEntity[];
  /**
   * The collection and Single registries a read could not read for a reason other than their not
   * being there: their entities above are unknown, not absent. Absent where every read landed. Work
   * that removes what the Builder's entities no longer name must not run on such a read.
   */
  unreadRegistries?: string[];
}

/**
 * The columns a registry read keeps where the registry has them, each independent of the others.
 * A registry too old to have one still yields its entities, without it.
 */
const OPTIONAL_REGISTRY_COLUMNS = ["localized", "source", "config_path"];

/**
 * The optional columns of a collection or Single registry: those every registry has, the review
 * workflow a Builder entity names, which a registry `nextly migrate` has not brought up to this
 * release yet lacks (its entities then name none), and the hash of its stored fields, which a
 * workflow fallback records. A field group has none, so its registry is never asked for one,
 * which would cost every read of it a refused statement first.
 */
const OPTIONAL_ENTITY_REGISTRY_COLUMNS = [
  ...OPTIONAL_REGISTRY_COLUMNS,
  "workflow",
  "schema_hash",
];

/**
 * Each set of the optional columns, as the `, a, b` a SELECT appends, largest first: a read keeps
 * every one the registry has, dropping only those it lacks.
 */
function optionalColumnTries(optional: readonly string[]): string[] {
  let sets: string[][] = [[]];
  for (const column of optional) {
    sets = [...sets, ...sets.map(set => [...set, column])];
  }
  return sets
    .sort((a, b) => b.length - a.length)
    .map(set => set.map(column => `, ${column}`).join(""));
}

/**
 * Every row of a registry table, with each of its optional columns (`optional`) where the
 * registry has it. Each is dropped only when the registry has no such column, so an older registry
 * still yields its entities rather than none; any other failure is not a missing column and is
 * thrown.
 */
async function readRegistryRows(
  adapter: DrizzleAdapter,
  table: string,
  columns: string,
  registry: StartRegistry | undefined,
  optional: readonly string[] = OPTIONAL_REGISTRY_COLUMNS
): Promise<DynamicTableRow[]> {
  // Each optional column kept where the registry has it, as the tries below settle on.
  const shared = registry
    ? await startRegistryRows(registry, table, has => {
        const required = columns.split(",").map(column => column.trim());
        if (!required.every(has)) return undefined;
        return [...required, ...optional.filter(has)];
      })
    : undefined;
  if (shared !== undefined) return shared;
  const tries = optionalColumnTries(optional);
  for (const [at, extra] of tries.entries()) {
    try {
      return await adapter.executeQuery<DynamicTableRow>(
        `SELECT ${columns}${extra} FROM ${table}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const missingColumn =
        /localized|source|config_path|workflow|no such column|does not exist|unknown column/i.test(
          msg
        );
      if (!missingColumn || at === tries.length - 1) throw err;
    }
  }
  return [];
}

/**
 * Load full Builder entities (slug + physical table name + parsed fields +
 * status) from the three `dynamic_*` registry tables. Used by the boot
 * reconciler (P8) to merge + materialize plugin contributions onto UI-Builder
 * entities. Best-effort: a missing table (fresh DB) yields an empty array, and
 * a row whose `fields` JSON is unparseable is skipped — same resilience as
 * {@link loadDynamicTables}.
 */
export async function loadBuilderEntities(
  adapter: DrizzleAdapter,
  /** The registries a production start read once, when it is one (`di/start-reads`). */
  registry?: StartRegistry,
  options: {
    /**
     * Throw where a collection or Single registry cannot be read for any reason but its not being
     * there, rather than answer none: for work that removes what the entities no longer name.
     */
    strict?: boolean;
  } = {}
): Promise<LoadedBuilderEntities> {
  const unread: string[] = [];
  /** Note `table` as unread, unless it is confirmed not there; throw for a strict read. */
  const unreadRegistry = async (table: string, error: unknown) => {
    if (await registryTableMissing(adapter, table)) return;
    unread.push(table);
    if (options.strict === true) throw error;
  };
  const read = async (
    table: "dynamic_collections" | "dynamic_singles" | FieldGroupRegistryName,
    hasStatusColumn: boolean
  ): Promise<LoadedBuilderEntity[]> => {
    const columns = hasStatusColumn
      ? "slug, table_name, fields, status, versions"
      : "slug, table_name, fields";
    try {
      const rows = await readRegistryRows(
        adapter,
        table,
        columns,
        registry,
        hasStatusColumn
          ? OPTIONAL_ENTITY_REGISTRY_COLUMNS
          : OPTIONAL_REGISTRY_COLUMNS
      );
      return rows.flatMap(row => builderEntityOfRow(row, hasStatusColumn));
    } catch (error) {
      // A table not there yet (a fresh database) has no entities. Any other failure leaves a
      // collection or Single registry's unknown: said, and thrown for a strict read.
      if (hasStatusColumn) await unreadRegistry(table, error);
      return [];
    }
  };

  // The registry NAME is resolved inside the same best-effort boundary as the
  // read it feeds. Resolving outside it turns a transient catalog failure — a
  // `listTables` blip, or a denied `lower_case_table_names` query on MySQL —
  // into a rejection that aborts service registration, where this helper's
  // whole contract is to answer with an empty list instead.
  const readComponents = async (): Promise<LoadedBuilderEntity[]> => {
    try {
      return await read(await resolveFieldGroupRegistryName(adapter), false);
    } catch {
      return [];
    }
  };

  const collections = await read("dynamic_collections", true);
  const singles = await read("dynamic_singles", true);
  return {
    collections,
    singles,
    components: await readComponents(),
    ...(unread.length > 0 ? { unreadRegistries: unread } : {}),
  };
}

/**
 * Whether a registry table is confirmed not to be there: asked of the catalog, and false where
 * the catalog cannot be read either, since that confirms nothing.
 */
async function registryTableMissing(
  adapter: DrizzleAdapter,
  table: string
): Promise<boolean> {
  try {
    return !(await adapter.tableExists(table));
  } catch {
    return false;
  }
}

/**
 * A stored history setting as a registry read returns it: a JSON string on SQLite and from a raw
 * read, an object elsewhere; null when there is none or it cannot be read. Exported for the
 * question asked of one Builder row (`unjudgedBuilderWorkflow`) and the row writes that follow it
 * (`workflowsFollowRowWrite`), so each reads the setting as a judgement does.
 */
export function storedVersions(
  value: unknown
): { drafts?: { enabled?: boolean } } | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return parsed !== null && typeof parsed === "object" ? parsed : null;
}

/**
 * The two sides the workflows registry judges, from the configuration and the registry's rows:
 * `config` as code still owns it (`configTheCodeOwns`), so a collection a demote handed to the
 * Schema Builder (`isHandedToBuilder`) is no longer judged as code's even while its old entry
 * remains; and the Builder's own collections and Singles, each row made in the Builder (or handed
 * to it) that the code does not own, with its fields (as `fieldsOf` gives them, plugin extensions
 * included, else as stored) and the workflow it names. A row whose source is code or a plugin is
 * the code's, and so is a Builder row whose slug a code entry has since taken.
 */
export function workflowSidesOf<
  C extends Parameters<typeof configTheCodeOwns>[0] & {
    singles?: ReadonlyArray<{ slug: string }>;
  },
>(
  config: C,
  rows: Pick<LoadedBuilderEntities, "collections" | "singles">,
  fieldsOf: {
    collections?: (slug: string) => FieldConfig[] | undefined;
    singles?: (slug: string) => FieldConfig[] | undefined;
  } = {}
): {
  config: C;
  builder: {
    collections: BuilderWorkflowTarget[];
    singles: BuilderWorkflowTarget[];
  };
} {
  const code = configTheCodeOwns(config, rows.collections);
  const owned = (entries: readonly unknown[] | undefined) =>
    new Set(
      (entries ?? []).flatMap(entry =>
        typeof entry === "object" &&
        entry !== null &&
        "slug" in entry &&
        typeof entry.slug === "string"
          ? [entry.slug]
          : []
      )
    );
  const targets = (
    list: readonly LoadedBuilderEntity[],
    codeOwns: ReadonlySet<string>,
    fields: ((slug: string) => FieldConfig[] | undefined) | undefined
  ) =>
    list
      .filter(
        row =>
          (row.source === undefined || row.source === "ui") &&
          !codeOwns.has(row.slug)
      )
      .map(row =>
        builderWorkflowTarget({
          ...row,
          fields: fields?.(row.slug) ?? row.fields,
        })
      );
  return {
    config: code,
    builder: {
      collections: targets(
        rows.collections,
        owned(code.collections),
        fieldsOf.collections
      ),
      singles: targets(rows.singles, owned(code.singles), fieldsOf.singles),
    },
  };
}

/**
 * The workflows judgement for `config` with the Schema Builder's collections and Singles as
 * `adapter`'s registry holds them: what a command that runs after `nextly migrate` wrote the rows
 * (the permissions it seeds, the review state it follows) and a reload judge, as a start does. A
 * registry that is not there holds no Builder entity; one that cannot be read throws, since what
 * follows this judgement removes the review state of every entity it leaves out.
 */
export async function judgeWorkflowsWithBuilderRows(
  adapter: DrizzleAdapter,
  config: Parameters<typeof judgeWorkflowAttachments>[0],
  configPath: string | null,
  source: Parameters<typeof judgeWorkflowAttachments>[2] = {}
): Promise<WorkflowJudgement> {
  // A strict read: these judgements are followed by work that removes the review state of every
  // entity they leave out, so an unreadable registry must stop it, never read as no entities.
  const rows = await loadBuilderEntities(adapter, undefined, { strict: true });
  const sides = workflowSidesOf(config, rows);
  return judgeWorkflowAttachments(
    sides.config,
    configPath,
    source,
    sides.builder
  );
}

/**
 * What the workflows registry reads of a collection's or Single's row: its history setting, the
 * workflow it names, and the hash of its stored fields. Nothing for a field group, which has none
 * of them.
 */
function workflowSettingsOf(
  row: DynamicTableRow,
  hasSettings: boolean
): Pick<LoadedBuilderEntity, "versions" | "workflow" | "schemaHash"> {
  if (!hasSettings) return {};
  return {
    versions: storedVersions(row.versions),
    ...(typeof row.workflow === "string" && row.workflow !== ""
      ? { workflow: row.workflow }
      : {}),
    ...(typeof row.schema_hash === "string"
      ? { schemaHash: row.schema_hash }
      : {}),
  };
}

/**
 * One registry row as the boot reconciler reads it, or none where its fields JSON is not a list or
 * cannot be read: the row is skipped, as `loadDynamicTables` skips it.
 */
function builderEntityOfRow(
  row: DynamicTableRow,
  hasStatusColumn: boolean
): LoadedBuilderEntity[] {
  let fields: unknown;
  try {
    fields =
      typeof row.fields === "string" ? JSON.parse(row.fields) : row.fields;
  } catch {
    return [];
  }
  if (!Array.isArray(fields)) return [];
  return [
    {
      slug: row.slug,
      tableName: row.table_name,
      fields,
      // Same dialect-boolean coercion as loadDynamicTables.
      status: row.status === 1 || row.status === true,
      localized: row.localized === 1 || row.localized === true,
      ...(typeof row.source === "string" ? { source: row.source } : {}),
      ...(typeof row.config_path === "string"
        ? { configPath: row.config_path }
        : {}),
      ...workflowSettingsOf(row, hasStatusColumn),
    },
  ];
}
