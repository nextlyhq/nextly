/**
 * Prune Command
 *
 * Implements `nextly prune` — explicitly drop orphaned plugin/code schema
 * (collections in the registry that are no longer in the config). Orphans are
 * never dropped without the data-loss consent: with none, a terminal is asked
 * and a run that cannot ask lists them, drops nothing and exits 1.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @module cli/commands/prune
 * @example
 * ```bash
 * nextly prune                          # list them, and ask at a terminal
 * nextly prune --accept-data-loss       # drop every orphan, listing each
 * nextly prune --accept-data-loss=dc_a  # drop only what is named
 * ```
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import type { Command } from "commander";
import { and, count, eq } from "drizzle-orm";

import { CollectionRegistryService } from "../../domains/collections/services/collection-registry-service";
import { pluginOfSource } from "../../domains/dynamic-collections/services/removed-from-code";
import { registerComponentSchemas } from "../../domains/field-groups/services/register-field-group-schemas";
import {
  teardownEntityI18n,
  type TeardownI18nAdapter,
} from "../../domains/i18n/migration/teardown-entity-i18n";
import {
  busyTableBounds,
  type BusyTableBounds,
} from "../../domains/schema/busy-table/bounds";
import { runStatementsInTries } from "../../domains/schema/busy-table/run-on-session";
import { configuredPluginNames } from "../../domains/schema/extension/active-schema";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import {
  countDeletions,
  judgeDataLoss,
  type DataLossConsent,
  type Deletion,
} from "../../domains/schema/migrate/data-loss-consent";
import { planChangedAfterConsent } from "../../domains/schema/migrate/plan-changed-after-consent";
import {
  collectionsCarriedForPlugins,
  readEntityProvenance,
} from "../../domains/schema/migrate-create/departed-plugin-entities";
import type { ExtensionSchemaRecord } from "../../domains/schema/ownership/dependent-elements";
import {
  readDepartedPlugins,
  readUninstalledPlugins,
} from "../../domains/schema/ownership/recorded-plugins";
import { withMigrateLock } from "../../domains/schema/pipeline/locks";
import { isCompanionTable } from "../../domains/schema/pipeline/managed-tables";
import { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import { NextlyError } from "../../errors/nextly-error";
import type { DynamicCollectionRecord } from "../../schemas/dynamic-collections/types";
import { nextlyI18nArchiveTables } from "../../schemas/nextly-i18n-archive";
import { UNKNOWN_ARCHIVE_KIND } from "../../schemas/nextly-i18n-archive/ddl";
import { busyTableNotices } from "../busy-table-options";
import { createContext, type CommandContext } from "../context";
import { reportDryRun } from "../dry-run";
import { exitWithError } from "../errors/index";
import {
  openOrConnect,
  requireDatabaseEnv,
} from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import {
  askToDeleteInTerminal,
  deletionChanges,
  readDataLossConsent,
  requireConsented,
  type AcceptDataLossOption,
} from "../utils/data-loss-consent";
import { installRegistryResolver } from "../utils/registry-resolver";

import { reportPruneKeptCollections } from "./kept-plugin-entities";
import {
  configuredTypes,
  currentTypes,
  keptColumnsFor,
  type KeptColumn,
} from "./prune-kept-columns";
import type { KeptTable, PruneKeeps } from "./prune-kept-tables";

/** A collection a plugin taken out of the config left, which the prune keeps, with that plugin. */
export interface KeptPluginCollection {
  slug: string;
  plugin: string;
  /**
   * Whether that plugin's full uninstall has finished (`readUninstalledPlugins`): the collection
   * is then kept only because the migration history carries it, and the uninstall that names the
   * way to remove a departed plugin's data has already run.
   */
  uninstalled: boolean;
}

export interface PruneResult {
  /** Slugs detected as orphaned (in the registry, not in the config). */
  orphans: string[];
  /**
   * The collections a plugin taken out of the config left (`departedPlugins`), and those the
   * site's migration history carries for one (`carriedForPlugins`), which the prune keeps: a
   * departed plugin's data is removed by its own uninstall, never as an orphan.
   */
  keptForPlugins: KeptPluginCollection[];
  /** Slugs actually dropped (empty unless the drop was approved). */
  dropped: string[];
  /**
   * Companion `_locales` tables whose main table no longer exists. No registry entry points
   * at them, so only a catalog sweep can find them.
   */
  orphanedCompanions: string[];
  /**
   * The tables left since something still registered stores in them, or since one of those points
   * at them (`prune-kept-tables.ts`). Neither listed among the drops nor dropped.
   */
  keptTables: KeptTable[];
  /** Companion tables actually dropped (empty unless the drop was approved). */
  droppedCompanions: string[];
  /** Every table the prune drops, and what goes with each, as the consent lists them. */
  planned: Deletion[];
  /** Under `--dry-run`, why a real prune would refuse before its first drop. */
  refusal?: string;
  /**
   * The columns a plugin's scope keeps on types switched off, as
   * `table.column`, and those the prune dropped (`prune-kept-columns.ts`).
   */
  keptColumns: string[];
  droppedColumns: string[];
  /** Whether the consent agreed to every deletion listed, and the prune ran. */
  consented: boolean;
}

