/**
 * Making the registry agree with the tables `migrate` just created.
 *
 * 🔴 Without this, a collection built in the Schema Builder and deployed to
 * production never shows a dashboard card. `registerFromMigrations` is the only
 * writer that records `applied`, and its one caller sits inside
 * `runBootTimeApplyIfDev`, whose first line returns unless
 * `NODE_ENV === "development"`. `nextly migrate` applies the DDL and touches no
 * registry row at all, so the row stays `pending` after its table exists — and a
 * restart re-runs the same dev-gated path and changes nothing.
 *
 * The reconciliation half of that was already built and never connected:
 * `getPendingMigrations()` and `updateMigrationStatusWithVerification()` are
 * public on all three registry services and had no product callers anywhere.
 *
 * ## Why WRITE rather than derive on read
 *
 * The status could be computed from the file ledger whenever someone asks. It is
 * written instead, for two reasons. The registry row is what every reader
 * already consults — the widget layer, the admin, the permission seeder — so
 * deriving it would mean teaching each of them a second source and keeping the
 * two agreeing. And Directus, the closest structural analogue with a per-entity
 * registry, writes its metadata in the same operation as the DDL rather than as
 * a later pass; the migration tools with no registry at all (Prisma, Drizzle
 * Kit, Rails, Django) cannot answer the question, because they have no row to
 * reconcile.
 *
 * ## Sequenced with repair, not atomic
 *
 * The DDL and this bookkeeping cannot share a transaction: MySQL commits DDL
 * implicitly, so there is no boundary to roll back across. `migrate` therefore
 * runs this AFTER the tables land and treats every half as idempotent —
 * matching what `single-metadata-service` and `field-groups/migration/steps`
 * already do for the identical DDL-then-registry-row problem. A failure here
 * leaves tables that work and a row that is behind, which the next invocation
 * repairs; failing the command instead would report a successful migration as
 * broken.
 *
 * The registry rows THIS pass writes, though, share one transaction with the
 * stored schema version (`schema-version.ts`), so the version never names a
 * migration whose rows are not written.
 *
 * @module domains/schema/migrate/reconcile-metadata
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { DeclaredNames } from "../../../cli/utils/migration-discovery";
import {
  addressesCreatedInMilliseconds,
  repairSqliteRegistryTimestamps,
} from "../../../database/repair-sqlite-registry-timestamps";
import { rearmRegistryTimestampRepair } from "../../../database/repair-sqlite-timestamps";
import { NextlyError } from "../../../errors/nextly-error";
import { adapterForReads } from "../../../shared/lib/read-transaction-scope";
import type { Logger } from "../../../shared/types";
import type { SupportedDialect } from "../../../types/database";
import { CollectionRegistryService } from "../../collections/services/collection-registry-service";
import { FieldGroupRegistryService } from "../../field-groups/services/field-group-registry-service";
import { ensureI18nArchive } from "../../i18n/migration/ensure-archive";
import { ARCHIVE_TABLE } from "../../i18n/migration/entity-translation-rows";
import {
  holdsUnknownArchiveRows,
  holdsUnresolvedArchiveRowsOf,
  labelLegacyArchiveRows,
} from "../../i18n/migration/label-legacy-archive-rows";
import { removeUntranslatedFieldSources } from "../../i18n/provenance/removed-field-sources";
import { SingleRegistryService } from "../../singles/services/single-registry-service";
import { appliedFromOneRead } from "../events/migration-state";
import { SchemaEventsRepository } from "../events/schema-events-repository";
import type {
  EntitySettingsRecord,
  SettingsEntityKind,
} from "../migrate-create/entity-settings";
import { assertSchemaLockHeld } from "../pipeline/schema-lock";
import {
  inRegistryStep,
  newestAppliedAppMigration,
  readSchemaVersion,
  registryWriteOpen,
  writeRegistryRows,
} from "../schema-version";

import { outstandingEntityChanges } from "./applied-entity-changes";
import {
  droppedRegistryRowStands,
  droppedAndUnregistered,
  everyEntityRegistered,
  removeDroppedEntityLeftovers,
} from "./dropped-entity-leftovers";
import { registerFromMigrations } from "./metadata-register";
import {
  isAwaitingMigration,
  noPendingEntities,
  readPendingEntities,
  type PendingEntities,
} from "./pending-entities";
import {
  leftoverOrphanScopeOf,
  type MigrationOrphanScope,
} from "./permission-orphans";
import type { PluginEntitySources } from "./plugin/plugin-collection-sources";
import { anySlugs, droppedEntities } from "./registry-history";
import { readRegistrySource, type RegistrySource } from "./registry-source";
import {
  writeRegistryFromSource,
  type RowBehindSource,
} from "./registry-writer";
import {
  capturesWait,
  recordRetiredDocumentEvents,
  type RetiredDocumentEvents,
  type RetirementRun,
} from "./retired-documents";
import { endsTheRun, reachStopPoint } from "./stop-points";

/**
 * The logging surface a CALLER supplies, structural so the CLI's own context
 * satisfies it without adapting.
 *
 * Narrower than `Logger`, which the registry services take: they log with a
 * metadata object the CLI's logger has no parameter for. {@link asServiceLogger}
 * widens one into the other in the single place that needs it, rather than
 * making every caller carry a shape it does not have.
 */
export interface ReconcileLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
  debug: (message: string) => void;
  error?: (message: string) => void;
}

/**
 * A `Logger` for the registry services, from the narrower surface above.
 *
 * The metadata argument is DROPPED rather than serialized into the message: it
 * carries slugs and table names this already reports in its own summary, and a
 * caller whose logger takes no second argument would otherwise see either
 * nothing or a stringified object appended to every line.
 */
