/**
 * What a migrate deletes, and the consent it needs: file deletions judged, leftover
 * translations, core and plugin deletions pending, and the units a run is made of.
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { resolveRegistryNameFromCatalog } from "../../../domains/field-groups/storage/resolve-storage-names";
import { refuseAnswersInAnotherLanguage } from "../../../domains/i18n/migration/answer-language";
import { refuseMigrationFilesLosingDefinition } from "../../../domains/i18n/migration/move-keeps-definition";
import { siteDefaultLanguage } from "../../../domains/i18n/migration/transition-recorder";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { canPrompt } from "../../../domains/schema/migrate/can-prompt";
import { planCoreDeletions } from "../../../domains/schema/migrate/core-reconcile";
import {
  countDeletions,
  resolveDataLossConsent,
  type DataLossConsent,
  type Deletion,
} from "../../../domains/schema/migrate/data-loss-consent";
import {
  deletionsDone,
  deletionsDoneLines,
} from "../../../domains/schema/migrate/deletions-done";
import {
  leftoverTranslationsTables,
  type LeftoverTranslations,
} from "../../../domains/schema/migrate/dropped-entity-leftovers";
import {
  retiredByRun,
  withEntityCoverage,
} from "../../../domains/schema/migrate/entity-shared-rows";
import {
  readDeletionFacts,
  runDeletions,
  runStatements,
} from "../../../domains/schema/migrate/file-deletions";
import {
  pluginModuleStatements,
  type PluginMigration,
} from "../../../domains/schema/migrate/plugin/plugin-migration";
import {
  moduleTargetTables,
  pendingPluginModules,
  type PluginMigrationSet,
} from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import { readRegistrySource } from "../../../domains/schema/migrate/registry-source";
import {
  refuseRenamesOntoTakenTargets,
  type SchemaShape,
} from "../../../domains/schema/migrate/rename-preflight";
import { splitSqlStatements } from "../../../domains/schema/migrate/split-sql";
import type { SettingsEntityKind } from "../../../domains/schema/migrate-create/entity-settings";
import { fileDeletionsNamingGoingIndexes } from "../../../domains/schema/ownership/going-index-consent";
import type { KeptPluginElement } from "../../../domains/schema/ownership/recorded-plugins";
import { readingOthersElements } from "../../../domains/schema/ownership/removed-elements";
import { readDdlEventTriggers } from "../../../domains/schema/pipeline/live-table-facts";
import { describeError } from "../../../errors/describe-error";
import { strandedDropReason } from "../../../init/underscored-single-columns";
import { getCoreTableNames } from "../../../schemas/core-schema";
import type { CommandContext } from "../../context";
import type { SupportedDialect } from "../../utils/adapter";
import {
  askToDeleteInTerminal,
  deletionSource,
  eventTriggerNotice,
  judgeRunDeletions,
  textDigest,
  type Agreement,
  type DeletionSource,
  readDataLossConsent,
} from "../../utils/data-loss-consent";
import {
  CORE_UPGRADE_LABEL,
  coreUpgradeSource,
  judgeCoreDeletions,
} from "../upgrade-steps/core-upgrade-consent";

import type { MigrateCoreDeps } from "./core-contract";
import { phaseOneFieldGroupRegistry } from "./core-steps";
import {
  appFilesInStep,
  appliedPluginModules,
  fileRunPlan,
} from "./files-and-history";
import type { MigrateCommandOptions, ParsedMigration } from "./options";
import {
  listMigrationFiles,
  refuseUnsettledRetirements,
} from "./pending-files";
import { appStepAfter } from "./streams";

/**
 * Refuses, before the run changes anything, an app migration file it would
 * apply that deletes data (`pendingRunDeletions`, read from the files'
 * statements for this dialect, never from a header, each file against the
 * schema as the files before it leave it) unless the consent covers every
 * deletion in it, naming the file and each deletion (`judgeRunDeletions`).
 *
 * Asked twice. Before the lock (`agreed` absent), a person at a terminal is
 * shown every file's deletions, each file named above its own, and asked once
 * for the whole run; a decline stops the run with nothing changed. Under the
 * lock (`agreed` given), the files are judged again against
 * the database as it stands then, and only what was agreed is accepted without
 * asking: anything new is refused rather than asked about while other runs
 * wait. Returns the deletions agreed to.
 *
 * Every pending file within `--step` is judged; the plugin modules a run
 * applies first may leave the step fewer app files than that, so this can ask
 * about a file the run then leaves for the next one, never miss one it runs.
 */