interface RunPruneArgs {
  registry: Pick<
    CollectionRegistryService,
    "findOrphanedCollections" | "deleteCollection" | "assertNothingDependsOn"
  >;
  adapter: TeardownI18nAdapter & {
    getCapabilities(): { dialect: string };
    listTables(): Promise<string[]>;
  };
  currentSlugs: string[];
  /**
   * The plugins taken out of the config whose data the database keeps (`readDepartedPlugins`);
   * undefined where the records cannot be read, and then every plugin's collection is kept.
   * Absent, none is taken for departed.
   */
  departedPlugins?: () => Promise<ReadonlySet<string> | undefined>;
  /**
   * The collections the site's migration history carries for plugins the config no longer lists
   * (`collectionsCarriedForPlugins`), by slug, with each one's plugin. Each is kept whatever its
   * plugin's lifecycle state: every later migration describes it, so dropping its table here would
   * leave this one database apart from its history. Absent or undefined, as on a site that keeps
   * no migration files, none.
   */
  carriedForPlugins?: () => Promise<ReadonlyMap<string, string> | undefined>;
  /**
   * The plugins whose full uninstall has finished (`readUninstalledPlugins`), which tells how a
   * kept collection is named. Absent or undefined, none.
   */
  uninstalledPlugins?: () => Promise<ReadonlySet<string> | undefined>;
  /**
   * Whether the tables listed may be dropped: the data-loss consent's
   * judgement (`pruneApproval`). False drops nothing; a throw stops the run
   * before anything changes, as `pruneApproval` does for every outcome but
   * consent.
   */
  approve: (deletions: Deletion[]) => Promise<boolean>;
  /**
   * What the prune leaves of `orphans` and of `strays`, the companions whose main table is gone,
   * since something else still uses it (`tablesPruneKeeps`). Absent, each table is taken for what
   * its name says it is.
   */
  keeps?: (
    orphans: readonly DynamicCollectionRecord[],
    strays: readonly string[]
  ) => Promise<PruneKeeps>;
  /**
   * How many archived translations an orphaned collection has, which its
   * teardown removes from the archive every entity shares; undefined when
   * that cannot be read. Absent, the listing says the collection's archived
   * translations go with it, uncounted.
   */
  countArchived?: (slug: string) => Promise<number | undefined>;
  /**
   * The columns a plugin's scope keeps on types the site switched off, which
   * the prune drops with the rest it lists. Absent, none: a site that keeps
   * migration files drops them through a migration instead.
   */
  keptColumns?: () => Promise<KeptColumn[]>;
  /**
   * The kept columns a migration drops, on a site that keeps migration files:
   * asked about with the rest, under the one consent, so nothing is dropped
   * before every deletion is agreed to, and never dropped here.
   */
  releasedByMigration?: readonly KeptColumn[];
  /**
   * The extension schema the configuration declares, compiled with the
   * orphans' tables in it: their entities are no longer configured, so a
   * plugin hook still extending one would otherwise not compile, and what it
   * adds to the table could not be named. Without it, the schema this
   * process published is read, as every other delete reads it.
   */
  extensionSchema?: (
    orphans: readonly DynamicCollectionRecord[]
  ) => Promise<ExtensionSchemaRecord | null>;
  /**
   * Holds the schema lock for the drop (`pruneUnderSchemaLock`), taken after
   * `approve` has answered so no lock is held while a person is asked.
   */
  lock: PruneLock;
  /**
   * `--dry-run`: plan the drops and check what depends on the orphans, as a
   * real prune does before its first drop, then drop nothing, ask nothing and
   * take no lock.
   */
  dryRun?: boolean;
  /**
   * How the prune's own drops wait for a table another session is using: each statement in its
   * own tries on one connection (`runStatementsInTries`), stopping with `NEXTLY_TABLE_BUSY` where
   * one stays busy, the drops before it kept. Absent, each runs once through `adapter`.
   */
  busyTable?: PruneBusyTable;
}

/** The adapter the bounded drops run on, with the bounds and where each try's notice goes. */
export interface PruneBusyTable {
  adapter: DrizzleAdapter;
  bounds: BusyTableBounds;
  notify: (line: string) => void;
}

/** Runs `work` while holding the schema lock, and returns what it returned. */
export type PruneLock = <T>(work: () => Promise<T>) => Promise<T>;

/** What a prune's claim on the schema lock names as its holder. */
const PRUNE_LOCK_COMMAND = "nextly prune";

/**
 * The lock `nextly prune` drops under: the one schema lock, waited for as
 * every command waits for it (about a minute, or `waitMs`), and then refused
 * naming its holder.
 */
