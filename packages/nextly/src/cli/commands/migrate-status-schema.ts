/**
 * `nextly migrate:status --schema`: every difference between the tables the database holds and the
 * schema the project declares, element by element: each table, column (its type, nullability and
 * default), index, unique, check and foreign key.
 *
 * The declared schema is read from the sources the migrations are written from, never from a copy,
 * and each part is judged as the command that makes it judges it:
 *
 * - Nextly's own tables, by the core reconcile of `nextly migrate`, read-only
 *   (`planCoreReconcile`, the plan `nextly migrate --dry-run` reads, here planned whatever its
 *   snapshot diff finds): each statement its push would run against this version's declaration (`getCoreSchema`, under the field-group registry name
 *   the database holds), and each column or table the database holds that the declaration no
 *   longer does. What the app and the plugins contribute to these tables rides the app's
 *   migrations, so it is judged with the app's tables below;
 * - every table the plugins and the app declare to the extension schema, compiled as boot compiles
 *   it (`compileExtensionSchema`), the source the plugins' migration modules are generated from;
 * - the app's collections, Singles and field groups as the next snapshot `migrate:create` writes
 *   would record them (`appMigrationInputs`, then the plan `migrate:create` makes).
 *
 * Those last two are compared with the database by the diff every migration command judges a
 * database with (`diffSnapshots`), from the live side to the declared one as an apply diffs, and
 * each difference is named as `nextly migrate` names drift (`toDriftItem`). The extension schema
 * is compiled over the field groups' stored names, and the app's inputs read what `nextly migrate`
 * reads of the database, so a site whose field groups moved to the current names compares them
 * under those names. The per-document columns `nextly migrate` adds itself, which the diff leaves
 * out, are compared from the step that adds them (`missingDocumentColumns`); a unique index the
 * database holds under a name Nextly does not manage is named unless it enforces a declared one. What Nextly keeps in a database on purpose
 * is not a difference: what a plugin taken out of the configuration added to another owner's
 * table, which the push and `nextly migrate` leave in place (`keptElements`), and the retired media
 * `sizes` column, which the core reconcile keeps until `nextly media remove-sizes --apply --drop`
 * drops it. A table the project does not declare is not compared, and neither is a translations
 * table, which no snapshot records.
 *
 * It only reads: the catalog, the schema owners' record and the files the configuration names.
 *
 * **Runtime restriction (F11):** CLI-only, as the command is: never imported from runtime code.
 *
 * @module cli/commands/migrate-status-schema
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { getTableName, isTable } from "drizzle-orm";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import { getDialectTablesForPush } from "../../database/index";
import { declaredFieldGroupStorage } from "../../domains/field-groups/services/field-group-stored-tables";
import { resolveRegistryNameFromCatalog } from "../../domains/field-groups/storage/resolve-storage-names";
import { configuredPluginNames } from "../../domains/schema/extension/active-schema";
import type { ExtensionSchema } from "../../domains/schema/extension/build-extension-schema";
import {
  coreContributions,
  withEntityContributions,
} from "../../domains/schema/extension/entity-contributions";
import { compileExtensionSchema } from "../../domains/schema/extension/publish";
import { planCoreReconcile } from "../../domains/schema/migrate/core-reconcile";
import { describeDeletion } from "../../domains/schema/migrate/data-loss-consent";
import { documentColumnTables } from "../../domains/schema/migrate/document-columns";
import { toDriftItem } from "../../domains/schema/migrate/drift-reconcile";
import {
  isNewDatabaseHistoryUnreadable,
  newDatabaseFieldGroupNaming,
} from "../../domains/schema/migrate/new-database-naming";
import { appInputsFromDatabase } from "../../domains/schema/migrate/refuse-unwritten-changes";
import { appMigrationInputs } from "../../domains/schema/migrate-create/app-migration-inputs";
import { tracking } from "../../domains/schema/migrate-create/app-stream";
import { buildInverseOperations } from "../../domains/schema/migrate-create/down-generator";
import {
  keptElements,
  pushElementOwners,
  withKeptElements,
} from "../../domains/schema/ownership/kept-elements";
import { readKeptPluginElements } from "../../domains/schema/ownership/recorded-plugins";
import { readingOthersElements } from "../../domains/schema/ownership/removed-elements";
import { planPending } from "../../domains/schema/pending/plan-pending";
import { systemColumnSpec } from "../../domains/schema/pipeline/diff/build-from-fields";
import { diffSnapshots } from "../../domains/schema/pipeline/diff/diff";
import {
  isManagedIndexName,
  keyedIndexes,
} from "../../domains/schema/pipeline/diff/index-util";
import { introspectLiveSnapshot } from "../../domains/schema/pipeline/diff/introspect-live";
import type {
  ColumnSpec,
  ContributedElements,
  IndexSpec,
  NextlySchemaSnapshot,
  Operation,
  TableSpec,
} from "../../domains/schema/pipeline/diff/types";
import { migrateStepColumnDescriptors } from "../../domains/schema/services/field-column-descriptor";
import { NextlyError } from "../../errors/nextly-error";
import {
  findCoreSchemaDrift,
  findMissingCoreTables,
} from "../../init/core-schema-drift";
import { isNextlyOwnedDocumentColumn } from "../../lib/system-columns";
import type { DeferredExtend } from "../../plugins/schema/apply-contributions";
import {
  declaredUniquesOf,
  type DeclaredUniques,
} from "../../schemas/_internal/drizzle-to-tablespec";
import { getCoreSchema, getCoreTableNames } from "../../schemas/core-schema";

/** One difference between a declared table and the database's. */
export interface SchemaDifference {
  /**
   * `+` the database holds it and the project does not declare it, `-` the project declares it
   * and the database lacks it, `?` both have it and it differs.
   */
  kind: "+" | "-" | "?";
  /** The table it is on. */
  table: string;
  /** What differs, naming the element. */
  detail: string;
}