export async function judgeFileDeletions(
  deps: MigrateCoreDeps,
  agreed?: Agreement
): Promise<{
  agreement: Agreement;
  files: ReadonlyMap<string, string>;
  /** The translations tables deleted entities left that this judgement covered. */
  leftovers: readonly string[];
  /** Each deletion judged, with the file it was listed under. */
  judged: ReadonlyMap<Deletion, string>;
}> {
  const consent = runConsent(deps);
  const listed = await listMigrationFiles(
    deps.adapter,
    deps.db,
    deps.dialect,
    deps.migrationsDir,
    deps.logger
  );
  const plan = fileRunPlan(listed, deps.step);
  // Each deletion keeps the file it comes from, by identity, for the listing
  // and for binding an agreement to the file as it stands.
  const sources = new Map<Deletion, DeletionSource>();
  // What the core upgrade deletes comes first, as the core upgrade runs
  // first, listed under its own heading and asked about in the same question.
  // Read before the lock only: under it, the core reconcile judges its own
  // deletions against this agreement (`judgeCoreDeletionsAgreed`), from the
  // one diff it applies.
  if (agreed === undefined) {
    for (const deletion of await coreRunDeletions(deps)) {
      sources.set(deletion, coreUpgradeSource(deletion));
    }
  }
  // The plugin modules a run applies first, then the app files within the
  // step, read as one run in that order.
  const fileUnits = listed.flatMap(({ file }) =>
    plan.runs.has(file) ? [fileUnit(file, deps.dialect)] : []
  );
  const modules = await moduleUnits(deps);
  // A module or file renaming a column or a table onto one already there is refused here, before
  // any statement and before anyone is asked to consent to the run: on MySQL, which commits each
  // schema statement as it runs, the database's own refusal would stop the unit part-way. Asked
  // with this judgement both times, so again under the lock against the database as it stands.
  // Only what this run reaches is judged: the modules, then the files the step leaves them
  // (`appFileUnits`). A rename after another change to the same table in the run is left to the
  // runner's failure (`renamesOntoTakenTargets`).
  await refuseRenamesOntoTakenTargets(
    [
      ...modules,
      ...appFileUnits(
        listed,
        appStepAfter(deps.step, modules.length),
        deps.dialect
      ),
    ],
    deps.db,
    deps.dialect
  );
  // So is a file whose snapshot says an entity is removed while its statements do not plainly drop
  // its table: nothing would say whether its documents ended (`retired-entities.ts`).
  await refuseUnsettledRetirements(
    listed.map(({ file }) => file),
    new Set(appFilesInStep(listed, appStepAfter(deps.step, modules.length))),
    resolve(deps.migrationsDir, "meta"),
    deps.dialect
  );
  // A file turning translation on or off whose move would lose a column's comment, character set
  // or collation is refused here too, before any statement (`refuseMigrationFilesLosingDefinition`).
  await refuseMigrationFilesLosingDefinition(
    // The files the step leaves the run after the modules, as the rename refusal above judges.
    appFilesInStep(listed, appStepAfter(deps.step, modules.length)),
    deps.db,
    deps.dialect
  );
  // A file whose answers are decided in another language than this database's default settles other
  // rows than the ones they were given for, so it is refused here too, before any statement and
  // before anyone is asked to consent to what it deletes (`refuseAnswersInAnotherLanguage`). One
  // with no entry to settle here is not.
  await refuseAnswersInAnotherLanguage(
    appFilesInStep(listed, appStepAfter(deps.step, modules.length)),
    {
      units: [
        ...modules,
        ...appFileUnits(
          listed,
          appStepAfter(deps.step, modules.length),
          deps.dialect
        ),
      ],
      adapter: deps.adapter as unknown as DrizzleAdapter,
      db: deps.db,
      dialect: deps.dialect,
    },
    () => defaultLanguageOf(deps)
  );
  const units = [...modules, ...fileUnits];
  // The translations tables deleted entities left standing, asked about with the files' deletions
  // and dropped by the metadata pass once covered: a table drop runs only under the consent.
  const leftovers =
    deps.judgeLeftoverTranslations === true
      ? await leftoverTranslationsOf(
          deps,
          // The app files the run applies, from the window it runs them in: plugin modules
          // take their part of a step first (`appStepAfter`), as the run applies them.
          new Set(
            appFileUnits(
              listed,
              appStepAfter(deps.step, modules.length),
              deps.dialect
            ).map(unit => unit.label)
          )
        )
      : [];
  if (leftovers.length > 0) {
    const source = deletionSource(
      LEFTOVER_TRANSLATIONS_LABEL,
      leftovers.map(left => left.table).join("\n")
    );
    for (const deletion of await leftoverDeletions(leftovers, deps)) {
      sources.set(deletion, source);
    }
  }
  // A file's drop of a declared Single's column an earlier release made under the wrong name
  // carries why, so the listing and the refusal name it as the development push does.
  const reasonOf = strandedDropReason(deps.declaredSingles, deps.dialect);
  for (const { unit, deletions } of await pendingRunDeletions(
    units,
    deps.db,
    deps.dialect,
    { adapter: deps.adapter, migrationsDir: deps.migrationsDir },
    // This run reconciles Nextly's own tables first (Phase 1), before a module or a file.
    true
  )) {
    const source = deletionSource(unit.label, unit.text);
    // A drop of a declared Single's column an earlier release misnamed says why first. Then an
    // app file's removed column names the departed plugins' indexes it takes; a plugin module's
    // deletions are its own plugin's (`going-index-consent.ts`).
    const reasoned = deletions.map(deletion =>
      withDropReason(deletion, reasonOf)
    );
    const named = fileUnits.includes(unit)
      ? await fileDeletionsNamingGoingIndexes({
          deletions: reasoned,
          label: unit.label,
          db: deps.db,
          dialect: deps.dialect,
          extensionSchema: deps.extensionSchema ?? null,
          configuredPlugins: deps.declaredPlugins,
        })
      : reasoned;
    for (const deletion of named) sources.set(deletion, source);
  }
  // A refusal, or a no at the terminal (`DATA_LOSS_DECLINED`, exit 1),
  // throws before anything changes.
  const agreement = await judgeRunDeletions({
    sources,
    consent,
    agreed,
    interactive: deps.interactive,
    askToDelete: deps.askToDelete,
    warn: line => deps.logger.warn(line),
    notice:
      sources.size === 0
        ? undefined
        : await eventTriggerNotice(eventTriggersOf(deps)),
    ...(deps.tellDeletionsAfter === undefined
      ? {}
      : { toldAfter: deps.tellDeletionsAfter }),
  });
  // Each app file judged, by filename, with the digest of the UP judged.
  const files = new Map(
    fileUnits.map(unit => [unit.label, textDigest(unit.text)])
  );
  return {
    agreement,
    files,
    leftovers: leftovers.map(left => left.table),
    judged: new Map(
      [...sources].map(([deletion, { label }]) => [deletion, label])
    ),
  };
}