export function pruneUnderSchemaLock(
  adapter: DrizzleAdapter,
  options: {
    waitMs?: number;
    ttlSeconds?: number;
    logger?: { warn?: (m: string) => void; info?: (m: string) => void };
    /** The command's busy-table bounds, for a busy SQLite database met while the lock is taken. */
    busyBounds?: BusyTableBounds;
  } = {}
): PruneLock {
  return async work => {
    const outcome = await withMigrateLock(
      adapter,
      adapter.getCapabilities().dialect,
      work,
      {
        command: PRUNE_LOCK_COMMAND,
        mode: "wait",
        waitMs: options.waitMs,
        ttlSeconds: options.ttlSeconds,
        releaseOnInterrupt: true,
        logger: options.logger,
        ...(options.busyBounds === undefined
          ? {}
          : { busyBounds: options.busyBounds }),
      }
    );
    // Only a wait given `isSettled` ends without running, and this one is not.
    if (!outcome.ran) {
      throw NextlyError.internal({
        logContext: { reason: "the prune ended without running" },
      });
    }
    return outcome.value;
  };
}

/**
 * What goes with an orphan's table: the collection's archived translations,
 * which its teardown deletes from the shared archive. Listed with the table,
 * and covered by naming it: they are the collection's data, and naming the
 * shared archive instead would cover every other entity's too. Left out when
 * the archive holds none for it, or when the caller has no way to count.
 */
async function archivedAlongside(
  slug: string,
  countArchived: RunPruneArgs["countArchived"]
): Promise<string | undefined> {
  if (countArchived === undefined) return undefined;
  const count = await countArchived(slug);
  if (count === 0) return undefined;
  return count === undefined
    ? "the collection's archived translations, if any"
    : `the collection's ${String(count)} archived ${count === 1 ? "translation" : "translations"}`;
}

/** The main table a companion belongs to (`dc_pages_locales` -> `dc_pages`). */
function companionMainTable(companionTable: string): string {
  return companionTable.replace(/_locales$/, "");
}

/** A kept column as the listing names it. */
function columnName({ table, column }: KeptColumn): string {
  return `${table}.${column}`;
}

/** What a prune would drop, read from the database as it stands. */
interface PrunePlan {
  orphans: DynamicCollectionRecord[];
  /** The orphans a departed plugin left or the history carries for one, kept and never dropped here. */
  keptForPlugins: KeptPluginCollection[];
  orphanedCompanions: string[];
  /** The tables left out of the drops (`prune-kept-tables.ts`). */
  keptTables: KeptTable[];
  /** The orphans that stay whole, since one of those points at their table. */
  heldOrphans: DynamicCollectionRecord[];
  keptColumns: KeptColumn[];
  /** Every table the drop would take, as the consent is asked about them. */
  deletions: Deletion[];
}

/**
 * `found` split into the orphans to drop and the collections kept for a plugin no longer in the
 * config, each with that plugin and whether its full uninstall has finished.
 */
async function keptForPluginsOf(
  args: Pick<
    RunPruneArgs,
    "departedPlugins" | "carriedForPlugins" | "uninstalledPlugins"
  >,
  found: readonly DynamicCollectionRecord[]
): Promise<{
  orphans: DynamicCollectionRecord[];
  keptForPlugins: KeptPluginCollection[];
}> {
  // A collection a plugin taken out of the config left is that plugin's data, kept on every road
  // until its own uninstall removes it: never an orphan to drop. Records that cannot be read keep
  // every plugin's collection.
  const departed =
    args.departedPlugins === undefined
      ? new Set<string>()
      : await args.departedPlugins();
  // A collection the migration history carries for a plugin no longer listed is kept whatever
  // that plugin's lifecycle state, as `migrate:create` keeps carrying it.
  const carried =
    (await args.carriedForPlugins?.()) ?? new Map<string, string>();
  /** The plugin an orphan is kept for, or undefined where it is an orphan to drop. */
  const keptFor = (orphan: DynamicCollectionRecord): string | undefined => {
    const recorded = carried.get(orphan.slug);
    if (recorded !== undefined) return recorded;
    const plugin = pluginOfSource(orphan.source);
    return plugin !== undefined &&
      (departed === undefined || departed.has(plugin))
      ? plugin
      : undefined;
  };
  const kept = found.map(orphan => ({ orphan, plugin: keptFor(orphan) }));
  // Read only where a collection is kept, to say how each is named.
  const uninstalled = kept.some(({ plugin }) => plugin !== undefined)
    ? ((await args.uninstalledPlugins?.()) ?? new Set<string>())
    : new Set<string>();
  const orphans: DynamicCollectionRecord[] = [];
  const keptForPlugins: KeptPluginCollection[] = [];
  for (const { orphan, plugin } of kept) {
    if (plugin === undefined) orphans.push(orphan);
    else
      keptForPlugins.push({
        slug: orphan.slug,
        plugin,
        uninstalled: uninstalled.has(plugin),
      });
  }
  return { orphans, keptForPlugins };
}

/**
 * Detect the orphaned pipeline collections and the companion tables whose main
 * table is gone, and list every table dropping them would take.
 */
