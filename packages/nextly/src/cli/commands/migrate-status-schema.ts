/**
 * `nextly migrate:status --schema`: every difference between the tables the database holds and the
 * schema the project declares, element by element: each table, column (its type, nullability and
 * default), index, unique, check and foreign key.
 *
 * The declared schema is read from the sources the migrations are written from, never from a copy:
 *
 * - Nextly's own tables as this version declares them (`getCoreSchema`, the declaration the core
 *   reconcile of `nextly migrate` compares a database with), under the field-group registry name
 *   the database holds, with what the app and the plugins contribute to them;
 * - every table the plugins and the app declare to the extension schema, compiled as boot compiles
 *   it (`compileExtensionSchema`), the source the plugins' migration modules are generated from;
 * - the app's collections, Singles and field groups as the next snapshot `migrate:create` writes
 *   would record them (`appMigrationInputs`, then the plan `migrate:create` makes).
 *
 * The comparison is the diff every migration command judges a database with (`diffSnapshots`), from
 * the declared side to the live one, and each difference is named as `nextly migrate` names drift
 * (`toDriftItem`). What Nextly keeps in a database on purpose is not a difference: what a plugin
 * taken out of the configuration added to another owner's table, which the push and `nextly
 * migrate` leave in place (`keptElements`), and the retired media `sizes` column, which only `nextly
 * media remove-sizes --apply --drop` drops. A table the project does not declare is not compared,
 * and neither is a translations table, which no snapshot records.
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
import {
  RETAINED_SIZES_COLUMN,
  RETIRED_SIZES_COLUMN,
} from "../../domains/media/retired-image-sizes-constants";
import type { ExtensionSchema } from "../../domains/schema/extension/build-extension-schema";
import { withEntityContributions } from "../../domains/schema/extension/entity-contributions";
import { compileExtensionSchema } from "../../domains/schema/extension/publish";
import { toDriftItem } from "../../domains/schema/migrate/drift-reconcile";
import { appMigrationInputs } from "../../domains/schema/migrate-create/app-migration-inputs";
import { tracking } from "../../domains/schema/migrate-create/app-stream";
import {
  keptElements,
  pushElementOwners,
  withKeptElements,
} from "../../domains/schema/ownership/kept-elements";
import { planPending } from "../../domains/schema/pending/plan-pending";
import { diffSnapshots } from "../../domains/schema/pipeline/diff/diff";
import { introspectLiveSnapshot } from "../../domains/schema/pipeline/diff/introspect-live";
import type {
  NextlySchemaSnapshot,
  Operation,
  TableSpec,
} from "../../domains/schema/pipeline/diff/types";
import { NextlyError } from "../../errors/nextly-error";
import type { DeferredExtend } from "../../plugins/schema/apply-contributions";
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
 * what the app and the plugins contribute to it, and the media table with its retired `sizes`
 * column where the database still holds it.
 */
function declaredCoreTables(args: {
  dialect: SupportedDialect;
  fieldGroupRegistryTable: string;
  extensions: ExtensionSchema | undefined;
  live: NextlySchemaSnapshot;
}): TableSpec[] {
  const { dialect } = args;
  const keepsSizes = args.live.tables
    .find(table => table.name === "media")
    ?.columns.some(column => column.name === RETIRED_SIZES_COLUMN);
  return getCoreSchema(dialect, {
    fieldGroupRegistryTable: args.fieldGroupRegistryTable,
  }).tables.map(table => {
    const contributed = withEntityContributions(
      table,
      args.extensions,
      table,
      dialect
    );
    if (table.name !== "media" || keepsSizes !== true) return contributed;
    return withEntityContributions(
      contributed,
      {
        entityColumns: new Map([["media", [RETAINED_SIZES_COLUMN]]]),
        entityIndexes: new Map(),
      },
      contributed,
      dialect
    );
  });
}

/** The table an operation is about. */
function tableOf(op: Operation): string {
  if (op.type === "add_table") return op.table.name;
  if (op.type === "rename_table") return op.toName;
  return op.tableName;
}

/**
 * Each difference between the declared schema and the database, read only: the field-group
 * registry name, then every declared table from the catalog, then the schema owners' record of
 * what a plugin taken out of the configuration added. A failure to read the database is thrown.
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
  const others = [...parts.tables.values()].filter(
    table => !coreNames.has(table.name)
  );
  const names = [
    ...getCoreTableNames({ fieldGroupRegistryTable }),
    ...others.map(table => table.name),
  ];
  const live = await introspectLiveSnapshot(db, dialect, names);
  const liveByName = new Map(live.tables.map(table => [table.name, table]));
  // A compiled declaration that names no check or foreign key declares none; the diff reads an
  // absent list as "not tracked" and would skip it, so each table tracks what the database's does.
  const declaredTables = [
    ...declaredCoreTables({
      dialect,
      fieldGroupRegistryTable,
      extensions: parts.extensions,
      live,
    }),
    ...others,
  ].map(table => {
    const liveTable = liveByName.get(table.name);
    return liveTable === undefined ? table : tracking(table, liveTable);
  });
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
  return {
    tables: declaredTables.length,
    differences: diffSnapshots(compared, live).map(op => ({
      ...toDriftItem(op),
      table: tableOf(op),
    })),
  };
}