/** What `--schema` found: how many declared tables it compared, and each difference. */
export interface SchemaComparison {
  tables: number;
  differences: SchemaDifference[];
}

/** Where the declared schema's warnings go: standard error under `--json`. */
interface SchemaLogger {
  warn(message: string): void;
  error(message: string): void;
}

/** What the declared schema is read from. */
export interface DeclaredSchemaArgs {
  config: SanitizedNextlyConfig;
  /** Plugin extends whose target is a Schema Builder entity, as the config loader left them. */
  deferredExtends?: DeferredExtend[];
  projectRoot: string;
  /** Absolute path to the app's migrations folder. */
  migrationsDir: string;
  dialect: SupportedDialect;
  logger: SchemaLogger;
}

/** The declared schema, in the parts the comparison composes once it has read the database. */
interface DeclaredParts {
  /** The compiled extension schema, or undefined where nothing declares one. */
  extensions: ExtensionSchema | undefined;
  /** Every table but Nextly's own: the extension tables, then the app's, later ones winning. */
  tables: Map<string, TableSpec>;
}

/**
 * Every table the plugins and the app declare beside Nextly's own: the compiled extension schema's
 * tables, then the app's as `migrate:create` would record them next, which hold the app's entities
 * with everything contributed to them. Thrown, as `migrate:create` throws it, where a declaration
 * cannot be compiled.
 */