async function planPrune(args: RunPruneArgs): Promise<PrunePlan> {
  const { orphans: found, keptForPlugins } = await keptForPluginsOf(
    args,
    await args.registry.findOrphanedCollections(args.currentSlugs)
  );

  // Catalog sweep for companions whose main table is already gone. With no registry row
  // pointing at them they are invisible to `findOrphanedCollections`; only a table listing
  // surfaces them.
  const allTables = await args.adapter.listTables();
  const liveTables = new Set(allTables);
  const strays = allTables
    .filter(isCompanionTable)
    .filter(t => !liveTables.has(companionMainTable(t)));

  // A table only named like a companion, which something registered stores in, is none of these.
  // Asked only where there is one the prune would drop.
  const named =
    strays.length > 0 ||
    found.some(({ tableName }) => liveTables.has(`${tableName}_locales`));
  const left = named ? await args.keeps?.(found, strays) : undefined;
  const keptTables = left?.tables ?? [];
  const keeps = new Set(keptTables.map(({ table }) => table));
  const orphans = found.filter(({ slug }) => left?.orphans.has(slug) !== true);
  const heldOrphans = found.filter(
    ({ slug }) => left?.orphans.has(slug) === true
  );
  const orphanedCompanions = strays.filter(table => !keeps.has(table));

  // Every table the drop would take, each orphan's companion with it, judged
  // as one: a consent that leaves one out drops none of them.
  const deletions: Deletion[] = [];
  for (const orphan of orphans) {
    deletions.push({
      kind: "table",
      table: orphan.tableName,
      alongside: await archivedAlongside(orphan.slug, args.countArchived),
    });
    const companion = `${orphan.tableName}_locales`;
    if (liveTables.has(companion) && !keeps.has(companion)) {
      deletions.push({ kind: "table", table: companion });
    }
  }
  deletions.push(
    ...orphanedCompanions.map(table => ({ kind: "table" as const, table }))
  );
  // Asked about with the tables, under the one consent: their values go too.
  const keptColumns = (await args.keptColumns?.()) ?? [];
  deletions.push(
    ...[...keptColumns, ...(args.releasedByMigration ?? [])].map(
      ({ table, column }) => ({ kind: "column" as const, table, column })
    )
  );
  return {
    orphans,
    heldOrphans,
    keptForPlugins,
    orphanedCompanions,
    keptTables,
    keptColumns,
    deletions,
  };
}

/**
 * A plan as one comparable value: each orphan by slug and table, and each
 * deletion as the consent listed it, in a fixed order so two reads of an
 * unchanged database compare equal whatever order the database returned.
 */
function planKey(plan: PrunePlan): string {
  return JSON.stringify({
    orphans: plan.orphans.map(o => `${o.slug}:${o.tableName}`).sort(),
    deletions: plan.deletions
      .map(d =>
        d.kind === "table"
          ? JSON.stringify([d.table, d.alongside ?? ""])
          : JSON.stringify(d)
      )
      .sort(),
  });
}

/**
 * A plan's deletions as the consent listed them (`dc_a`, or `dc_a, with the
 * collection's 3 archived translations`), for a refusal to show what changed.
 */
function plannedTables(plan: PrunePlan): string[] {
  return plan.deletions
    .flatMap(d =>
      d.kind === "table"
        ? [
            d.alongside === undefined
              ? d.table
              : `${d.table}, with ${d.alongside}`,
          ]
        : []
    )
    .sort();
}

/**
 * Core prune logic (D14): detect orphaned pipeline collections, then drop
 * their physical table + metadata once `approve` allows every table it would
 * drop, or drop nothing. A prune that drops refuses, before its first drop
 * and for the whole set, while anything outside the orphans depends on one
 * of them (`assertNothingDependsOn`). Kept free of CLI/IO concerns for
 * unit/integration testing.
 *
 * The drop runs inside `lock`, taken only once `approve` has answered so no
 * lock is held while a person is asked. Inside it the plan is read again, and
 * a plan that differs from the one approved is refused with nothing dropped:
 * the consent was given for that list and no other.
 */
export async function runPrune(args: RunPruneArgs): Promise<PruneResult> {
  const consented = await planPrune(args);
  const slugs = consented.orphans.map(o => o.slug);
  const nothingDropped: PruneResult = {
    orphans: slugs,
    keptForPlugins: consented.keptForPlugins,
    dropped: [],
    orphanedCompanions: consented.orphanedCompanions,
    keptTables: consented.keptTables,
    droppedCompanions: [],
    planned: consented.deletions,
    keptColumns: consented.keptColumns.map(columnName),
    droppedColumns: [],
    consented: false,
  };
  // A dry run asks the question a real prune asks before its first drop,
  // without asking for consent first: its refusal is the real run's.
  if (args.dryRun === true) {
    if (consented.deletions.length === 0) return nothingDropped;
    const compile = args.extensionSchema;
    try {
      await args.registry.assertNothingDependsOn(
        slugs,
        compile === undefined
          ? {}
          : { extensionSchema: () => compile(unconfigured(consented)) }
      );
    } catch (error) {
      // Something still depends on an orphan: the real prune's refusal.
      if (!NextlyError.is(error) || error.code !== "CONFLICT") throw error;
      return { ...nothingDropped, refusal: error.publicMessage };
    }
    return nothingDropped;
  }
  if (
    consented.deletions.length === 0 ||
    !(await args.approve(consented.deletions))
  ) {
    return nothingDropped;
  }
  return args.lock(async () => {
    const current = await planPrune(args);
    if (planKey(current) !== planKey(consented)) {
      throw planChangedAfterConsent({
        command: PRUNE_LOCK_COMMAND,
        message:
          "What `nextly prune` would drop changed after it was agreed to, so nothing was dropped. " +
          "Run `nextly prune` again to see what it would drop now.",
        agreed: plannedTables(consented),
        current: plannedTables(current),
      });
    }
    return dropPlanned(args, consented);
  });
}