/**
 * Says what became of `judged` now the run has ended, however it ended
 * (`deletionsDone`): what is gone, what is still there and what could not be
 * checked. For a run whose log is read afterwards (`tellDeletionsAfter`), asked
 * while it still holds the lock. It only reads and says, so a
 * failure of its own is said and changes nothing of how the run ended.
 */
export async function tellDeletionsDone(
  deps: MigrateCoreDeps,
  judged: ReadonlyMap<Deletion, string>,
  coreUpgraded: boolean
): Promise<void> {
  if (deps.tellDeletionsAfter !== true || judged.size === 0) return;
  try {
    const isApplied = new SchemaEventsRepository(
      deps.db,
      deps.dialect
    ).appliedFileReader();
    const done = await deletionsDone(judged, {
      db: deps.db,
      dialect: deps.dialect,
      adapter: deps.adapter,
      ran: label =>
        label === CORE_UPGRADE_LABEL
          ? Promise.resolve(coreUpgraded)
          : isApplied(label),
    });
    for (const line of deletionsDoneLines(done, each => judged.get(each))) {
      deps.logger.warn(line);
    }
  } catch (error) {
    deps.logger.warn(
      `What this run deleted could not be read back: ${describeError(error)}`
    );
  }
}

/** The database's default language, as the run was given it or as Settings stores it. */
export function defaultLanguageOf(
  deps: Pick<MigrateCoreDeps, "adapter" | "defaultLanguage">
): Promise<string> {
  return (
    deps.defaultLanguage?.() ??
    siteDefaultLanguage(deps.adapter as unknown as DrizzleAdapter, {})
  );
}