async function declaredParts(
  args: DeclaredSchemaArgs & { adapter: DrizzleAdapter }
): Promise<DeclaredParts> {
  const { adapter, config, dialect, logger } = args;
  // Each field group's stored table and type column, as `nextly migrate` reads them before it
  // compiles, so a contribution to a group compiles against the table the group is in
  // (`fg_<slug>` on a site whose field-group storage moved to the current names).
  const fieldGroups = await declaredFieldGroupStorage(
    adapter,
    config.fieldGroups,
    () =>
      newDatabaseFieldGroupNaming({
        adapter,
        migrationsDir: args.migrationsDir,
      }).catch((error: unknown) => {
        if (isNewDatabaseHistoryUnreadable(error)) return undefined;
        throw error;
      })
  );
  const extensions = await compileExtensionSchema({
    ...(fieldGroups === undefined
      ? {}
      : {
          fieldGroupTables: fieldGroups.tables,
          fieldGroupTypeColumns: fieldGroups.typeColumns,
        }),
    dialect,
    plugins: config.plugins ?? [],
    config,
    logger,
  });
  const inputs = await appMigrationInputs({
    config,
    ...(args.deferredExtends === undefined
      ? {}
      : { deferredExtends: args.deferredExtends }),
    projectRoot: args.projectRoot,
    migrationsDir: args.migrationsDir,
    dialect,
    logger,
    // What the database says of the field groups' names and the entities' plugins, as
    // `nextly migrate` reads it before it compares the configuration with the migrations.
    ...appInputsFromDatabase(adapter, dialect),
  });
  const planned = await planPending({
    inputs,
    dialect,
    migrationsDir: args.migrationsDir,
    permissions: inputs.permissions,
    defaultLocale: config.localization?.defaultLocale,
    languageOrder: config.localization?.locales.map(locale => locale.code),
  });
  // `planRun` plans nothing only for a run that records a snapshot or moves field-group names,
  // neither of which this one is; an empty answer would read as "nothing declared".
  if (planned === null) {
    throw NextlyError.internal({
      logContext: { reason: "the app's declared schema was not planned" },
    });
  }
  const tables = new Map<string, TableSpec>();
  for (const spec of extensions?.specs ?? []) tables.set(spec.name, spec);
  for (const spec of planned.desiredSnapshot.tables) {
    tables.set(spec.name, spec);
  }
  return { extensions, tables };
}

/**
 * Nextly's own tables as this version declares them under `fieldGroupRegistryTable`, each with
 * what the app and the plugins contribute to it, and by table the names of those contributed
 * elements (`coreContributions`).
 */
function declaredCoreTables(args: {
  dialect: SupportedDialect;
  fieldGroupRegistryTable: string;
  extensions: ExtensionSchema | undefined;
}): {
  tables: TableSpec[];
  contributed: Map<string, ContributedElements>;
} {
  const { dialect, extensions } = args;
  const bare = getCoreSchema(dialect, {
    fieldGroupRegistryTable: args.fieldGroupRegistryTable,
  }).tables;
  return {
    tables: bare.map(table =>
      withEntityContributions(table, extensions, table, dialect)
    ),
    contributed: new Map(
      [...coreContributions(bare, extensions, dialect)].map(
        ([table, { names }]) => [table, names]
      )
    ),
  };
}

/** The table an operation is about. */
function tableOf(op: Operation): string {
  if (op.type === "add_table") return op.table.name;
  if (op.type === "rename_table") return op.toName;
  return op.tableName;
}

/**
 * Each unique index the database holds on a declared table that no declared index matches, whatever
 * its name, as the operation that names it (`add_index`, read declared to live: present in the
 * database). An index matches as the diff pairs them (`keyedIndexes`): the same columns in the same
 * order, unique, with the same predicate or expression, so a unique index under another name that
 * already enforces a declared one meets it. The diff leaves out a live index whose name Nextly does
 * not manage (`isManagedIndexName`), since a migration must never drop what it did not make; an
 * unmatched unique one still refuses rows the declaration accepts, so the comparison names it. A
 * non-unique one changes no answer the table gives and stays out, as it does for the diff. A table
 * whose declaration tracks no indexes is left to the diff, which compares none there either.
 */
function undeclaredUniqueIndexes(
  declared: NextlySchemaSnapshot,
  live: ReadonlyMap<string, TableSpec>
): Extract<Operation, { type: "add_index" }>[] {
  return declared.tables.flatMap(table => {
    const liveTable = live.get(table.name);
    if (liveTable?.indexes === undefined || table.indexes === undefined) {
      return [];
    }
    const declaredKeys = keyedIndexes(table.indexes, table.columns);
    return [...keyedIndexes(liveTable.indexes, liveTable.columns)]
      .filter(
        ([key, index]) =>
          index.unique &&
          !isManagedIndexName(index.name) &&
          !declaredKeys.has(key)
      )
      .map(([, index]) => ({
        type: "add_index" as const,
        tableName: table.name,
        index,
      }));
  });
}