/** What a busy-table report and the schema lock's mark call the prune. */
const PRUNE_CHANGE = "nextly prune";

/**
 * Runs a prune's schema statements in order, each named by `name` in a report, and returns what
 * the report calls each one that ran: in tries for a busy table where `busyTable` is given (with
 * `appliedBefore`, the earlier drops of this prune), else once each through `adapter`.
 */
async function runPruneStatements(
  args: Pick<RunPruneArgs, "adapter" | "busyTable">,
  statements: readonly string[],
  name: (index: number) => string,
  appliedBefore: readonly string[]
): Promise<readonly string[]> {
  if (args.busyTable === undefined) {
    for (const statement of statements) {
      await args.adapter.executeQuery(statement);
    }
    return statements.map((_, index) => `${PRUNE_CHANGE}: ${name(index)}`);
  }
  return runStatementsInTries(args.busyTable.adapter, statements, {
    change: PRUNE_CHANGE,
    bounds: args.busyTable.bounds,
    notify: args.busyTable.notify,
    appliedBefore,
    name,
  });
}

/** Every collection of `plan` the configuration no longer declares, which the schema is compiled with. */
const unconfigured = (plan: PrunePlan) => [
  ...plan.orphans,
  ...plan.heldOrphans,
];

/** Drop what `plan` lists: the orphans' tables and metadata, then the stray companions. */
async function dropPlanned(
  args: RunPruneArgs,
  plan: PrunePlan
): Promise<PruneResult> {
  const { orphans, orphanedCompanions } = plan;
  const slugs = orphans.map(o => o.slug);

  // Before the first drop and for the whole set: a refusal part way through
  // would leave some orphans dropped and the rest not, and orphans that point
  // only at each other go together.
  const compile = args.extensionSchema;
  await args.registry.assertNothingDependsOn(
    slugs,
    compile === undefined
      ? {}
      : { extensionSchema: () => compile(unconfigured(plan)) }
  );

  // Dialect-safe identifier quoting + FK-safe drop, mirroring the sibling drop
  // sites (collection-sync-service.ts): MySQL uses backticks; Postgres needs
  // CASCADE; SQLite uses neither.
  const { dialect } = args.adapter.getCapabilities();
  const q = dialect === "mysql" ? "`" : '"';
  const cascade = dialect !== "sqlite" && dialect !== "mysql" ? " CASCADE" : "";

  // The kept columns first, so a column that cannot be dropped stops the prune
  // before any table goes. A type's own table stays, with only the column the
  // site no longer keeps taken from it.
  // What a busy-table report names as dropped before the statement that stopped.
  const applied: string[] = [];
  const droppedColumns = await dropKeptColumns(
    args,
    dialect,
    q,
    plan.keptColumns,
    applied
  );

  const dropped: string[] = [];
  for (const orphan of orphans) {
    // Companion first — it holds an FK to `<main>.id`, so the main-table drop below would
    // otherwise orphan it (Postgres CASCADE) or be rejected by the FK (MySQL). This also
    // purges the collection's rows from the shared `nextly_i18n_archive`.
    await teardownEntityI18n({
      adapter: args.adapter,
      slug: orphan.slug,
      tableName: orphan.tableName,
      kind: "collection",
      keepsTable: plan.keptTables.some(
        ({ table }) => table === `${orphan.tableName}_locales`
      ),
    });
    // Drop the physical data table, then the metadata row (force-bypass the
    // pipeline lock — prune is the explicit, authorized drop path).
    applied.push(
      ...(await runPruneStatements(
        args,
        [`DROP TABLE IF EXISTS ${q}${orphan.tableName}${q}${cascade}`],
        () => `the drop of table ${JSON.stringify(orphan.tableName)}`,
        applied
      ))
    );
    await args.registry.deleteCollection(orphan.slug, { force: true });
    dropped.push(orphan.slug);
  }

  // Sweep the companions whose main table is already gone. There is no FK left to order
  // around, and no registry row to name the entity — a slug cannot be derived from the
  // table name because entities may declare a custom `tableName`, so `dc_articles` can
  // belong to slug `blog`. Passing `null` drops the table and leaves the shared archive
  // untouched rather than purging rows that may belong to a different entity.
  const droppedCompanions: string[] = [];
  for (const companion of orphanedCompanions) {
    await teardownEntityI18n({
      adapter: args.adapter,
      slug: null,
      tableName: companionMainTable(companion),
    });
    droppedCompanions.push(companion);
  }

  return {
    orphans: slugs,
    keptForPlugins: plan.keptForPlugins,
    dropped,
    orphanedCompanions,
    keptTables: plan.keptTables,
    droppedCompanions,
    planned: plan.deletions,
    keptColumns: plan.keptColumns.map(columnName),
    droppedColumns,
    consented: true,
  };
}