/** The word a deletion's reason names each kind of entity by. */
const KIND_WORDS: Record<SettingsEntityKind, string> = {
  collection: "collection",
  single: "Single",
  fieldGroup: "field group",
};

/**
 * The translations tables the entities the run's migrations dropped left
 * standing (`leftoverTranslationsTables`), read from the history the run ends
 * at: the applied records and `runFiles`, the app files this run applies. An
 * entity a pending file of the run makes again is not dropped there, so its
 * old table is not asked about, as the metadata pass, reading the same history
 * once the files have run, would not drop it. None where it cannot be read.
 */
export async function leftoverTranslationsOf(
  target: Pick<MigrateCoreDeps, "adapter" | "db" | "dialect" | "migrationsDir">,
  runFiles: ReadonlySet<string>
): Promise<LeftoverTranslations[]> {
  // A database without the ledger yet (a first run) has applied no file, so
  // no deleted entity left anything; the ledger is not read where it is absent.
  const hasLedger = await (
    target.adapter as unknown as {
      tableExists: (n: string) => Promise<boolean>;
    }
  ).tableExists("nextly_schema_events");
  if (!hasLedger) return [];
  // One read of the ledger answers every snapshot's file (`appliedFileReader`).
  const isApplied = new SchemaEventsRepository(
    target.db,
    target.dialect
  ).appliedFileReader();
  const source = await readRegistrySource({
    migrationsDir: target.migrationsDir,
    isApplied: async filename =>
      runFiles.has(filename) || (await isApplied(filename)),
  });
  if (source.kind !== "snapshot") return [];
  return leftoverTranslationsTables({
    adapter: target.adapter as unknown as DrizzleAdapter,
    chain: source.chain ?? [source.entities],
  });
}

/** The heading a run lists the translations tables deleted entities left under. */
export const LEFTOVER_TRANSLATIONS_LABEL = "tables deleted entities left";

/**
 * The deletion each table in `leftovers` is listed and judged as: named for
 * the entity it belonged to, covered as that entity's table's translations,
 * and counted (`countDeletions`) so the listing says how many rows go.
 */
export async function leftoverDeletions(
  leftovers: readonly LeftoverTranslations[],
  target: Pick<MigrateCoreDeps, "db" | "dialect">
): Promise<Deletion[]> {
  return countDeletions(
    leftovers.map(left => ({
      kind: "table" as const,
      table: left.table,
      translates: left.translates,
      reason: `left by the deleted ${KIND_WORDS[left.kind]} "${left.slug}"`,
    })),
    target.db,
    target.dialect
  );
}

/**
 * The run's consent: the command's, or from the environment alone, as a boot
 * reads it. NEXTLY_ALLOW_CORE_DESTRUCTIVE is honoured, as deprecated, for
 * Nextly's own tables only.
 */
function runConsent(deps: MigrateCoreDeps): DataLossConsent {
  return (
    deps.consent ??
    resolveDataLossConsent({
      env: process.env,
      honours: ["NEXTLY_ALLOW_CORE_DESTRUCTIVE"],
    })
  );
}