export function asServiceLogger(logger: ReconcileLogger): Logger {
  return {
    debug: message => logger.debug(message),
    info: message => logger.info(message),
    warn: message => logger.warn(message),
    error: message => (logger.error ?? logger.warn)(message),
  };
}

export interface ReconcileMetadataDeps {
  adapter: DrizzleAdapter;
  /**
   * The handle the run reads through, where it was given one of its own; the adapter's otherwise.
   * Read by the settling of retired documents' events, which runs before any file.
   */
  db?: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  /** What the run's declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
  logger: ReconcileLogger;
  /** Seam for tests; defaults to the real snapshot reader. */
  registerFn?: typeof registerFromMigrations;
  /**
   * `write` (the default): bring each row the registry source records to it.
   * `insert-missing`: only insert the rows the snapshots describe and the
   * registry lacks, as the development boot does, whose start keeps the rows
   * in step with the code as it is edited.
   */
  registryRows?: "write" | "insert-missing";
  /** Seam for tests; defaults to the real registry writer. */
  writeRegistryFn?: typeof writeRegistryFromSource;
  /**
   * The registry rows the running configuration declares, given only by a
   * first run that finds no migration carrying registry metadata
   * (`first-run.ts`): the rows are written from it, by the writer the
   * registry source uses, in place of any snapshot.
   */
  configurationRows?: EntitySettingsRecord;
  /**
   * Makes every field group's table addressable before a deleted entity's
   * leftovers are removed (`removeDroppedEntityLeftovers`): given by the
   * `nextly migrate` command and by the migrations at start, whose adapter
   * resolves Nextly's own tables alone. A development start's adapter already
   * resolves them, and gives none.
   */
  prepareLeftoverTables?: () => Promise<void>;
  /**
   * The translations tables deleted entities left standing that the run's
   * consent covered, dropped as their entity's rows go; none otherwise.
   */
  dropLeftoverTranslations?: ReadonlySet<string>;
  /** Each plugin-contributed entity's origin (`RegistryWriteDeps.entitySources`). */
  entitySources?: PluginEntitySources;
  /**
   * Seam for tests; defaults to reading the migration headers from disk.
   *
   * Replaces the file and ledger I/O ONLY. Which registry gets which set, and
   * how a row is judged against it, still run — so a test cannot pass by
   * reaching the sweep through a route production does not have.
   */
  readPendingEntitiesFn?: typeof readPendingEntities;
}

export interface ReconcileMetadataResult {
  /** Collection rows created or rewritten. */
  collectionsRegistered: number;
  /** Single rows created or rewritten. */
  singlesRegistered: number;
  /** Field group rows created or rewritten. */
  fieldGroupsRegistered: number;
  /** Rows the registry source records that could not be written, as `<kind> <slug>`. */
  rowsNotWritten: string[];
  /** Rows of entities an applied migration dropped, removed this run, as `<kind> <slug>`. */
  rowsRemoved: string[];
  /**
   * Rows written though no migration newer than the stored schema version changed their entity:
   * something else had changed or deleted them, and this run set them back to the newest applied
   * migration. Each as it differed before. Absent where the rows weren't written from it.
   */
  rowsSetBack?: RowBehindSource[];
  /**
   * What dropped entities left in the tables every entity shares, removed this
   * run once their rows were gone: one line each, naming the entity and what
   * went (`removeDroppedEntityLeftovers`).
   */
  leftoversRemoved: string[];
  /**
   * The dropped entities whose leftovers this run could not remove, each named
   * as `<kind> "<slug>"` (`removeDroppedEntityLeftovers`'s `left`): owed to the
   * next run, so the run does not report the database up to date.
   */
  leftoversLeft?: string[];
  /** Rows moved from `pending`/`generated` to `applied`. */
  marked: number;
  /**
   * Rows left exactly as they were, because their table is not there yet.
   *
   * Reported rather than silently skipped: it is the number that tells an
   * operator the difference between "nothing needed doing" and "something is
   * still waiting for a migration that has not been generated".
   */
  stillPending: number;
  /**
   * Rows held back because a migration naming them has not run, counted inside
   * {@link ReconcileMetadataResult.stillPending}.
   *
   * Reported separately because "waiting for a migration that does not exist
   * yet" and "waiting for one already generated" send an operator to different
   * places, and a single total cannot tell them apart.
   */
  awaitingMigration: number;
  /**
   * Unapplied migrations naming no entity, so nothing could be judged against
   * them. Rows were promoted on table existence alone.
   */
  unscopedMigrations: string[];
  /**
   * Registries this pass could not read at all, by kind.
   *
   * 🔴 Reported rather than only logged, because the per-registry guard below
   * turns a TOTAL failure into an ordinary-looking success otherwise. That is
   * not hypothetical: with no table resolver installed, every registry read
   * refuses, all three are caught, and the command finishes claiming zero rows
   * needed repair — indistinguishable from a database that was already correct.
   * A caller that can see this list can say the difference.
   */
  unreadable: string[];
}

/** One registry service, reduced to the two calls this needs from it. */
interface PendingRegistry {
  kind: string;
  /**
   * Slugs of this kind that an unapplied migration names.
   *
   * Empty means nothing is outstanding for this kind, which promotes exactly as
   * the existence rule alone used to.
   */
  awaiting: Set<string>;
  getPendingMigrations: () => Promise<readonly unknown[]>;
  updateMigrationStatusWithVerification: (
    slug: string,
    tableName: string
  ) => Promise<{ verified: boolean }>;
}