/**
 * The per-document columns `nextly migrate` adds itself (`_revision`, `_changed_*`), which the diff
 * leaves out on every table because no migration file carries them (`isNextlyOwnedDocumentColumn`),
 * compared whole (type, default, nullability) by the same diff with them kept
 * (`DiffOptions.documentColumns`), as operations read declared to live:
 *
 * - on each content table among `compared`, against the step's own descriptors
 *   (`migrateStepColumnDescriptors`, as `systemColumnSpec` states them), over the tables the step
 *   covers (`documentColumnTables`, which `addDocumentColumns` reads too). A translations table is
 *   not among `compared`, as nowhere else here. Asked only where the database holds the
 *   registries: without them every core table is missing, which the core plan names;
 * - on each table compiled from the extension schema, which the step never touches, against its
 *   own declaration.
 */
async function documentColumnDifferences(args: {
  db: unknown;
  dialect: SupportedDialect;
  live: ReadonlyMap<string, TableSpec>;
  /** The declared tables this comparison reads, Nextly's own aside. */
  compared: ReadonlySet<string>;
  compiled: readonly TableSpec[];
}): Promise<Operation[]> {
  const { live } = args;
  const owned = (columns: readonly ColumnSpec[]) =>
    columns.filter(column => isNextlyOwnedDocumentColumn(column.name));
  const descriptors = migrateStepColumnDescriptors(args.dialect).map(
    systemColumnSpec
  );
  const contentTables = ["dynamic_collections", "dynamic_singles"].every(name =>
    live.has(name)
  )
    ? (
        await documentColumnTables({ db: args.db, dialect: args.dialect })
      ).filter(table => args.compared.has(table))
    : [];
  const declared: TableSpec[] = [
    ...contentTables.map(name => ({ name, columns: descriptors })),
    ...args.compiled.map(table => ({
      name: table.name,
      columns: owned(table.columns),
    })),
  ];
  const standing: TableSpec[] = declared.flatMap(table => {
    const liveTable = live.get(table.name);
    return liveTable === undefined
      ? []
      : [{ name: table.name, columns: owned(liveTable.columns) }];
  });
  const sides = {
    live: { tables: standing },
    declared: {
      tables: declared.filter(table => live.has(table.name)),
    },
  };
  return buildInverseOperations(
    diffSnapshots(sides.live, sides.declared, { documentColumns: true }),
    sides.live
  ).reverse();
}

/**
 * Whether a unique index on one of Nextly's own tables enforces something its Drizzle declaration
 * says, which the core snapshot cannot carry (`declaredUniquesOf`): an index or unique constraint
 * of that name, or, for an index with no predicate or expression, a unique constraint over the
 * same columns in the same order.
 */
function declaredOnCore(
  index: IndexSpec,
  uniques: DeclaredUniques | undefined
): boolean {
  if (uniques === undefined) return true;
  if (uniques.names.has(index.name)) return true;
  if ((index.where ?? "") !== "" || (index.expression ?? "") !== "") {
    return false;
  }
  return uniques.columnLists.some(
    columns =>
      columns.length === index.columns.length &&
      columns.every((column, at) => column === index.columns[at])
  );
}

/**
 * Where a declared table's primary key differs from the database's: which columns it holds, as
 * each column's `primaryKey` says, which the diff does not compare. Only on a table whose
 * declaration names its primary key, and never on Nextly's own, which the core plan judges.
 */