/**
 * What the run's core upgrade would delete (`planCoreDeletions`), read from
 * the database as it stands. None for the development boot's run, which keeps
 * what it would delete (`allowDestructive`).
 */
async function coreRunDeletions(deps: MigrateCoreDeps): Promise<Deletion[]> {
  if (deps.allowDestructive === true) return [];
  const plan = deps.planCoreDeletionsFn ?? planCoreDeletions;
  return plan({
    db: deps.db,
    dialect: deps.dialect,
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog({
      dialect: deps.dialect,
      getDrizzle: <T>() => deps.db as T,
    }),
    ...(deps.extensionSchema !== undefined
      ? { contributions: deps.extensionSchema }
      : {}),
    keptElements: await keptPluginElementsOf(
      deps.db,
      deps.dialect,
      deps.declaredPlugins
    ),
  });
}

/**
 * What a plugin the configuration no longer lists added to other owners' tables, as the owner
 * rows record it (`readKeptPluginElements`): what the core upgrade sets aside and keeps. None where
 * the caller does not know which plugins the configuration lists, as before. A record that cannot
 * be read refuses the run as the other readers of that record do (`readingOthersElements`): what
 * the upgrade would then drop is unknown.
 */
export async function keptPluginElementsOf(
  db: unknown,
  dialect: SupportedDialect,
  configured: ReadonlySet<string> | undefined
): Promise<KeptPluginElement[]> {
  if (configured === undefined) return [];
  const { readKeptPluginElements } = await import(
    "../../../domains/schema/ownership/recorded-plugins"
  );
  return readingOthersElements("The database", () =>
    readKeptPluginElements(db, dialect, configured)
  );
}

/**
 * The core upgrade's deletions as its reconcile finds them under the lock,
 * accepted only where the run's judgement before the lock agreed to them
 * (`agreed`), or the consent covers them; otherwise refused, naming each.
 */
export async function judgeCoreDeletionsAgreed(
  deps: MigrateCoreDeps,
  deletions: readonly Deletion[],
  agreed: Agreement
): Promise<void> {
  await judgeCoreDeletions({
    deletions,
    consent: runConsent(deps),
    agreed,
    warn: line => deps.logger.warn(line),
  });
}

/** How a run reads the database's DDL event triggers: injected, or from the catalog. */
export function eventTriggersOf(
  deps: Pick<MigrateCoreDeps, "readEventTriggersFn" | "db" | "dialect">
): () => Promise<readonly string[]> {
  return (
    deps.readEventTriggersFn ??
    (() => readDdlEventTriggers(deps.db, deps.dialect))
  );
}

/** One unit of a run as its consent judges it: its name in the listing, its text (for binding an agreement) and its statements. */
interface RunUnit {
  label: string;
  text: string;
  statements: string[];
  /** A plugin module's: what the rename check reads of where a run may adopt it (`RenameUnit.adoptableAt`). */
  adoptableAt?: readonly SchemaShape[];
}

/**
 * The app files a run applies after its plugin modules have spent their share
 * of `--step` (`step`, from `appStepAfter`), as units of the run: none when the
 * modules spend all of it.
 */
function appFileUnits(
  listed: readonly { file: ParsedMigration; applied: boolean }[],
  step: number | undefined,
  dialect: SupportedDialect
): RunUnit[] {
  return appFilesInStep(listed, step).map(file => fileUnit(file, dialect));
}

/** An app migration file as a unit of the run: its UP section. */
export function fileUnit(
  file: ParsedMigration,
  dialect: SupportedDialect
): RunUnit {
  return {
    label: `${file.name}.sql`,
    text: file.upSql,
    statements: splitSqlStatements(file.upSql, dialect, file),
  };
}

/**
 * The plugin modules a run applies before the app files, in that order, as
 * units of the run (`pendingPluginModules`), read against the applied
 * checksums the history checks read.
 */