/**
 * Drop the kept columns, each covering index first where the dialect needs
 * it: SQLite drops neither a column an index covers nor the index with it,
 * and MySQL no column a functional index names; PostgreSQL takes them with
 * the column. Each index once, though several kept columns share it. The
 * statements run in order as one list (`runPruneStatements`), and what ran is
 * added to `applied`.
 */
async function dropKeptColumns(
  args: Pick<RunPruneArgs, "adapter" | "busyTable">,
  dialect: string,
  q: string,
  keptColumns: readonly KeptColumn[],
  applied: string[]
): Promise<string[]> {
  const indexes = new Map<string, { table: string; index: string }>();
  for (const kept of keptColumns) {
    for (const index of kept.indexes ?? []) {
      indexes.set(`${kept.table}\u0000${index}`, { table: kept.table, index });
    }
  }
  // Each statement with what a report calls it: names of tables, indexes and columns, never text.
  const steps: { statement: string; name: string }[] = [];
  for (const { table, index } of indexes.values()) {
    const name = `the drop of index ${JSON.stringify(index)} on ${JSON.stringify(table)}`;
    if (dialect === "sqlite") {
      steps.push({ statement: `DROP INDEX IF EXISTS ${q}${index}${q}`, name });
    } else if (dialect === "mysql") {
      steps.push({
        statement: `DROP INDEX ${q}${index}${q} ON ${q}${table}${q}`,
        name,
      });
    }
  }
  for (const kept of keptColumns) {
    steps.push({
      statement: `ALTER TABLE ${q}${kept.table}${q} DROP COLUMN ${q}${kept.column}${q}`,
      name: `the drop of column ${JSON.stringify(columnName(kept))}`,
    });
  }
  if (steps.length === 0) return [];
  applied.push(
    ...(await runPruneStatements(
      args,
      steps.map(step => step.statement),
      index => steps[index]?.name ?? "",
      applied
    ))
  );
  return keptColumns.map(columnName);
}

/** The select surface of a Drizzle handle the archive count reads through. */
interface ArchiveCountDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): Promise<Array<{ n: number | string }>>;
    };
  };
}

/**
 * How many archived translations a collection's teardown removes: its rows in
 * the shared archive, by slug and kind, as the teardown scopes its delete. 0
 * when there is no archive. Undefined when that cannot be told: the count
 * failed, or the archive holds rows for the slug whose kind is not yet known,
 * which the teardown labels and may then remove.
 */
export async function countArchivedTranslations(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  slug: string
): Promise<number | undefined> {
  try {
    if (!(await adapter.tableExists("nextly_i18n_archive"))) return 0;
    const db = adapter.getDrizzle<ArchiveCountDb>();
    const { nextlyI18nArchive } = nextlyI18nArchiveTables(dialect);
    const rowsOfKind = async (kind: string) => {
      const [row] = await db
        .select({ n: count() })
        .from(nextlyI18nArchive)
        .where(
          and(
            eq(nextlyI18nArchive.collection, slug),
            eq(nextlyI18nArchive.entityKind, kind)
          )
        );
      return Number(row?.n ?? 0);
    };
    if ((await rowsOfKind(UNKNOWN_ARCHIVE_KIND)) > 0) return undefined;
    return await rowsOfKind("collection");
  } catch {
    return undefined;
  }
}

interface PruneCommandOptions {
  acceptDataLoss?: AcceptDataLossOption;
  /** The earlier spelling of the consent, honoured with a deprecation notice. */
  force?: boolean;
  /** `--dry-run`: name what would be dropped, drop and ask nothing. */
  dryRun?: boolean;
  config?: string;
  cwd?: string;
  /**
   * How long a held schema lock is waited for, in milliseconds, before the
   * run stops naming its holder. Absent, the lock's own wait.
   */
  lockWaitMs?: number;
  /** One try's bound for a busy table, in whole seconds, as typed (`--lock-timeout`). */
  lockTimeout?: string;
  /** Every try's bound together, in whole seconds, as typed (`--lock-timeout-total`). */
  lockTimeoutTotal?: string;
}

/**
 * `prune`'s data-loss consent: `--accept-data-loss` or
 * `NEXTLY_ACCEPT_DATA_LOSS`, with `--force` honoured as the earlier spelling
 * and named deprecated.
 */
export function pruneConsent(
  options: Pick<PruneCommandOptions, "acceptDataLoss" | "force">,
  warn: (message: string) => void
): DataLossConsent {
  return readDataLossConsent({
    flag: options.acceptDataLoss,
    honours: ["prune --force"],
    earlierFlags: options.force ? ["prune --force"] : [],
    warn,
  });
}

/**
 * The `approve` a prune runs with: the tables counted where the database
 * answers, then judged by the consent. Covered, or agreed to at a terminal,
 * they are dropped. Otherwise the run stops before anything is dropped, and
 * exits 1: a no at the terminal names the consent that drops without asking;
 * with no consent and nobody to ask, the refusal lists what it would drop and
 * that consent; and a consent naming tables that leaves one out is refused
 * outright: the operator named what may go, and this is not it.
 */
