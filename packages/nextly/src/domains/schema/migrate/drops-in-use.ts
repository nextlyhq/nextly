/**
 * No migration run drops a collection or Single that something still uses.
 *
 * `migrate:create` writes no such drop and a delete in the Schema Builder is refused one, but a
 * person may write the file, or write it before the use began. So each file a run is about to apply
 * is judged before the first runs, with the delete's own check and message
 * (`assertNothingDependsOn`): a field that names the entity, a foreign key a plugin or the app
 * declares into its tables, or another owner's column, index, key or check on them. The refusal
 * names each and says what to do about it, and nothing of the run's files has applied.
 *
 * Each file is judged as the files up to it leave the project, so one that first removes the field
 * or the key, in the same run, lets the drop through:
 *
 * - **Fields** are the newest snapshot's at that point, over the registry's rows, which hold what no
 *   snapshot of the run records.
 * - **Keys and elements** are those the configuration declares now, and those the database holds
 *   whose owner cannot take them away: a plugin no longer configured. What a configured owner has
 *   stopped declaring goes with the table, as `removed-elements.ts` lets it go.
 *
 * Only a table that stands before the run is judged. A new database applies its whole history, and a
 * table the run itself makes and drops on the way holds nothing anyone uses.
 *
 * @module domains/schema/migrate/drops-in-use
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import {
  assertNothingDependsOn,
  databaseDependentsSources,
  type DependentsSources,
  type EntityToDelete,
  type FieldOwner,
} from "../../collections/services/collection-dependents";
import {
  compileExtensionSchemaWith,
  type RemovedCollectionSeed,
} from "../../collections/services/collection-dependents-schema";
import type { SnapshotFile } from "../migrate-create/snapshot-io";
import {
  elementsFromOwnerRows,
  type ExtensionSchemaRecord,
  type LiveKeyInto,
} from "../ownership/dependent-elements";
import type { OwnerRecord } from "../ownership/owner-registry";
import { introspectTableNames } from "../pipeline/diff/introspect-live";
import { collectionOwnTables } from "../services/field-column-descriptor";

import {
  coveredEntity,
  readRegistryEntityRows,
  type CoveredEntity,
} from "./entity-coverage";
import { tablesLeftDropped } from "./file-deletions";
import { RECORDED_KINDS } from "./registry-history";
import {
  droppedRegisteredEntities,
  type RetiredEntity,
  type Retirements,
} from "./retired-entities";
import { storedNamesDroppedIn } from "./stored-names";

/** One app migration, as the check reads it. */
export interface JudgedFile {
  /** Its base name. */
  name: string;
  statements: readonly string[];
  /** Its own snapshot, or null where it has none. */
  snapshot: SnapshotFile | null;
  /** Whether this run applies it; the others are applied already. */
  runs: boolean;
  /** What it retires, or undefined where its snapshots do not say (`fileRetirements`). */
  retirements: Retirements | undefined;
}

/** The compiled extension schema with removed entities seeded back, so what still adds to them is in it. */
export type ExtensionSchemaWithRemoved = (
  removed: readonly RemovedCollectionSeed[]
) => Promise<ExtensionSchemaRecord | null>;

/**
 * How a run compiles its configuration with removed entities seeded back. One the configuration
 * declares again is not seeded: the compile has it already.
 */
export function extensionSchemaWithRemoved(
  input: Omit<
    Parameters<typeof compileExtensionSchemaWith>[0],
    "removedCollections" | "logger"
  >
): ExtensionSchemaWithRemoved {
  const declares = (entities: readonly unknown[] | undefined, slug: string) =>
    (entities ?? []).some(
      entity => (entity as { slug?: unknown }).slug === slug
    );
  return removed =>
    compileExtensionSchemaWith({
      ...input,
      removedCollections: removed.filter(
        ({ kind, slug }) =>
          !declares(
            kind === "single" ? input.config.singles : input.config.collections,
            slug
          )
      ),
      // The run's own compile has said what there is to warn of.
      logger: { warn: () => {} },
    });
}

/** What the check reads of the run and its database. */
export interface DropsInUseArgs {
  /** Every app migration up to the last this run applies, in run order. */
  files: readonly JudgedFile[];
  adapter: DrizzleAdapter;
  db: unknown;
  dialect: SupportedDialect;
  /** The extension schema the run applies. */
  extensionSchema: ExtensionSchemaRecord | null;
  extensionSchemaWith?: ExtensionSchemaWithRemoved;
  /** The plugins the configuration lists, where the caller knows them. */
  configuredPlugins: ReadonlySet<string> | undefined;
  /** What the database records of who built what on which table. */
  ownerRows: readonly OwnerRecord[];
}