function primaryKeyDifferences(
  declared: readonly TableSpec[],
  live: ReadonlyMap<string, TableSpec>
): SchemaDifference[] {
  const keyOf = (table: TableSpec) =>
    table.columns
      .filter(column => column.primaryKey === true)
      .map(column => column.name);
  return declared.flatMap(table => {
    const liveTable = live.get(table.name);
    const declaredKey = keyOf(table);
    if (liveTable === undefined || declaredKey.length === 0) return [];
    const liveKey = keyOf(liveTable);
    if (
      liveKey.length === declaredKey.length &&
      liveKey.every(column => declaredKey.includes(column))
    ) {
      return [];
    }
    return [
      liveKey.length === 0
        ? {
            kind: "-" as const,
            table: table.name,
            detail: `primary key (${declaredKey.join(", ")}) on '${table.name}' absent from DB`,
          }
        : {
            kind: "?" as const,
            table: table.name,
            detail: `primary key on '${table.name}' is (${liveKey.join(", ")}) in DB, not (${declaredKey.join(", ")})`,
          },
    ];
  });
}

/** Whether an operation is about one of a table's contributed elements (`names`). */
function isContributed(op: Operation, names: ContributedElements): boolean {
  switch (op.type) {
    case "add_column":
      return names.columns.includes(op.column.name);
    case "drop_column":
    case "change_column_type":
    case "change_column_nullable":
    case "change_column_default":
    case "change_column_collation":
      return names.columns.includes(op.columnName);
    case "rename_column":
      return (
        names.columns.includes(op.fromColumn) ||
        names.columns.includes(op.toColumn)
      );
    case "add_index":
    case "drop_index":
      return names.indexes.includes(op.index.name);
    case "add_check":
    case "drop_check":
      return names.checks.includes(op.check.name);
    case "add_foreign_key":
    case "drop_foreign_key":
      return names.foreignKeys.includes(op.foreignKey.name);
    case "change_foreign_key_action":
      return names.foreignKeys.includes(op.constraintName);
    default:
      return false;
  }
}

/**
 * The table a statement of the core push changes, read from its text for the listing alone: the
 * name after `TABLE`, `ON` or `INTO`, without the `__new_` a SQLite rebuild's copy carries. Empty
 * where the statement names none.
 */
function statementTable(statement: string): string {
  const named =
    /\b(?:TABLE|ON|INTO)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?[`"]?(?:\w+[`"]?\.[`"]?)?(\w+)/i.exec(
      statement
    )?.[1] ?? "";
  return named.replace(/^__new_/, "");
}

/**
 * Where Nextly's own tables differ from this version's declaration, as the core reconcile of
 * `nextly migrate` plans its upgrade, read-only (`planCoreReconcile`, the plan `nextly migrate
 * --dry-run` reads): each statement its push would run, each column or table the database holds
 * that the core schema no longer declares, and the refusal of an upgrade it cannot plan. The core
 * declaration is the push's, so it is judged there rather than by the snapshot diff, which cannot
 * see every element the push makes (a serial's sequence, a unique constraint, a partial index).
 *
 * A push that could not plan the change element by element falls back to creating every core
 * table that is missing (`degraded`, the baseline of `withResolverCrashFallback`), so its
 * statements then name every table. There the differences are what the reconcile's own
 * completeness check names (`findMissingCoreTables`, `findCoreSchemaDrift`): each core table and
 * column the database lacks, or, where it lacks none, one line saying the tables differ.
 */