async function moduleUnits(deps: MigrateCoreDeps): Promise<RunUnit[]> {
  const lists = deps.pluginMigrationSets ?? [];
  if (lists.length === 0) return [];
  const applied = await (
    deps.appliedPluginModulesFn ?? (() => appliedPluginModules(deps))
  )();
  return pluginModuleUnits(lists, applied, deps.step, deps.dialect);
}

/**
 * What the pending modules of `sets` delete, judged as one run in the order a
 * run applies them (`pluginModuleUnits`, over the ledger's applied
 * checksums): what `plugins install` asks consent for before it applies
 * them, as `nextly migrate` does for the same modules.
 */
export async function pendingPluginDeletions(
  sets: readonly PluginMigrationSet[],
  deps: Pick<MigrateCoreDeps, "adapter" | "db" | "dialect">
): Promise<{ label: string; text: string; deletions: Deletion[] }[]> {
  const applied = await appliedPluginModules(deps);
  const units = pluginModuleUnits(sets, applied, undefined, deps.dialect);
  // The modules' renames, judged as `nextly migrate` judges a run's before any statement: an
  // install applies the same modules through the same phase, so a module renaming onto a name
  // already there is refused before it starts (`refuseRenamesOntoTakenTargets`).
  await refuseRenamesOntoTakenTargets(units, deps.db, deps.dialect);
  // An install runs the modules alone: nothing makes Nextly's own tables first.
  return (
    await pendingRunDeletions(units, deps.db, deps.dialect, undefined, false)
  ).map(({ unit, deletions }) => ({
    label: unit.label,
    text: unit.text,
    deletions,
  }));
}

/**
 * The pending plugin modules over `applied`, within `step`, as units of the
 * run (`pendingPluginModules`): what the consent gate and `migrate --dry-run`
 * both judge, so the two cannot read different modules.
 */
export function pluginModuleUnits(
  lists: readonly PluginMigrationSet[],
  applied: ReadonlyMap<string, string | null>,
  step: number | undefined,
  dialect: SupportedDialect
): RunUnit[] {
  const pending = pendingPluginModules(lists, applied, step);
  // Every pending module, past the step as well: a run looks for where the database stands over
  // a plugin's whole history before the step caps what it records.
  const allPending = pendingPluginModules(lists, applied, undefined);
  const pluginOf = (migration: PluginMigration) =>
    lists.find(set => set.migrations.includes(migration));
  return pending.map(({ filename, migration }) => {
    const statements = pluginModuleStatements(migration, dialect, "up");
    // Where a run may find the database already standing and adopt the module without running
    // it: the tables it leaves behind (`moduleTargetTables`, its own and those it contributes to)
    // and each later pending module's of the same plugin, within the step or past it. Read only by the rename check (`refuseRenamesOntoTakenTargets`); the runner
    // decides adoption itself.
    const at = allPending.findIndex(later => later.migration === migration);
    const adoptableAt = allPending
      .slice(at)
      .filter(later => pluginOf(later.migration) === pluginOf(migration))
      .map(later => ({
        tables: moduleTargetTables(later.migration, dialect),
      }));
    return {
      label: filename,
      text: statements.join("\n;\n"),
      statements,
      adoptableAt,
    };
  });
}

/**
 * Nextly's own tables as the run's first phase makes them, by the names the deletion facts
 * use: the core schema's, with the field-group registry under the name that phase gives it
 * (`phaseOneFieldGroupRegistry`, the one answer both take): on a database that holds nothing,
 * the one its history begins on. Read from the catalog alone, an empty database names the legacy
 * registry, and the rows of a field group's file went to a table the run did not know for its own.
 * None where that name could not be read, so nothing is taken for made that may not be.
 */
async function coreTablesTheRunMakes(
  deps: Parameters<typeof phaseOneFieldGroupRegistry>[0]
): Promise<ReadonlySet<string>> {
  try {
    const { fieldGroupRegistryTable } = await phaseOneFieldGroupRegistry(deps);
    return new Set(
      getCoreTableNames({ fieldGroupRegistryTable }).map(name =>
        name.toLowerCase()
      )
    );
  } catch {
    return new Set();
  }
}

