/**
 * `nextly migrate:status --schema`: every difference between the tables the database holds and the
 * schema the project declares, element by element: each table, column (its type, nullability and
 * default), index, unique, check and foreign key.
 *
 * The declared schema is read from the sources the migrations are written from, never from a copy,
 * and each part is judged as the command that makes it judges it:
 *
 * - Nextly's own tables, by the core reconcile of `nextly migrate`, read-only
 *   (`planCoreReconcile`, the plan `nextly migrate --dry-run` reads): each statement its push would
 *   run against this version's declaration (`getCoreSchema`, under the field-group registry name
 *   the database holds), and each column or table the database holds that the declaration no
 *   longer does. What the app and the plugins contribute to these tables rides the app's
 *   migrations, so it is judged with the app's tables below;
 * - every table the plugins and the app declare to the extension schema, compiled as boot compiles
 *   it (`compileExtensionSchema`), the source the plugins' migration modules are generated from;
 * - the app's collections, Singles and field groups as the next snapshot `migrate:create` writes
 *   would record them (`appMigrationInputs`, then the plan `migrate:create` makes).
 *
 * Those last two are compared with the database by the diff every migration command judges a
 * database with (`diffSnapshots`), from the declared side to the live one, and each difference is
 * named as `nextly migrate` names drift (`toDriftItem`). What Nextly keeps in a database on purpose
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
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import { resolveRegistryNameFromCatalog } from "../../domains/field-groups/storage/resolve-storage-names";
import type { ExtensionSchema } from "../../domains/schema/extension/build-extension-schema";
import {
  coreContributions,
  withEntityContributions,
} from "../../domains/schema/extension/entity-contributions";
import { compileExtensionSchema } from "../../domains/schema/extension/publish";
import { planCoreReconcile } from "../../domains/schema/migrate/core-reconcile";
import { describeDeletion } from "../../domains/schema/migrate/data-loss-consent";
import { toDriftItem } from "../../domains/schema/migrate/drift-reconcile";
import { appMigrationInputs } from "../../domains/schema/migrate-create/app-migration-inputs";
import { tracking } from "../../domains/schema/migrate-create/app-stream";
import {
  keptElements,
  pushElementOwners,
  withKeptElements,
} from "../../domains/schema/ownership/kept-elements";
import { readKeptPluginElements } from "../../domains/schema/ownership/recorded-plugins";
import { readingOthersElements } from "../../domains/schema/ownership/removed-elements";
import { planPending } from "../../domains/schema/pending/plan-pending";
import { diffSnapshots } from "../../domains/schema/pipeline/diff/diff";
import { introspectLiveSnapshot } from "../../domains/schema/pipeline/diff/introspect-live";
import type {
  ContributedElements,
  NextlySchemaSnapshot,
  Operation,
  TableSpec,
} from "../../domains/schema/pipeline/diff/types";
import { NextlyError } from "../../errors/nextly-error";
import type { DeferredExtend } from "../../plugins/schema/apply-contributions";
import {
  findCoreSchemaDrift,
  findMissingCoreTables,
} from "../../init/core-schema-drift";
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
async function declaredParts(args: DeclaredSchemaArgs): Promise<DeclaredParts> {
  const { config, dialect, logger } = args;
  const extensions = await compileExtensionSchema({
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
      : plan.statements.map(statement => ({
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
  args: DeclaredSchemaArgs & { db: unknown }
): Promise<SchemaComparison> {
  const { db, dialect } = args;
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
  // On Nextly's own tables the diff judges only what the app and the plugins contributed, which
  // rides the app's migrations; the rest of each is the core reconcile's (`coreDifferences`).
  const tableDifferences = diffSnapshots(compared, live).filter(op => {
    const table = tableOf(op);
    if (!coreNames.has(table)) return true;
    const contributed = core.contributed.get(table);
    return contributed !== undefined && isContributed(op, contributed);
  });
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
      ...tableDifferences.map(op => ({
        ...toDriftItem(op),
        table: tableOf(op),
      })),
    ],
  };
}