async function coreDifferences(args: {
  db: unknown;
  dialect: SupportedDialect;
  fieldGroupRegistryTable: string;
  extensions: ExtensionSchema | undefined;
  configuredPlugins: ReadonlySet<string>;
  /** Nextly's own tables as declared, without what is contributed to them. */
  declared: NextlySchemaSnapshot;
  /** The database's tables, Nextly's own among them. */
  live: NextlySchemaSnapshot;
}): Promise<SchemaDifference[]> {
  const { db, dialect, extensions } = args;
  const plan = await planCoreReconcile({
    db,
    dialect,
    // Asked of the push whatever the snapshot diff finds: the push reads elements the core
    // snapshot does not model (`planWithoutDiff`).
    planWithoutDiff: true,
    fieldGroupRegistryTable: args.fieldGroupRegistryTable,
    ...(extensions === undefined
      ? {}
      : {
          contributions: {
            entityColumns: extensions.entityColumns,
            entityIndexes: extensions.entityIndexes,
          },
        }),
    // What a plugin taken out of the configuration added to core tables, which a run keeps.
    keptElements: await readingOthersElements("The database", () =>
      readKeptPluginElements(db, dialect, args.configuredPlugins)
    ),
  });
  return [
    ...(plan.unsupported === undefined
      ? []
      : [{ kind: "?" as const, table: "", detail: plan.unsupported }]),
    ...(plan.degraded
      ? missingCoreElements(args.live, args.declared)
      : // A SQLite rebuild's pragmas change no table: the statements around them name it.
        plan.statements
          .filter(statement => !/^\s*PRAGMA\b/i.test(statement))
          .map(statement => ({
            kind: "?" as const,
            table: statementTable(statement),
            detail: `\`nextly migrate\` would run on Nextly's own tables: ${statement}`,
          }))),
    ...plan.drops.map(drop => ({
      kind: "+" as const,
      table: drop.kind === "unnamed" ? "" : drop.table,
      detail: describeDeletion(drop),
    })),
  ];
}

/**
 * Each core table and column the database lacks, as the core reconcile's completeness check names
 * them; where it lacks none, the one line that says the core tables differ all the same.
 */
function missingCoreElements(
  live: NextlySchemaSnapshot,
  declared: NextlySchemaSnapshot
): SchemaDifference[] {
  const missing: SchemaDifference[] = [
    ...findMissingCoreTables(live, declared).map(table => ({
      kind: "-" as const,
      table,
      detail: `table '${table}' absent from DB`,
    })),
    ...findCoreSchemaDrift(live, declared).flatMap(drift =>
      drift.missingColumns.map(column => ({
        kind: "-" as const,
        table: drift.table,
        detail: `${drift.table}.${column} absent from DB`,
      }))
    ),
  ];
  return missing.length > 0
    ? missing
    : [
        {
          kind: "?",
          table: "",
          detail:
            "Nextly's own tables differ from this version's declaration in an element the core upgrade could not name; `nextly migrate` brings them up to date.",
        },
      ];
}

/**
 * Each difference between the declared schema and the database, read only: the field-group
 * registry name, then every declared table from the catalog, then the schema owners' record of
 * what a plugin taken out of the configuration added, and the core reconcile's plan. A failure to
 * read the database is thrown.
 */