/**
 * What each unit of a run deletes, the run read as one list
 * (`runDeletions`): a unit is judged against the schema as the units before
 * it leave it, so a table an earlier one creates holds only what the run
 * put there. The live facts are read once, for every unit's statements.
 *
 * With `entities`, as `nextly migrate` judges its run, each deletion in a
 * table a collection or Single owns belongs to its main table, and a unit
 * dropping an entity's main table lists the entity's rows in shared tables,
 * counted (`withEntityCoverage`): a consent naming the main table covers all
 * of it. `entities.adapter` finds the field groups' tables; the entity's
 * rows in shared tables are listed only where the snapshot the run ends at no
 * longer records it (`retiredByRun`, over `entities.migrationsDir`).
 */
export async function pendingRunDeletions(
  units: readonly RunUnit[],
  db: unknown,
  dialect: SupportedDialect,
  entities: { adapter?: unknown; migrationsDir: string } | undefined,
  /**
   * Whether the run these units belong to makes Nextly's own tables before any of them runs:
   * `nextly migrate` and a start's migrations do, in their first phase (the core reconcile),
   * so a registry row a unit writes on a database that holds nothing lands in a plain new
   * table. An install of a plugin's modules makes nothing first, and passes no `entities`, which
   * name the folder the run's history is in.
   */
  makesCoreTablesFirst: boolean
): Promise<{ unit: RunUnit; deletions: Deletion[] }[]> {
  const lists = units.map(unit => unit.statements);
  const facts = await readDeletionFacts(
    db,
    dialect,
    runStatements(lists),
    makesCoreTablesFirst && entities !== undefined
      ? {
          madeBeforeTheFiles: await coreTablesTheRunMakes({
            db,
            dialect,
            ...entities,
          }),
        }
      : {}
  );
  const read = runDeletions(lists, dialect, facts);
  const retires =
    entities === undefined
      ? undefined
      : await retiredByRun(
          resolve(entities.migrationsDir, "meta"),
          units.map(unit => unit.label.replace(/\.sql$/, ""))
        );
  const perUnit =
    entities === undefined
      ? read
      : await withEntityCoverage(read, {
          db,
          dialect,
          adapter: entities.adapter,
          ...(retires === undefined ? {} : { retires }),
        });
  return units.map((unit, at) => ({ unit, deletions: perUnit[at] ?? [] }));
}

/**
 * A column drop with what `reasonOf` knows of its column as its reason, where it has no reason
 * yet and `reasonOf` says anything; every other deletion as it is. The reason only explains: the
 * deletion's key, which the consent and an agreement match by, does not read it.
 */
function withDropReason(
  deletion: Deletion,
  reasonOf: (table: string, column: string) => string | undefined
): Deletion {
  if (deletion.kind !== "column" || deletion.reason !== undefined) {
    return deletion;
  }
  const reason = reasonOf(deletion.table, deletion.column);
  return reason === undefined ? deletion : { ...deletion, reason };
}

/**
 * The consent a file that deletes data needs, at the command line: from the
 * flag or the environment, with a person at a terminal asked instead.
 */
export function commandLineConsent(
  options: Pick<MigrateCommandOptions, "acceptDataLoss">,
  logger: CommandContext["logger"]
): Pick<MigrateCoreDeps, "consent" | "interactive" | "askToDelete"> {
  return {
    consent: migrateConsent(options, m => logger.warn(m)),
    interactive: canPrompt(),
    askToDelete: askToDeleteInTerminal,
  };
}

/**
 * `nextly migrate`'s consent: `--accept-data-loss` or
 * `NEXTLY_ACCEPT_DATA_LOSS`. `NEXTLY_ALLOW_CORE_DESTRUCTIVE` is honoured for
 * what it always covered, Nextly's own tables, and so never covers an app
 * migration's deletion.
 */
function migrateConsent(
  options: Pick<MigrateCommandOptions, "acceptDataLoss">,
  warn: (message: string) => void
): DataLossConsent {
  return readDataLossConsent({
    flag: options.acceptDataLoss,
    honours: ["NEXTLY_ALLOW_CORE_DESTRUCTIVE"],
    warn,
  });
}
