/**
 * Who owns each table and element a migrate makes: recorded, judged, handed over and
 * retired, and the SQL executor that runs as an owner.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  runUnitInTries,
  type BusyTableRun,
} from "../../../domains/schema/busy-table/run-unit";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import type { ExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import {
  outsideTransactionNotice,
  runMigrationStatements,
  type MigrationUnit,
} from "../../../domains/schema/migrate/migration-transaction";
import { pluginSchemaVersionFromLedger } from "../../../domains/schema/migrate/plugin/plugin-schema-version";
import { splitSqlStatements } from "../../../domains/schema/migrate/split-sql";
import { endsTheRun } from "../../../domains/schema/migrate/stop-points";
import type { ContributedElement } from "../../../domains/schema/ownership/kept-elements";
import {
  createOwnerRegistry,
  type OwnerRecord,
} from "../../../domains/schema/ownership/owner-registry";
import { readingOthersElements } from "../../../domains/schema/ownership/removed-elements";
import { SchemaOwnersRepository } from "../../../domains/schema/ownership/schema-owners-repository";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import { isSchemaLockLost } from "../../../domains/schema/pipeline/schema-lock";
import { elementNameKey } from "../../../domains/schema/utils/resolve-catalog-name";
import type { CommandContext } from "../../context";
import type { SupportedDialect } from "../../utils/adapter";

import type { MigrateCoreDeps } from "./core-contract";

/**
 * One SQL executor for every phase: split, run as the unit is marked to —
 * in one transaction unless it is marked to run outside one — and count.
 *
 * Shared by the app files and the plugin modules so the two paths cannot
 * drift about what "executed as one unit" means. A unit that runs outside a
 * transaction is named in the run's output before it starts. `after` records
 * the unit through the handle its statements ran on, inside the transaction
 * when there is one, so its ledger row commits or rolls back with them.
 */
export function buildSqlExecutor(
  dz: DrizzleAdapter,
  dialect: SupportedDialect,
  logger: CommandContext["logger"],
  busyTable?: BusyTableRun
): (
  sqlText: string,
  unit: MigrationUnit,
  after: (db: unknown, statementsExecuted: number) => Promise<void>
) => Promise<number> {
  return async (sqlText, unit, after) => {
    if (!unit.transaction) logger.warn(outsideTransactionNotice(unit.source));
    const statements = splitSqlStatements(sqlText, dialect, unit);
    // With bounds, a unit waits for a busy table in tries (`runUnitInTries`); without, in one.
    return busyTable === undefined
      ? runMigrationStatements(dz, statements, unit, after)
      : runUnitInTries(dz, statements, unit, after, busyTable);
  };
}

/**
 * Per-element owner rows for the elements an owner added to a table another
 * owner declared: the app's indexes on a plugin's table, riding the app
 * migration stream, and a plugin's column or index on its dependency's
 * table, riding its own modules. Table-level rows are written by the streams
 * that carry the tables; these say who owns the ELEMENT, so a plugin's
 * reconcile can exclude it, and a full uninstall knows what it added where.
 *
 * Read from the compiled extension schema, the one record of who declared
 * each element. `contributors`, when given, keeps the rows of those plugins'
 * elements only, for a run that applied no other owner's.
 */