/** Refuses the run where one of its files drops a collection or Single still in use. */
export async function refuseDropsInUse(args: DropsInUseArgs): Promise<void> {
  const registered = await registeredEntities(args);
  // Each entity retired so far, with the file that retired it: its own fields use nothing any more.
  const gone = new Map<string, number>();
  for (const [at, file] of args.files.entries()) {
    if (!file.runs) continue;
    const retired = await standing(
      args,
      file.retirements?.retired ??
        droppedRegisteredEntities(registered, file.statements, args.dialect)
    );
    if (retired.length === 0) continue;
    for (const { kind, slug } of retired) gone.set(`${kind}:${slug}`, at);
    await refuseWhereInUse(args, at, retired, gone, registered);
  }
}

/** The registered collections and Singles; none read where no file needs them to say what it drops. */
async function registeredEntities(
  args: DropsInUseArgs
): Promise<CoveredEntity[]> {
  const mayDrop = args.files.some(
    file =>
      file.runs &&
      (file.retirements === undefined
        ? file.statements.some(
            each => storedNamesDroppedIn(each, args.dialect).length > 0
          )
        : file.retirements.retired.length > 0)
  );
  if (!mayDrop) return [];
  const rows = await readRegistryEntityRows(args.db, args.dialect);
  if (rows === undefined) {
    // Taken for an empty one, it would let a drop of an entity in use through.
    throw NextlyError.conflict({
      reason: "state",
      message:
        "The record of the collections and Singles in this database could not be read, so whether a migration drops one still in use cannot be told. Nothing was applied. Run `nextly migrate` again once the database answers.",
      logContext: { reason: "drops-in-use-registry-unreadable" },
    });
  }
  return rows.map(row => coveredEntity(row));
}

/** Those of `entities` whose main table the database holds before the run. */
async function standing(
  args: DropsInUseArgs,
  entities: readonly RetiredEntity[]
): Promise<RetiredEntity[]> {
  const live = new Set(
    (
      await introspectTableNames(
        args.db,
        args.dialect,
        entities.map(entity => entity.table)
      )
    ).map(name => tableKey(name, args.dialect))
  );
  return entities.filter(entity =>
    live.has(tableKey(entity.table, args.dialect))
  );
}

/** A table's name as `dialect` compares it: PostgreSQL keeps a quoted name's case. */
const tableKey = (name: string, dialect: SupportedDialect) =>
  dialect === "postgresql" ? name : name.toLowerCase();

/** Refuses the file at `at` where something uses what it retires, as the files up to it leave the project. */
async function refuseWhereInUse(
  args: DropsInUseArgs,
  at: number,
  retired: readonly RetiredEntity[],
  gone: ReadonlyMap<string, number>,
  registered: readonly CoveredEntity[]
): Promise<void> {
  const entities = retired.map(entity =>
    entityToDelete(args, at, entity, registered)
  );
  const database = databaseDependentsSources(args.adapter, () =>
    Promise.resolve(args.extensionSchema)
  );
  const sources: DependentsSources = {
    ...database,
    fieldOwners: async () =>
      fieldsLeftAt(args, at, await database.fieldOwners(), gone),
    recordedElements: tables => Promise.resolve(elementsLeftOn(args, tables)),
    liveKeysInto: async tables =>
      keysLeftAt(args, at, (await database.liveKeysInto?.(tables)) ?? []),
  };
  await assertNothingDependsOn(entities, sources);
  // The run's schema is compiled from a configuration without the entity, where a plugin that adds
  // to its table only while it is there says nothing. Asked second: with the entity seeded back, a
  // plugin's key into it does not compile at all, and the first pass has named that key.
  const seeded = args.extensionSchemaWith;
  if (seeded === undefined) return;
  await assertNothingDependsOn(entities, {
    ...sources,
    extensionSchema: () =>
      seeded(
        retired.map(({ kind, slug, table }) => ({
          kind,
          slug,
          tableName: table,
        }))
      ),
  });
}

/** `entity` as the check asks about it: with every table it owns, and the plugin that declares it. */
function entityToDelete(
  args: DropsInUseArgs,
  at: number,
  { kind, slug, table }: RetiredEntity,
  registered: readonly CoveredEntity[]
): EntityToDelete {
  const row = registered.find(
    each => each.kind === kind && each.slug === slug && each.table === table
  );
  const key = kind === "single" ? "singles" : "collections";
  const recorded = newestSnapshot(args.files.slice(0, at))?.entities?.[key];
  const plugin = recorded?.[slug]?.plugin;
  return {
    kind,
    slug,
    tables: row?.tables ?? collectionOwnTables(table, []),
    ...(plugin === undefined ? {} : { plugin }),
  };
}