export function pruneApproval(args: {
  consent: DataLossConsent;
  interactive: boolean;
  ask: (question: string) => Promise<boolean>;
  print: (line: string) => void;
  db: unknown;
  dialect: SupportedDialect;
}): (deletions: Deletion[]) => Promise<boolean> {
  return async deletions => {
    const verdict = await judgeDataLoss({
      deletions: await countDeletions(deletions, args.db, args.dialect),
      consent: args.consent,
      interactive: args.interactive,
      ask: args.ask,
      print: args.print,
    });
    requireConsented(verdict);
    return true;
  };
}

/** Execute the `nextly prune` command. */
export async function runPruneCommand(
  options: PruneCommandOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  logger.header("Prune");
  // The busy-table bounds are checked first, so a value outside its range is refused before
  // anything is read or changed.
  const bounds = busyTableBounds({
    flags: {
      lockTimeout: options.lockTimeout,
      lockTimeoutTotal: options.lockTimeoutTotal,
    },
    env: process.env,
  });
  // Read, and a malformed one refused, before anything connects.
  const consent = pruneConsent(options, m => logger.warn(m));

  const dbValidation = requireDatabaseEnv(logger);

  const configResult = await loadConfig({
    // Reads the app's entities: with no configuration file it refuses rather than act on none.
    missing: "refuse",
    configPath: options.config,
    cwd: options.cwd,
  });
  const currentSlugs = (configResult.config.collections ?? []).map(c => c.slug);

  const adapter = await openOrConnect(
    { dialect: dbValidation.dialect, databaseUrl: dbValidation.databaseUrl },
    options.dryRun === true,
    logger
  );
  if (adapter === undefined) return;

  try {
    // The ORM resolves tables through a SchemaRegistry, and this command creates none of
    // its own, so registry-table reads and the component sweep both need one. Static system
    // tables first, then every component's `comp_` table, which the sweep deletes rows from.
    const drizzleAdapter = adapter as unknown as DrizzleAdapter;
    const { dialect } = drizzleAdapter.getCapabilities();
    const schemaRegistry = installRegistryResolver(drizzleAdapter);
    await registerComponentSchemas({
      adapter: drizzleAdapter,
      registry: schemaRegistry,
      dialect,
      logger,
    });

    const registry = new CollectionRegistryService(
      adapter as unknown as DrizzleAdapter,
      logger
    );
    // What a plugin's scope keeps on types switched off: dropped with the rest
    // here, or, on a site that keeps migration files, by a migration below.
    const kept = await keptColumnsFor({
      cwd: options.cwd,
      migrationsDir: configResult.config.db.migrationsDir,
      adapter: drizzleAdapter,
      dialect,
      types: () =>
        currentTypes({
          configured: configuredTypes(configResult.config),
          deferredExtends: configResult.deferredExtends ?? [],
          registries: {
            collections: registry,
            singles: new SingleRegistryService(drizzleAdapter, logger),
          },
        }),
    });
    const result = await runPrune({
      keptColumns: kept.live,
      releasedByMigration: kept.inMigration,
      dryRun: options.dryRun === true,
      // Each drop waits for a busy table in tries; each try's notice goes to standard error, kept
      // back under --quiet.
      busyTable: {
        adapter: drizzleAdapter,
        bounds,
        notify: busyTableNotices(logger),
      },
      registry,
      adapter: adapter as unknown as Parameters<typeof runPrune>[0]["adapter"],
      currentSlugs,
      departedPlugins: () =>
        readDepartedPlugins({
          adapter: drizzleAdapter,
          dialect,
          configured: configuredPluginNames(configResult.config.plugins ?? []),
        }),
      uninstalledPlugins: () =>
        readUninstalledPlugins({ adapter: drizzleAdapter, dialect }),
      // Read as `migrate:create` reads it: the newest snapshot, and for one written before
      // snapshots named each entity's plugin, this database's registry rows.
      carriedForPlugins: () =>
        collectionsCarriedForPlugins({
          metaDir: resolve(
            options.cwd ?? process.cwd(),
            configResult.config.db.migrationsDir,
            "meta"
          ),
          declared: {
            collections: configResult.config.collections ?? [],
            singles: configResult.config.singles ?? [],
            components: configResult.config.fieldGroups ?? [],
          },
          configured: configuredPluginNames(configResult.config.plugins ?? []),
          fromDatabase: () =>
            readEntityProvenance(drizzleAdapter.getDrizzle(), dialect),
        }),
      countArchived: slug =>
        countArchivedTranslations(drizzleAdapter, dialect, slug),
      keeps: async (orphans, strays) => {
        // Loaded when a prune finds something to drop, not with every command.
        const { tablesPruneKeeps } = await import("./prune-kept-tables");
        return tablesPruneKeeps({
          adapter: drizzleAdapter,
          logger,
          orphans,
          strays,
        });
      },
      approve: pruneApproval({
        consent,
        interactive: canPrompt(),
        ask: askToDeleteInTerminal,
        print: line => logger.info(line),
        db: drizzleAdapter.getDrizzle(),
        dialect,
      }),
      // Taken once the consent has answered, never while a prompt waits.
      lock: pruneUnderSchemaLock(drizzleAdapter, {
        waitMs: options.lockWaitMs,
        ttlSeconds: configResult.config.db.migrateLockTtlSeconds,
        logger: {
          warn: message => logger.warn(message),
          info: message => logger.info(message),
        },
        busyBounds: bounds,
      }),
      // Compiled here, not published: this command serves nothing, and only
      // reads what the configured plugins and the app declare.
      extensionSchema: async orphans => {
        // Loaded when a prune that drops asks, not with every command.
        const { compileExtensionSchemaWith } = await import(
          "../../domains/collections/services/collection-dependents-schema"
        );
        return compileExtensionSchemaWith({
          config: configResult.config,
          dialect,
          removedCollections: orphans,
          logger: { warn: message => logger.warn(message) },
        });
      },
    });

    // The collections a departed plugin left, kept, each with its plugin and, where it works, the
    // way to remove its data, as `db:sync` names them.
    reportPruneKeptCollections(
      result.keptForPlugins,
      configResult.config.collections ?? [],
      logger
    );

    if (result.keptTables.length > 0) {
      logger.info(
        `Kept ${result.keptTables.length} table(s) something else still uses: ${result.keptTables
          .map(({ table, because }) => `${table}, ${because}`)
          .join("; ")}`
      );
    }

    // A dry run names what the real prune drops, in the consent's words.
    if (options.dryRun === true) {
      reportDryRun(logger, {
        changes: result.refusal ? [] : deletionChanges(result.planned),
        refusals: result.refusal ? [result.refusal] : [],
      });
      return;
    }

    // The listing and the consent that drops it were printed by the
    // judgement; what remains is what was done.
    if (result.orphans.length === 0 && result.keptTables.length === 0) {
      logger.info("No orphaned plugin/code collections found.");
    } else if (result.dropped.length === 0 && result.orphans.length > 0) {
      logger.info(`Orphaned (retained): ${result.orphans.join(", ")}`);
    } else if (result.dropped.length > 0) {
      logger.info(
        `Dropped ${result.dropped.length} orphaned collection(s): ${result.dropped.join(", ")}`
      );
    }

    await finishKeptColumns(result, kept.inMigration, options, context);

    // Reported separately: these have no registry row, so they are not "collections" from
    // the operator's point of view and would be confusing to fold into the counts above.
    if (result.orphanedCompanions.length > 0) {
      if (result.droppedCompanions.length === 0) {
        logger.info(
          `Orphaned localization tables (retained): ${result.orphanedCompanions.join(", ")}`
        );
      } else {
        logger.info(
          `Dropped ${result.droppedCompanions.length} orphaned localization table(s): ${result.droppedCompanions.join(", ")}`
        );
      }
    }
  } finally {
    await adapter.disconnect();
  }
}