async function recordElementOwners(
  deps: MigrateCoreDeps,
  contributors?: ReadonlySet<string>
): Promise<void> {
  const schema = deps.extensionSchema;
  if (schema === undefined) return;
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../../domains/schema/ownership/schema-owners-repository"
  );
  const owners = new OwnersRepo(deps.db, deps.dialect);
  // What a plugin adds to an entity's or a core table is made by the app's migrations, so it is
  // recorded only by a run that applied them: a run scoped to plugins' modules, as `nextly plugins
  // install` runs, would claim an element the database does not hold yet.
  if (contributors === undefined) {
    await recordEntityElementOwners(schema, deps.db, deps.dialect, deps.logger);
  }
  const elementOwners = schema.elementOwners;
  if (elementOwners.size === 0) return;
  // A plugin's applied schema version is the highest on any of its rows, and
  // a plugin that only contributes elements has no rows but these. Written as
  // `null`, its version never existed — the boot gate judged it behind after
  // a migration that applied — and every run overwrote whatever version had
  // been recorded. Read from the ledger by the rule `migrate:down` uses, so
  // both agree on what a plugin has applied.
  const ledger = await new SchemaEventsRepository(
    deps.db,
    deps.dialect
  ).listFileApplies();
  const pluginVersion = (pluginId: string) => {
    const set = deps.pluginMigrationSets?.find(
      candidate => candidate.pluginName === pluginId
    );
    return {
      ownerVersion: set?.pluginVersion ?? null,
      schemaVersion: set
        ? pluginSchemaVersionFromLedger(ledger, pluginId, set.migrations)
        : null,
    };
  };
  for (const [tableName, all] of elementOwners) {
    const elements = all.filter(element =>
      ofContributors(
        element.owner.kind,
        element.owner.kind === "plugin" ? element.owner.id : "",
        contributors
      )
    );
    if (elements.length === 0) continue;
    await owners.upsert(
      elements.map(element => ({
        tableName,
        elementKind: element.elementKind,
        elementName: element.elementName,
        ownerKind: element.owner.kind,
        ownerId: element.owner.kind === "app" ? "app" : element.owner.id,
        // The stream that carries the element, which is the CONTRIBUTOR's.
        //
        // Hard-coding "app" mis-filed every plugin contribution. A later
        // module from that plugin changing or dropping its own index found the
        // live index attributed to another stream, so `runPluginPhase`
        // excluded it from the snapshot it compares — which then matched
        // neither the module's `before` nor its target, and the upgrade
        // stopped as drift over an element the plugin owns.
        migratedBy:
          element.owner.kind === "app" ? "app" : `plugin:${element.owner.id}`,
        ...(element.owner.kind === "app"
          ? { ownerVersion: null, schemaVersion: null }
          : pluginVersion(element.owner.id)),
        state: "active" as const,
      }))
    );
  }
}

/**
 * The rows of what the configuration adds to a collection's, Single's, field group's or core
 * table, written as the development push writes them (`ownerRowsToRecord`): the contributor's,
 * carried by the app's migrations, with no version, since no module of a plugin carries them. Only
 * an element no row names yet is written, so a row an earlier run or a push wrote keeps its owner
 * and its version. Without them, a database `nextly migrate` alone set up had no record that a
 * plugin built there, and once the plugin left the configuration nothing kept a change from taking
 * it. An element whose row names an owner that no longer adds it is refused before anything is
 * written (`assertNoContributedOwnerChange`), as the push refuses it: another owner taking over what
 * the first one added.
 */
export async function recordEntityElementOwners(
  schema: ExtensionSchema,
  db: unknown,
  dialect: SupportedDialect,
  logger: Pick<CommandContext["logger"], "warn">,
  /**
   * Where the rows the run judges by are read; the record itself where not given. A test reads
   * them as a run that read before another run's write did.
   */
  readFirst?: Pick<SchemaOwnersRepository, "read">
): Promise<void> {
  const owners = new SchemaOwnersRepository(db, dialect);
  const judged = await entityElementsJudged(
    schema,
    dialect,
    readFirst ?? owners
  );
  if (judged === undefined) return;
  const [{ ownerRowsToRecord }, { LIVE_DIMENSION }] = await Promise.all([
    import("../../../domains/schema/ownership/kept-elements"),
    import("../../../domains/schema/ownership/retired-elements"),
  ]);
  // Only what the database holds: a run that stopped short of the file making an element (a
  // `--step`, or a failure part way) claims nothing for it; the run that reaches it records it.
  const live = await introspectLiveSnapshot(db, dialect, [
    ...new Set(judged.onEntities.map(element => element.table)),
  ]);
  // Names compared as each database compares them (`elementNameKey`): exactly on PostgreSQL,
  // `A`-`Z` folded on SQLite, folded across the character set on MySQL. The tables named here are
  // the app's and core's, whose names Nextly makes in lower case, so the rule serves them too.
  const sameName = (a: string, b: string) =>
    elementNameKey(dialect, a) === elementNameKey(dialect, b);
  const holds = (element: ContributedElement): boolean => {
    const table = live.tables.find(each => sameName(each.name, element.table));
    const named = table?.[LIVE_DIMENSION[element.elementKind]] as
      | readonly { name: string }[]
      | undefined;
    return (
      named?.some(each => sameName(each.name, element.elementName)) ?? false
    );
  };
  // Written only where no row names the element: a row another run recorded since the read above,
  // as one whose lease ran out while this one waited would find, is never replaced, and is said.
  // A run that lost the schema lock between its read and the write records none of them, says
  // so, and still ends as a lost lock.
  const kept = await owners
    .recordAbsent(
      ownerRowsToRecord(
        judged.onEntities.filter(holds),
        new Set(schema.owners.keys()),
        judged.existing
      )
    )
    .catch((error: unknown) => {
      if (isSchemaLockLost(error)) {
        logger.warn(
          "nextly migrate lost the schema lock, so the owner rows of what plugins add to the app's tables were not recorded. Run `nextly migrate` again to record them."
        );
      }
      throw error;
    });
  const { ownerChangeMessage } = await import(
    "../../../domains/schema/ownership/owner-registry"
  );
  for (const { row, recordedOwner } of kept) {
    logger.warn(
      `${ownerChangeMessage(row, recordedOwner)} Its row was left as it is.`
    );
  }
}