/** The newest snapshot of `files` that records what the project declares, or undefined. */
function newestSnapshot(
  files: readonly JudgedFile[]
): SnapshotFile | undefined {
  return files
    .map(file => file.snapshot)
    .filter(snapshot => snapshot !== null)
    .findLast(snapshot => snapshot.entities !== undefined);
}

/** The snapshot the run starts from: the newest of the files applied already. */
const startSnapshot = (args: DropsInUseArgs) =>
  newestSnapshot(args.files.filter(file => !file.runs));

/**
 * Every entity's fields once the file at `at` has run: as its newest snapshot records them, and as
 * the registry holds them for an entity no snapshot of the run records. One a snapshot of the run
 * recorded, and the newest does not, is gone, and so is one a file with no snapshot dropped (`gone`,
 * by the place of the file) unless a later snapshot records it made again.
 */
function fieldsLeftAt(
  args: DropsInUseArgs,
  at: number,
  registry: readonly FieldOwner[],
  gone: ReadonlyMap<string, number>
): FieldOwner[] {
  const newest = newestSnapshot(args.files.slice(0, at + 1));
  if (newest?.entities === undefined) {
    return registry.filter(owner => !gone.has(ownerKey(owner)));
  }
  const newestAt = args.files.findIndex(file => file.snapshot === newest);
  const ofRun = [
    startSnapshot(args),
    ...args.files
      .slice(0, at + 1)
      .filter(file => file.runs)
      .map(file => file.snapshot),
  ];
  const known = new Set<string>();
  const left: FieldOwner[] = [];
  for (const [kind, key] of RECORDED_KINDS) {
    for (const snapshot of ofRun) {
      for (const slug of Object.keys(snapshot?.entities?.[key] ?? {})) {
        known.add(`${kind}:${slug}`);
      }
    }
    for (const [slug, { settings }] of Object.entries(newest.entities[key])) {
      const { fields } = settings as { fields?: unknown };
      // A record that holds no field list is answered by the registry's.
      if (!Array.isArray(fields)) known.delete(`${kind}:${slug}`);
      else if ((gone.get(`${kind}:${slug}`) ?? -1) < newestAt) {
        left.push({ entityType: kind, entitySlug: slug, fields });
      }
    }
  }
  return [
    ...left,
    ...registry.filter(owner => {
      const key = ownerKey(owner);
      return !known.has(key) && !gone.has(key);
    }),
  ];
}

const ownerKey = (owner: FieldOwner) =>
  `${owner.entityType}:${owner.entitySlug}`;

/**
 * The elements recorded on `tables` that no configured owner answers for: a plugin's, no longer
 * configured, or any plugin's where the caller does not know which are. A configured owner's are in
 * the compiled schema while it declares them, and go with the table once it does not.
 */
function elementsLeftOn(args: DropsInUseArgs, tables: readonly string[]) {
  const wanted = new Set(tables.map(table => tableKey(table, args.dialect)));
  return elementsFromOwnerRows(
    args.ownerRows.filter(row =>
      wanted.has(tableKey(row.tableName, args.dialect))
    )
  ).filter(
    ({ owner }) =>
      owner.kind === "plugin" && args.configuredPlugins?.has(owner.id) !== true
  );
}

/**
 * The keys the database holds that are still there once the file at `at` has run: not one on a table
 * the run's files drop, nor one the run's starting snapshot records and the newest does not.
 */
function keysLeftAt(
  args: DropsInUseArgs,
  at: number,
  keys: readonly LiveKeyInto[]
): LiveKeyInto[] {
  if (keys.length === 0) return [];
  const upTo = args.files.slice(0, at + 1);
  const statements = upTo
    .filter(file => file.runs)
    .flatMap(file => file.statements);
  const named = new Set(
    statements
      .flatMap(each => storedNamesDroppedIn(each, args.dialect))
      .map(name => tableKey(name, args.dialect))
  );
  const leftDropped = new Set(tablesLeftDropped(statements, args.dialect));
  const recordedIn = (snapshot: SnapshotFile | undefined, key: LiveKeyInto) =>
    snapshot?.snapshot.tables.some(
      table =>
        table.name === key.table &&
        (table.foreignKeys ?? []).some(
          each => each.referencesTable === key.referencesTable
        )
    ) === true;
  const start = startSnapshot(args);
  const newest = newestSnapshot(upTo);
  return keys.filter(key => {
    if (
      named.has(tableKey(key.table, args.dialect)) &&
      leftDropped.has(key.table.toLowerCase())
    ) {
      return false;
    }
    return !(recordedIn(start, key) && !recordedIn(newest, key));
  });
}