/** `slug` and `tableName` off a registry record, when it carries usable ones. */
function identify(
  record: unknown
): { slug: string; tableName: string } | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  const { slug, tableName } = record as {
    slug?: unknown;
    tableName?: unknown;
  };
  if (typeof slug !== "string" || slug === "") return undefined;
  if (typeof tableName !== "string" || tableName === "") return undefined;
  return { slug, tableName };
}

/**
 * Move every pending row whose table now EXISTS to `applied`.
 *
 * 🔴 Existence is checked here, before delegating, and the row is left untouched
 * when the table is absent. `updateMigrationStatusWithVerification` writes
 * `failed` in that case, which is right where a create is known to have been
 * attempted and wrong here: after a migrate run, a `pending` row with no table
 * has two indistinguishable causes — a migration that failed, and a migration
 * file that was never generated. Condemning the second turns a collection still
 * waiting for its DDL into one an operator has to un-fail by hand, and this pass
 * runs on every invocation, so nothing is lost by waiting.
 *
 * The delegate re-checks existence, and that duplicate read is deliberate: it
 * keeps ONE implementation of "verify, then record", so the status can never be
 * written by a path that skipped the check.
 */
async function markApplied(
  registry: PendingRegistry,
  adapter: DrizzleAdapter,
  logger: ReconcileLogger
): Promise<{
  marked: number;
  stillPending: number;
  awaitingMigration: number;
}> {
  let marked = 0;
  let stillPending = 0;
  let awaitingMigration = 0;

  // A step of its own: a registry that cannot be read must not abort the
  // transaction the other registries are written in.
  const rows = await inRegistryStep(adapter, () =>
    registry.getPendingMigrations()
  );
  for (const row of rows) {
    const named = identify(row);
    if (!named) {
      // A row with no usable slug or table name cannot be verified against
      // anything. Counted as still pending so the total stays honest.
      stillPending += 1;
      continue;
    }

    try {
      /*
       * 🔴 Asked BEFORE the database, and the order is what makes the counts
       * mean anything. A `--step` run can leave a generated CREATE unapplied,
       * so the row is both named by an outstanding migration and missing its
       * table; deciding on the table first files it under "no migration exists
       * yet" and sends the operator to `migrate:create` for a file that is
       * already sitting in the repository. Both orders withhold the row — only
       * one of them says why correctly.
       *
       * Only a slug an unapplied migration NAMES is held back. A row nothing
       * names falls through to the existence rule, because withholding on
       * silence would empty the dashboards this sweep exists to fill.
       */
      if (isAwaitingMigration(row, registry.awaiting)) {
        stillPending += 1;
        awaitingMigration += 1;
        logger.debug(
          `Leaving ${registry.kind} "${named.slug}" pending: a migration naming it has not been applied`
        );
        continue;
      }

      /*
       * Existence is necessary and not sufficient. An EDITED entity keeps its
       * old physical table, so this answers yes for a change that has not
       * migrated at all — which is why the header check above exists.
       */
      // Through the view a service in this registry write reads with, so the
      // read runs on the write's transaction (`adapterForReads`).
      if (!(await adapterForReads(adapter).tableExists(named.tableName))) {
        stillPending += 1;
        continue;
      }

      // Its own step of the registry write, so a row that fails is rolled
      // back alone (`inRegistryStep`).
      const outcome = await inRegistryStep(adapter, () =>
        registry.updateMigrationStatusWithVerification(
          named.slug,
          named.tableName
        )
      );
      if (outcome.verified) marked += 1;
      else stillPending += 1;
    } catch (error) {
      // Per ROW, so one unreadable record cannot cost the rest their status.
      // The tables are already in place; the worst case is a row that stays
      // behind until the next invocation.
      stillPending += 1;
      logger.warn(
        `Could not record migration status for ${registry.kind} "${named.slug}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  return { marked, stillPending, awaitingMigration };
}

/**
 * Register what the snapshots describe, then record what the tables prove.
 *
 * Called INSIDE the migrate lock. The development boot also runs a snapshot
 * pass of its own outside it, for reasons scoped to several dev-server workers
 * racing. A migrate run holds the lock already, so the read-then-write below
 * cannot interleave with another migrate — which is what lets it be a plain
 * sweep rather than a conflict-tolerant one.
 */
export async function reconcileMigrationMetadata(
  deps: ReconcileMetadataDeps
): Promise<ReconcileMetadataResult> {
  // Every file of the run is recorded applied, a file without a paired snapshot included
  // (`stop-points.ts`).
  await reachStopPoint("files recorded");
  const { adapter, dialect } = deps;

  /*
   * Step 1: rows the snapshots describe that the registry does not have yet.
   *
   * 🔴 Registration inserts them as `applied`, so it is given the evidence for
   * that claim rather than asserting it. Every `*.snapshot.json` in the
   * directory is otherwise read and merged, including snapshots belonging to
   * migrations a `--step N` run never reached -- and those entities are then
   * exposed as applied while their tables may not exist, out of reach of the
   * sweep below, which only looks at rows that are still pending.
   *
   * The ledger is the evidence: `nextly_schema_events` records a `file_apply`
   * per migration, and `isFileApplied` is the same query `runFileMigrations`
   * already uses to decide what is outstanding — so registration and execution
   * read one source rather than two that can disagree.
   *
   * Every registry row this pass writes, and the stored schema version, are
   * written in ONE transaction (`writeRegistryRows`): a run stopped part-way
   * leaves the rows and the version as they were. The ledger is read on that
   * transaction too, so no read of this pass takes a second connection while
   * the transaction holds one. The version names the newest applied migration
   * only where every row was written and every registry read; a row left
   * behind keeps the version where it was, and the next run, which writes it,
   * moves the version too.
   */
  // First, on SQLite, the registries' timestamps: the labelling next reads them, and is left out
  // of a run whose repair failed and went on.
  if (await repairRegistryTimestampsFirst(deps)) {
    await labelArchiveWhileRegistered(deps);
  }
  const swept = await writeRegistryRows(
    adapter,
    async tx => {
      const events = new SchemaEventsRepository(tx.getDrizzle(), dialect);

      /*
       * One read of the ledger for the whole pass (`appliedFromOneRead`),
       * because both halves of it ask about the same files: registration, to
       * decide what it may insert, and the sweep's evidence, to decide what
       * shape the database has reached. One query rather than one per
       * migration file, and — more usefully — one ANSWER, so the two halves
       * cannot disagree about whether a file ran. The pass records nothing in
       * the ledger, so the read stays true for all of it.
       */
      const isApplied = appliedFromOneRead(() =>
        inRegistryStep(adapter, () => events.listFileApplies())
      );

      /*
       * The newest app migration the ledger records applied: what the stored
       * schema version says once this pass has written its registry rows. A
       * ledger that cannot be read leaves the version's migration as it was.
       */
      let appliedMigration: string | null | undefined;
      try {
        appliedMigration = newestAppliedAppMigration(
          await inRegistryStep(adapter, () => events.listFileApplies())
        );
      } catch {
        appliedMigration = undefined;
      }
      /*
       * The newest migration whose registry rows are written, as the stored
       * schema version names it: the migrations after it still owe their rows
       * (`outstandingEntityChanges`). One that cannot be read owes them from
       * the first migration.
       */
      const writtenThrough = async (): Promise<string | null> => {
        try {
          const stored = await inRegistryStep(adapter, () =>
            readSchemaVersion(tx.getDrizzle(), dialect)
          );
          return stored.present ? (stored.version?.migration ?? null) : null;
        } catch {
          return null;
        }
      };
      return {
        ...(await registerAndSweep(deps, isApplied, writtenThrough)),
        appliedMigration,
      };
    },
    {
      wrote: ({ result }) =>
        result.collectionsRegistered +
          result.singlesRegistered +
          result.fieldGroupsRegistered +
          result.rowsRemoved.length +
          result.marked >
        0,
      migration: ({ complete, appliedMigration }) =>
        complete ? appliedMigration : undefined,
    }
  );
  // The registry write has committed (`stop-points.ts`).
  await reachStopPoint("registry written");
  await deletionEventsOfRetiredDocuments(deps);
  const leftovers = await leftoversOfDroppedEntities(deps);
  await removeSourcesOfRemovedFields(deps);
  return {
    ...swept.result,
    leftoversRemoved: leftovers.removed,
    leftoversLeft: leftovers.left,
  };
}

/**
 * Repairs, on SQLite, the registries' timestamps a migration file of an earlier release wrote in
 * milliseconds (`repairSqliteRegistryTimestamps`), before anything in this pass reads them. Every
 * such row is there already: the run's files have been applied, and this pass's own registry
 * write stores seconds. Answers whether the times can be relied on: true on any other dialect.
 *
 * It runs on the connection the run holds, so inside a registry write a caller holds open too,
 * and only while the run still holds the schema lock, as every write of this pass.
 *
 * A repair that fails is said once, and the start's mark is told the registries' repair is owed
 * again (`rearmRegistryTimestampRepair`), so a start before the next run repairs too. Where this
 * pass would label archived translations (`labellingOwed`), it then stops before the labelling
 * and the registry write, as a labelling that fails does, and for the same reason: labelled by a
 * time that is still wrong, an entity's archived rows would be settled as unresolved for good,
 * and left unlabelled while the write removed the row of an entity this run dropped, they could
 * never be labelled. Nothing of the registry changes, and the next run repairs, labels and
 * writes. Where it would label nothing, the run goes on without the labelling.
 */
async function repairRegistryTimestampsFirst(
  deps: ReconcileMetadataDeps
): Promise<boolean> {
  const { adapter, dialect, logger } = deps;
  if (dialect !== "sqlite") return true;
  await assertSchemaLockHeld();
  try {
    await repairSqliteRegistryTimestamps(adapter);
    return true;
  } catch (error) {
    // A run that lost the schema lock, or a test's stop at a point (`stop-points.ts`), stops with
    // that, as everywhere else in this pass.
    if (endsTheRun(error)) throw error;
    const stops = await labellingOwed(deps);
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
      stops
        ? `The registries' timestamps could not be checked for values in milliseconds, so the registry rows were not written and archived translations were not labelled: ${reason}. The next run repairs them, labels and writes.`
        : `The registries' timestamps could not be checked for values in milliseconds: ${reason}. The next run repairs them.`
    );
    // Best effort: a database that cannot be written now is repaired by the next run anyway,
    // and a start before that run is told nothing, which is said.
    await rearmRegistryTimestampRepair(adapter).catch((rearmError: unknown) => {
      logger.warn(
        `The next start was not told to repair the registries' timestamps: ${
          rearmError instanceof Error ? rearmError.message : String(rearmError)
        }.`
      );
    });
    if (stops) throw error;
    return false;
  }
}

/**
 * Whether this pass, its repair working, would label archived translations: outside a registry
 * write a caller holds open (where `labelArchiveWhileRegistered` never labels), with rows of
 * unknown kind in the archive, or unresolved rows the repair would hand back to the labelling
 * (those of an address whose creation date is still in milliseconds). An archive or a registry
 * that cannot be read is taken to hold them, so a failed repair stops the pass rather than let
 * the registry write go ahead of rows still to label.
 */
async function labellingOwed(deps: ReconcileMetadataDeps): Promise<boolean> {
  if (registryWriteOpen()) return false;
  const { adapter } = deps;
  try {
    return (
      (await holdsUnknownArchiveRows(adapter)) ||
      (await holdsUnresolvedArchiveRowsOf(
        adapter,
        await addressesCreatedInMilliseconds(adapter)
      ))
    );
  } catch (error) {
    if (endsTheRun(error)) throw error;
    return true;
  }
}

/**
 * Gives archive rows written before the archive recorded an entity's kind
 * that kind (`labelLegacyArchiveRows`), before the registry write below
 * removes the rows of entities this run's migrations dropped: labelling reads
 * the registries, and a row whose entity is no longer registered can only be
 * kept, unresolved, so the leftovers removal after the write could never take
 * it. Not inside a registry write a caller holds open, whose transaction the
 * archive's DDL would commit on MySQL; nothing when there is no archive.
 *
 * A failure stops the pass before the registry write: written anyway, the
 * write would remove the rows that name the dropped entities, and their older
 * archived translations could then never be labelled, nor removed. The run
 * fails with nothing of the registry changed, and the next run labels them.
 */
async function labelArchiveWhileRegistered(
  deps: ReconcileMetadataDeps
): Promise<void> {
  if (registryWriteOpen()) return;
  const { adapter, dialect } = deps;
  if (!(await adapter.tableExists(ARCHIVE_TABLE))) return;
  // A holder the registry write below adds back (an entity the applied record lists that has no
  // registry row) is not there to label its rows yet: labelled now, they would be settled as
  // unresolved for good. So the rows wait for the next run, after that write.
  if (!(await holdersInPlace(deps))) return;
  await assertSchemaLockHeld();
  await ensureI18nArchive(adapter, dialect);
  await labelLegacyArchiveRows(adapter);
}

/**
 * Whether the registries already hold every entity the registry write below writes from: the
 * configuration's on a first run, the newest applied snapshot's otherwise. False where that record
 * cannot be read, so the labelling waits rather than run before a holder it may add.
 */
async function holdersInPlace(deps: ReconcileMetadataDeps): Promise<boolean> {
  const { adapter, dialect, migrationsDir } = deps;
  if (deps.configurationRows !== undefined) {
    return everyEntityRegistered(adapter, deps.configurationRows);
  }
  const events = new SchemaEventsRepository(adapter.getDrizzle(), dialect);
  const source = await readRegistrySource({
    migrationsDir,
    isApplied: events.appliedFileReader(),
  });
  return (
    source.kind === "snapshot" &&
    (await everyEntityRegistered(adapter, source.entities))
  );
}

/**
 * The deletion events the documents of entities an applied migration dropped still owe
 * (`retired-documents.ts`), recorded once the registry write has committed, every run, so a run
 * stopped part-way is finished by the next. A failure costs only this step, which the next run
 * tries again; a lost lock or a test's stop ends the run. Nothing while a registry write is open:
 * the first run's commit, which writes the registry instead, records them once it lands.
 */
export async function deletionEventsOfRetiredDocuments(
  deps: RetirementDeps
): Promise<void> {
  if (registryWriteOpen()) return;
  try {
    reportRetiredDocumentEvents(
      deps.logger,
      await recordRetiredDocumentEvents(retirementRunOf(deps)),
      undefined
    );
  } catch (error) {
    if (endsTheRun(error)) throw error;
    deps.logger.warn(
      `Could not record the deletion of a retired entity's documents: ${
        error instanceof Error ? error.message : String(error)
      }. The next \`nextly migrate\` tries again.`
    );
  }
}

/**
 * The deletion events captures still owe, recorded before something that would change what they
 * are judged by: a DOWN rolling back the file an UP's capture waits on (`blocking` "up"), or files
 * applying again over a DOWN's capture (`blocking` "down"). A capture of that direction that cannot
 * be recorded refuses the change, so its events are not lost; any other failure is warned of, as
 * every Phase 3 warns of it.
 */
export async function settleRetiredDocumentEvents(
  deps: RetirementDeps,
  blocking: "up" | "down"
): Promise<void> {
  const blocked = reportRetiredDocumentEvents(
    deps.logger,
    await recordRetiredDocumentEvents(retirementRunOf(deps)),
    blocking
  );
  if (blocked.length === 0) return;
  throw NextlyError.conflict({
    reason: "state",
    message: `The deletion events of ${blocked.join("; ")} could not be recorded, and ${
      blocking === "up"
        ? "rolling back the migration that dropped it"
        : "applying the migration a rollback dropped it in again"
    } would lose them. Fix the cause, then run the command again.`,
  });
}

/** What settling the captures of retired entities needs, and where it says what it did. */
type RetirementDeps = Pick<
  ReconcileMetadataDeps,
  "adapter" | "dialect" | "db" | "logger"
>;

/** The run whose captures are settled, reading through the handle it was given. */
function retirementRunOf(deps: RetirementDeps): RetirementRun {
  return {
    adapter: deps.adapter,
    db: deps.db ?? deps.adapter.getDrizzle(),
    dialect: deps.dialect,
  };
}

/** What a run says of a retired entity whose table still stands: `name` as `<kind> <slug>`. */
export function keptDespiteItsDrop(name: string): string {
  return `The migration that retires ${name} ran, and its table is still there, so no deletion of its documents was recorded.`;
}

/** What a run says of a file whose tables it cannot hold while it drops them, and why. */
export function unheldWhileDropped(source: string, reason: string): string {
  return `${source}: another instance's save while its tables are dropped can be missing from the history, since ${reason}.`;
}

/**
 * Says what a pass over the captures did: each entity whose events went, and each capture that
 * could not be recorded, warned of unless its direction is `blocking`; answers those that are.
 */
function reportRetiredDocumentEvents(
  logger: ReconcileLogger,
  events: RetiredDocumentEvents,
  blocking: "up" | "down" | undefined
): string[] {
  for (const name of events.recorded) {
    logger.info(`Recorded the deletion of every document of ${name}.`);
  }
  for (const name of events.kept) logger.warn(keptDespiteItsDrop(name));
  const blocked: string[] = [];
  for (const failure of events.failed) {
    const said = `${failure.name} (${failure.reason})`;
    if (failure.direction === blocking) {
      blocked.push(said);
    } else {
      logger.warn(
        `The deletion events of ${said} were not recorded; the next \`nextly migrate\` tries again.`
      );
    }
  }
  return blocked;
}

/**
 * Finishes the retirements the applied migrations still owe, for a run that then refuses: the whole
 * registry pass (`reconcile`) where a retired entity's registry row stands or its documents' events
 * wait, what retired entities left in shared tables where only that may remain, and nothing, with no
 * lock taken (`underLock`), where no applied migration dropped an entity.
 */
export async function finishOwedRetirements(
  deps: ReconcileMetadataDeps,
  reconcile: typeof reconcileMigrationMetadata,
  underLock: (work: () => Promise<void>) => Promise<unknown>
): Promise<void> {
  const { adapter, dialect, migrationsDir } = deps;
  const { db } = retirementRunOf(deps);
  const events = new SchemaEventsRepository(db, dialect);
  const source = await readRegistrySource({
    migrationsDir,
    isApplied: events.appliedFileReader(),
  });
  const chain =
    source.kind === "snapshot" ? (source.chain ?? [source.entities]) : [];
  const registryOwed =
    (await capturesWait(db, dialect)) ||
    (await droppedRegistryRowStands({ adapter, chain }));
  if (registryOwed) {
    await underLock(async () => {
      await reconcile(deps);
    });
  } else if (anySlugs(droppedEntities(chain))) {
    await underLock(async () => {
      await leftoversOfDroppedEntities(deps);
    });
  }
}

/**
 * What a run marks orphaned of the permissions earlier removals left unmarked
 * (`leftoverOrphanScopeOf`), and the newest applied migration, whose snapshot
 * no longer declares them; undefined where no applied migration dropped an
 * entity that is gone. One that cannot be read is said, and left to the next run.
 */
export async function leftoverPermissionsOf(
  deps: RetirementDeps & Pick<ReconcileMetadataDeps, "migrationsDir">
): Promise<{ scope: MigrationOrphanScope; migration: string } | undefined> {
  try {
    const events = new SchemaEventsRepository(
      retirementRunOf(deps).db,
      deps.dialect
    );
    const source = await readRegistrySource({
      migrationsDir: deps.migrationsDir,
      isApplied: events.appliedFileReader(),
    });
    if (source.kind !== "snapshot") return undefined;
    const scope = leftoverOrphanScopeOf(
      source.permissions ?? [],
      await droppedAndUnregistered({
        adapter: deps.adapter,
        chain: source.chain ?? [source.entities],
      })
    );
    return scope === undefined
      ? undefined
      : { scope, migration: source.file.replace(/\.snapshot\.json$/, "") };
  } catch (error) {
    if (endsTheRun(error)) throw error;
    deps.logger.warn(
      `Could not read which permissions deleted entities left: ${
        error instanceof Error ? error.message : String(error)
      }. The next \`nextly migrate\` tries again.`
    );
    return undefined;
  }
}

/**
 * Removes what the entities the applied migrations dropped left in the tables
 * every entity shares, once the registry write above has committed their
 * rows' removal (`removeDroppedEntityLeftovers`). Not inside a registry write
 * a caller holds open (a first run's), whose transaction each entity's
 * removal would join: the next run, finding the entity still gone, removes
 * them. A pass that cannot read the applied records removes nothing, and says
 * why.
 */
async function leftoversOfDroppedEntities(
  deps: ReconcileMetadataDeps
): Promise<{ removed: string[]; left: string[] }> {
  const none = { removed: [], left: [] };
  if (registryWriteOpen()) return none;
  const { adapter, dialect, migrationsDir, logger } = deps;
  try {
    const events = new SchemaEventsRepository(adapter.getDrizzle(), dialect);
    const source = await readRegistrySource({
      migrationsDir,
      isApplied: events.appliedFileReader(),
    });
    if (source.kind !== "snapshot") return none;
    return await removeDroppedEntityLeftovers({
      adapter,
      chain: source.chain ?? [source.entities],
      logger: asServiceLogger(logger),
      ...(deps.prepareLeftoverTables === undefined
        ? {}
        : { prepareTables: deps.prepareLeftoverTables }),
      ...(deps.dropLeftoverTranslations === undefined
        ? {}
        : { dropTranslations: deps.dropLeftoverTranslations }),
    });
  } catch (error) {
    // A run that lost the schema lock stops, as does a test's stop at a point
    // (`stop-points.ts`); anything else costs only this removal, which the
    // next run tries again, and is owed to it.
    if (endsTheRun(error)) throw error;
    logger.warn(
      `Could not remove what deleted entities left: ${
        error instanceof Error ? error.message : String(error)
      }. The next \`nextly migrate\` tries again.`
    );
    return { removed: [], left: ["deleted entities"] };
  }
}

/**
 * Removes the source text kept for fields the applied migrations removed or
 * stopped translating (`removeUntranslatedFieldSources`), once the registry
 * write above has committed what the fields are now. Not inside a registry
 * write a caller holds open, whose rows are not there to read yet. A failure
 * costs only this removal, which the next run tries again.
 */
async function removeSourcesOfRemovedFields(
  deps: ReconcileMetadataDeps
): Promise<void> {
  if (registryWriteOpen()) return;
  try {
    await removeUntranslatedFieldSources(deps.adapter);
  } catch (error) {
    if (endsTheRun(error)) throw error;
    deps.logger.warn(
      `Could not remove the source text kept for removed fields: ${
        error instanceof Error ? error.message : String(error)
      }. The next \`nextly migrate\` tries again.`
    );
  }
}

/**
 * Both steps of the pass, inside the registry write the caller opened:
 * registration, then the sweep of rows waiting on a table. `complete` says
 * every row was written and every registry read.
 */
async function registerAndSweep(
  deps: ReconcileMetadataDeps,
  isApplied: (filename: string) => Promise<boolean>,
  writtenThrough: () => Promise<string | null>
): Promise<{ result: ReconcileMetadataResult; complete: boolean }> {
  const { adapter, dialect, migrationsDir, logger } = deps;
  const registered = await registerRows(deps, isApplied, writtenThrough);

  /*
   * Step 1b: which entities an unapplied migration still names.
   *
   * Read AFTER registration so the ledger answers are already cached, and read
   * at all because the sweep below cannot tell an edited entity from a settled
   * one without it — the physical table is identical in both cases.
   *
   * A failure here is not allowed to fail the pass: with nothing outstanding
   * recorded, every row falls back to the existence rule, which is the
   * behaviour that shipped before this check existed.
   */
  const load = deps.readPendingEntitiesFn ?? readPendingEntities;
  let awaiting: PendingEntities;
  try {
    awaiting = await load({
      migrationsDir,
      dialect,
      isApplied,
      logger,
      ...(deps.declared === undefined ? {} : { declared: deps.declared }),
    });
  } catch (error) {
    awaiting = noPendingEntities();
    logger.warn(
      `Could not read which migrations are still pending, so registry rows were promoted on table existence alone: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  // Step 2: rows the registry already had, waiting on a table.
  const serviceLogger = asServiceLogger(logger);
  const registries: PendingRegistry[] = [
    {
      kind: "collection",
      awaiting: awaiting.collections,
      ...bind(new CollectionRegistryService(adapter, serviceLogger)),
    },
    {
      kind: "single",
      awaiting: awaiting.singles,
      ...bind(new SingleRegistryService(adapter, serviceLogger)),
    },
    {
      // The header names field groups too, so all three kinds are judged by
      // the same rule.
      kind: "field group",
      awaiting: awaiting.components,
      ...bind(new FieldGroupRegistryService(adapter, serviceLogger)),
    },
  ];

  let marked = 0;
  let stillPending = 0;
  let awaitingMigration = 0;
  const unreadable: string[] = [];
  for (const registry of registries) {
    try {
      const swept = await markApplied(registry, adapter, logger);
      marked += swept.marked;
      stillPending += swept.stillPending;
      awaitingMigration += swept.awaitingMigration;
    } catch (error) {
      /*
       * 🔴 Per REGISTRY, so one that cannot be read costs only its own rows.
       * The reachable cause is an install whose registry table is not there --
       * a project with no singles has no `dynamic_singles` -- and letting that
       * throw would mean a missing table for a feature nobody uses stops the
       * collections beside it from ever recording their status.
       *
       * Warned rather than silent: a registry that cannot be swept is a real
       * gap in what this pass claims to have done, and the count it would have
       * contributed is simply absent from the totals.
       */
      unreadable.push(registry.kind);
      logger.warn(
        `Could not sweep ${registry.kind} migration statuses: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  return {
    result: {
      ...registered.rows,
      marked,
      stillPending,
      awaitingMigration,
      unscopedMigrations: awaiting.unscoped,
      unreadable,
      // Removed after the registry write commits, by the caller.
      leftoversRemoved: [],
    },
    complete: registered.complete && unreadable.length === 0,
  };
}

/**
 * Step 1 of the pass: the registry rows the migrations record.
 *
 * Where the newest applied snapshot records every entity's declaration (the
 * registry source), each row is brought to it, written only where it
 * differs. Otherwise there is no source, and nothing is rewritten: the rows
 * an old template-shaped snapshot describes are still inserted where missing,
 * as they always were. A development run (`registryRows: "insert-missing"`),
 * whose start syncs the rows from the code as it is edited, ahead of any
 * migration, adds only the rows the registry lacks, and rewrites only those of
 * the entities the applied migrations still owe (`outstandingEntityChanges`).
 */
async function registerRows(
  deps: ReconcileMetadataDeps,
  isApplied: (filename: string) => Promise<boolean>,
  writtenThrough: () => Promise<string | null>
): Promise<{ rows: RegisteredRows; complete: boolean }> {
  const { adapter, dialect, migrationsDir, logger } = deps;
  const insertMissing = async (): Promise<{
    rows: RegisteredRows;
    complete: boolean;
  }> => {
    const inserted = await (deps.registerFn ?? registerFromMigrations)({
      migrationsDir,
      adapter,
      dialect,
      logger,
      isApplied,
    });
    // Complete only where every entity's row was written: a row that failed
    // keeps the stored version's migration where it was.
    const { rowsNotWritten } = inserted;
    return {
      rows: {
        collectionsRegistered: inserted.collectionsRegistered,
        singlesRegistered: inserted.singlesRegistered,
        fieldGroupsRegistered: 0,
        rowsNotWritten,
        rowsRemoved: [],
      },
      complete: rowsNotWritten.length === 0,
    };
  };
  /** Brings the rows `source` records to it, the ones `rewrites` leaves aside excepted. */
  const writeFrom = async (
    source: Extract<RegistrySource, { kind: "snapshot" }>,
    rewrites?: (kind: SettingsEntityKind, slug: string) => boolean
  ): Promise<{
    rows: RegisteredRows;
    complete: boolean;
    brought: RowBehindSource[];
  }> => {
    const written = await (deps.writeRegistryFn ?? writeRegistryFromSource)(
      source,
      {
        adapter,
        logger: asServiceLogger(logger),
        ...(deps.entitySources === undefined
          ? {}
          : { entitySources: deps.entitySources }),
        ...(rewrites === undefined ? {} : { rewrites }),
      }
    );
    return {
      rows: {
        collectionsRegistered: written.written.collection,
        singlesRegistered: written.written.single,
        fieldGroupsRegistered: written.written.fieldGroup,
        rowsNotWritten: written.failed,
        rowsRemoved: written.removed,
      },
      complete: written.failed.length === 0,
      brought: written.brought,
    };
  };
  // A first run with no migration carrying the metadata takes its rows from
  // the configuration, written as a registry source would be, whatever the
  // mode: the record it commits with them keeps them as the baseline.
  if (
    deps.configurationRows === undefined &&
    deps.registryRows === "insert-missing"
  ) {
    // Where the newest applied snapshot records every entity, the rows it
    // records that the registry lacks are added from it, and the rows of the
    // entities the applied migrations still owe are brought to it; every
    // other row stays as the live sync left it. A snapshot in the older
    // shape, or none, leaves the rows its entities list to be added as they
    // always were.
    const source = await readRegistrySource({ migrationsDir, isApplied });
    if (source.kind !== "snapshot") return insertMissing();
    const owed = await outstandingEntityChanges({
      migrationsDir,
      isApplied,
      writtenThrough: await writtenThrough(),
    });
    return writeFrom(source, (kind, slug) => owed[kind].has(slug));
  }
  if (deps.configurationRows !== undefined) {
    const fromConfiguration = await writeFrom({
      kind: "snapshot",
      file: "the configuration",
      entities: deps.configurationRows,
    });
    // A first run whose migrations are a template's hand-written ones also
    // adds the rows their older-format snapshot lists, which the
    // configuration may not declare (a visual blog declares none of them).
    const applied = await readRegistrySource({ migrationsDir, isApplied });
    if (applied.kind !== "none" || applied.reason !== "older-format") {
      return fromConfiguration;
    }
    const listed = await insertMissing();
    return {
      rows: {
        collectionsRegistered:
          fromConfiguration.rows.collectionsRegistered +
          listed.rows.collectionsRegistered,
        singlesRegistered:
          fromConfiguration.rows.singlesRegistered +
          listed.rows.singlesRegistered,
        fieldGroupsRegistered: fromConfiguration.rows.fieldGroupsRegistered,
        rowsNotWritten: [
          ...fromConfiguration.rows.rowsNotWritten,
          ...listed.rows.rowsNotWritten,
        ],
        rowsRemoved: fromConfiguration.rows.rowsRemoved,
      },
      complete: fromConfiguration.complete && listed.complete,
    };
  }
  const source = await readRegistrySource({ migrationsDir, isApplied });
  if (source.kind !== "snapshot") {
    // Fail closed: an unreadable newest snapshot may record anything, so no
    // row is written from it, nor from an older one in its place. A
    // template's older-format snapshot is not unreadable: the rows it lists
    // are added where absent, below, as for one with no record.
    if (source.reason === "unreadable") {
      logger.warn(
        `The registry rows were not written: the newest applied snapshot (${source.file ?? "unknown"}) could not be read.`
      );
      // Not complete: the rows the snapshot records are not written.
      return {
        rows: {
          collectionsRegistered: 0,
          singlesRegistered: 0,
          fieldGroupsRegistered: 0,
          rowsNotWritten: [],
          rowsRemoved: [],
        },
        complete: false,
      };
    }
    return insertMissing();
  }
  const { rows, complete, brought } = await writeFrom(source);
  if (brought.length === 0) return { rows, complete };
  // The version the registry stores is still the one from before this write, which it is
  // committed with, so what the migrations since it changed is theirs to write, and anything
  // else had been changed by something other than a migration.
  const owed = await outstandingEntityChanges({
    migrationsDir,
    isApplied,
    writtenThrough: await writtenThrough(),
  });
  return {
    rows: {
      ...rows,
      rowsSetBack: brought.filter(({ kind, slug }) => !owed[kind].has(slug)),
    },
    complete,
  };
}

/** What step 1 wrote, as the pass reports it. */
type RegisteredRows = Pick<
  ReconcileMetadataResult,
  | "collectionsRegistered"
  | "singlesRegistered"
  | "fieldGroupsRegistered"
  | "rowsNotWritten"
  | "rowsRemoved"
  | "rowsSetBack"
>;

/**
 * The two calls, bound to their service.
 *
 * Bound rather than passed as `service.getPendingMigrations` directly, because
 * both read `this`; an unbound reference would throw on the first property
 * access and read as a database failure.
 */
function bind(service: {
  getPendingMigrations: () => Promise<readonly unknown[]>;
  updateMigrationStatusWithVerification: (
    slug: string,
    tableName: string
  ) => Promise<{ verified: boolean }>;
}): Pick<
  PendingRegistry,
  "getPendingMigrations" | "updateMigrationStatusWithVerification"
> {
  return {
    getPendingMigrations: () => service.getPendingMigrations(),
    updateMigrationStatusWithVerification: (slug, tableName) =>
      service.updateMigrationStatusWithVerification(slug, tableName),
  };
}