/**
 * What the configuration adds to entity and core tables, with the rows already recorded for those
 * tables, once judged to hand no element from one owner to another (`assertNoContributedOwnerChange`).
 * Undefined where it adds nothing there.
 */
async function entityElementsJudged(
  schema: ExtensionSchema,
  dialect: SupportedDialect,
  owners: { read(tables?: readonly string[]): Promise<OwnerRecord[]> }
): Promise<
  | {
      onEntities: ContributedElement[];
      existing: OwnerRecord[];
    }
  | undefined
> {
  const { assertNoContributedOwnerChange, contributedElements } = await import(
    "../../../domains/schema/ownership/kept-elements"
  );
  // The extension tables' elements are recorded with their contributor's stream and version.
  const onEntities = contributedElements(
    { ...schema, elementOwners: new Map() },
    dialect
  );
  if (onEntities.length === 0) return undefined;
  const tables = [...new Set(onEntities.map(element => element.table))];
  const existing = await owners.read(tables);
  assertNoContributedOwnerChange(onEntities, existing);
  return { onEntities, existing };
}

/**
 * Refuse the run, before any statement, where an element on an entity's or a core table recorded
 * for one owner is now added by another (`entityElementsJudged`). The rows are recorded once the
 * files have applied, and a takeover found only then would stop the run with its files applied.
 */
export async function refuseEntityOwnerHandoffs(
  deps: MigrateCoreDeps
): Promise<void> {
  const schema = deps.extensionSchema;
  if (schema === undefined) return;
  const { SchemaOwnersRepository: OwnersRepo, schemaOwnersTableExists } =
    await import("../../../domains/schema/ownership/schema-owners-repository");
  const recorded = await readingOthersElements("The database", () =>
    schemaOwnersTableExists(
      deps.adapter as unknown as { listTables: () => Promise<string[]> }
    )
  );
  if (!recorded) return;
  await entityElementsJudged(
    schema,
    deps.dialect,
    new OwnersRepo(deps.db, deps.dialect)
  );
}

/**
 * The owner rows of what a run's committed files made to entity and core tables, written once a
 * later file has failed (`recordEntityElementOwners`, which records only what the database holds).
 * Without them, a plugin taken out of the configuration before the next run that goes through
 * would have no record of those parts, and a push would plan their drop. The rows of elements on
 * extension tables are left to a run that goes through: they are written from the configuration
 * alone, and a failed module may not have made its own. A failure to write is said, never put in
 * the place of the run's own failure; a run that lost its lock or was stopped at a point writes none.
 */
export async function recordOwnersAfter(
  deps: MigrateCoreDeps,
  failure: unknown
): Promise<void> {
  const schema = deps.extensionSchema;
  if (schema === undefined || endsTheRun(failure)) return;
  try {
    await recordEntityElementOwners(schema, deps.db, deps.dialect, deps.logger);
  } catch (error) {
    if (endsTheRun(error)) throw error;
    deps.logger.warn(
      `The owners of what the applied migrations made were not recorded: ${
        error instanceof Error ? error.message : String(error)
      }. Run \`nextly migrate\` again to record them.`
    );
  }
}