export async function compareWithDeclaredSchema(
  args: DeclaredSchemaArgs & { adapter: DrizzleAdapter }
): Promise<SchemaComparison> {
  const { adapter, dialect } = args;
  const db = adapter.getDrizzle();
  const parts = await declaredParts(args);
  const fieldGroupRegistryTable = await resolveRegistryNameFromCatalog({
    dialect,
    getDrizzle: <T>() => db as T,
  });
  const coreNames = new Set([
    ...getCoreTableNames(),
    ...getCoreTableNames({ fieldGroupRegistryTable }),
  ]);
  const core = declaredCoreTables({
    dialect,
    fieldGroupRegistryTable,
    extensions: parts.extensions,
  });
  const others = [...parts.tables.values()].filter(
    table => !coreNames.has(table.name)
  );
  const names = [
    ...core.tables.map(table => table.name),
    ...others.map(table => table.name),
  ];
  const live = await introspectLiveSnapshot(db, dialect, names);
  const liveByName = new Map(live.tables.map(table => [table.name, table]));
  // An extension table compiled from its declaration declares no check or foreign key where it
  // names none, while the diff reads an absent list as "not tracked" and skips it: so each one
  // tracks what the database's table does (`tracking`, as the app stream treats them). The
  // entities' tables are compared as the migrations' own drift check compares them, where a
  // dimension their declaration leaves untracked stays untracked.
  const compiled = new Set(
    (parts.extensions?.specs ?? []).map(table => table.name)
  );
  const declaredTables = [
    ...core.tables,
    ...others.map(table => {
      const liveTable = liveByName.get(table.name);
      return liveTable === undefined || !compiled.has(table.name)
        ? table
        : tracking(table, liveTable);
    }),
  ];
  const declared: NextlySchemaSnapshot = { tables: declaredTables };
  const owners = await pushElementOwners({
    db,
    dialect,
    schema: parts.extensions ?? null,
    // The plugins the configuration lists, as `nextly migrate` reads them, so the comparison keeps
    // what a run keeps.
    configuredPlugins: configuredPluginNames(args.config.plugins ?? []),
    managedTables: names,
    live,
    record: false,
  });
  const compared =
    owners === undefined
      ? declared
      : withKeptElements(
          declared,
          live,
          keptElements({
            rows: owners.rows,
            declaring: owners.declaring,
            live,
            desired: declared,
          })
        );
  // Diffed from the database to the declaration, the direction every apply diffs in, which the
  // diff's own exemptions assume (a serial's sequence default, read from the live column), and
  // turned around (`buildInverseOperations`) so each names what the database holds against what
  // is declared, as `toDriftItem` words drift.
  // On Nextly's own tables the diff judges only what the app and the plugins contributed, which
  // rides the app's migrations; the rest of each is the core reconcile's (`coreDifferences`).
  const othersNames = new Set(others.map(table => table.name));
  const tableDifferences = [
    ...buildInverseOperations(diffSnapshots(live, compared), live).reverse(),
    ...(await documentColumnDifferences({
      db,
      dialect,
      live: liveByName,
      compared: othersNames,
      compiled: compared.tables.filter(table => compiled.has(table.name)),
    })),
  ].filter(op => {
    const table = tableOf(op);
    if (!coreNames.has(table)) return true;
    const contributed = core.contributed.get(table);
    return contributed !== undefined && isContributed(op, contributed);
  });
  // A unique index nobody declared is a difference on every table, Nextly's own included, where
  // the core push neither plans its drop nor reports it: unless its Drizzle declaration says it
  // (`declaredOnCore`), which the core snapshot cannot.
  const coreUniques = coreDeclaredUniques(dialect, fieldGroupRegistryTable);
  const uniqueDifferences = undeclaredUniqueIndexes(
    compared,
    liveByName
  ).filter(
    op =>
      !coreNames.has(op.tableName) ||
      !declaredOnCore(op.index, coreUniques.get(op.tableName))
  );
  return {
    tables: declaredTables.length,
    differences: [
      ...(await coreDifferences({
        db,
        dialect,
        fieldGroupRegistryTable,
        extensions: parts.extensions,
        configuredPlugins: new Set(
          (args.config.plugins ?? []).map(plugin => plugin.name)
        ),
        declared: {
          tables: getCoreSchema(dialect, { fieldGroupRegistryTable }).tables,
        },
        live,
      })),
      ...[...tableDifferences, ...uniqueDifferences].map(op => ({
        ...toDriftItem(op),
        table: tableOf(op),
      })),
      ...primaryKeyDifferences(
        compared.tables.filter(table => othersNames.has(table.name)),
        liveByName
      ),
    ],
  };
}

/**
 * What each of Nextly's own tables declares unique beyond its snapshot (`declaredUniquesOf`), by
 * table, from the bundle the core push creates the tables from, under the field-group registry
 * name the database holds.
 */
function coreDeclaredUniques(
  dialect: SupportedDialect,
  fieldGroupRegistryTable: string
): Map<string, DeclaredUniques> {
  const uniques = new Map<string, DeclaredUniques>();
  for (const table of Object.values(
    getDialectTablesForPush(dialect, { fieldGroupRegistryTable })
  )) {
    if (!isTable(table)) continue;
    const declared = declaredUniquesOf(table, dialect);
    if (declared !== undefined) uniques.set(getTableName(table), declared);
  }
  return uniques;
}