/**
 * What the prune did with the columns kept for switched-off types: names the
 * ones it dropped, and on a site that keeps migration files writes the
 * migration that drops them, agreed to with the rest before anything was
 * dropped.
 */
async function finishKeptColumns(
  result: PruneResult,
  inMigration: readonly KeptColumn[],
  options: PruneCommandOptions,
  context: CommandContext
): Promise<void> {
  if (result.droppedColumns.length > 0) {
    context.logger.info(
      `Dropped ${result.droppedColumns.length} column(s) kept for switched-off types: ${result.droppedColumns.join(", ")}`
    );
  }
  if (result.consented && inMigration.length > 0) {
    // Everything the consent agreed to, orphaned tables included, not only the kept columns.
    await writeReleaseMigration(options, context, result.planned);
  }
}

/**
 * On a site that keeps migration files, write the migration that drops the
 * kept columns the consent agreed to: every environment then drops them at
 * its next `nextly migrate`, and none is left with a history listing columns
 * its database lacks. What the consent agreed to is handed on, so the
 * migration is written without asking about it again.
 */
async function writeReleaseMigration(
  options: PruneCommandOptions,
  context: CommandContext,
  agreed: readonly Deletion[]
): Promise<void> {
  // Loaded only when a migration is written, not with every prune.
  const { runMigrateCreate } = await import("./migrate-create");
  await runMigrateCreate(
    "drop-columns-kept-for-switched-off-types",
    {
      cwd: options.cwd,
      config: options.config,
      releaseHeldBack: true,
      // Its other deletions, if the config has any, are covered as prune's consent covers them.
      acceptDataLoss: options.acceptDataLoss,
      approvedDeletions: agreed,
    },
    context
  );
}

/** The action of `nextly prune`, loaded when it runs. */
export async function pruneAction(
  cmdOptions: {
    acceptDataLoss?: AcceptDataLossOption;
    force?: boolean;
    dryRun?: boolean;
    lockTimeout?: string;
    lockTimeoutTotal?: string;
  },
  cmd: Command
): Promise<void> {
  const globalOpts = cmd.optsWithGlobals();
  const context = createContext(globalOpts);
  try {
    await runPruneCommand(
      { ...cmdOptions, config: globalOpts.config, cwd: globalOpts.cwd },
      context
    );
  } catch (error) {
    exitWithError(context.logger, error);
  }
}