/**
 * Whether an element row's owner is among `contributors`: plugins named by
 * name, or every owner when none are named. The one test both recording and
 * retiring scope by, so the rows a run writes are the rows it may retire.
 */
function ofContributors(
  ownerKind: string,
  ownerId: string,
  contributors: ReadonlySet<string> | undefined
): boolean {
  return (
    contributors === undefined ||
    (ownerKind === "plugin" && contributors.has(ownerId))
  );
}

/**
 * Record the current element owner rows, and retire the stale ones: those
 * of `contributors` only when given, for a run that applied no other
 * owner's elements.
 */
export async function syncElementOwners(
  deps: MigrateCoreDeps,
  contributors?: ReadonlySet<string>
): Promise<void> {
  await recordElementOwners(deps, contributors);
  await retireElementOwners(deps, contributors);
}

/**
 * Table-level owner rows for the tables the APP declares.
 *
 * Plugin tables get theirs from the plugin phase and core tables from the core
 * reconcile; an app table declared through `db.schema.extend` or produced by
 * `afterDrizzle` got none. The drop guard reads a table with no owner row as
 * nobody's and allows the drop, so a plugin migration dropping one of them —
 * the app's own data — was waved through.
 *
 * Written BEFORE the plugin phase, whose drop guard is what these rows are
 * for: recorded after it, the first run after the table appeared still let a
 * plugin module drop it. A row for a declared table not yet created is still
 * true — the name is the app's, and a plugin dropping it is still foreign.
 */
export async function recordAppTableOwners(
  deps: MigrateCoreDeps
): Promise<void> {
  const appTables = [...(deps.extensionSchema?.owners.entries() ?? [])]
    .filter(([, owner]) => owner.kind === "app")
    .map(([name]) => name);
  if (appTables.length === 0) return;
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../../domains/schema/ownership/schema-owners-repository"
  );
  // Through the registry's policy: a table another owner's row records is
  // not the app's to claim by declaring the same name, and refusing here
  // stops the run before any stream applies anything.
  await createOwnerRegistry(new OwnersRepo(deps.db, deps.dialect)).record(
    appTables.map(tableName => ({
      tableName,
      ownerKind: "app" as const,
      ownerId: "app",
      migratedBy: "app",
      ownerVersion: null,
      schemaVersion: null,
      state: "active" as const,
    }))
  );
}

/**
 * Delete element owner rows whose element is gone from the config AND the
 * database; see `retiredElementRows` for why both must hold. `contributors`,
 * when given, keeps the rows of those plugins' elements only.
 */
async function retireElementOwners(
  deps: MigrateCoreDeps,
  contributors?: ReadonlySet<string>
): Promise<void> {
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../../domains/schema/ownership/schema-owners-repository"
  );
  const { retiredElementRows } = await import(
    "../../../domains/schema/ownership/retired-elements"
  );
  const owners = new OwnersRepo(deps.db, deps.dialect);
  const elementRows = (await owners.read()).filter(
    row =>
      (row.elementKind ?? "table") !== "table" &&
      ofContributors(row.ownerKind, row.ownerId, contributors)
  );
  if (elementRows.length === 0) return;
  const tables = [...new Set(elementRows.map(row => row.tableName))];
  const live = await introspectLiveSnapshot(deps.db, deps.dialect, tables);
  const { contributedByTable, contributedElements } = await import(
    "../../../domains/schema/ownership/kept-elements"
  );
  // Everything the configuration declares, on extension and entity tables alike, as the push
  // retires against it: a declared element whose column no file has made yet keeps its row.
  const retired = retiredElementRows({
    rows: elementRows,
    declared: contributedByTable(
      contributedElements(deps.extensionSchema, deps.dialect)
    ),
    live,
  });
  for (const row of retired) {
    await owners.deleteElement(
      row.tableName,
      row.elementKind,
      row.elementName ?? ""
    );
  }
}
