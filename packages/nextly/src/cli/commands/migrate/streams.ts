/**
 * Running the migration streams under the schema lock: the metadata outcome reported, and the
 * steps before and after each file.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { overriddenColumns } from "../../../domains/schema/extension/entity-contributions";
import { addDocumentColumns } from "../../../domains/schema/migrate/document-columns";
import { rowBroughtInLine } from "../../../domains/schema/migrate/registry-consistency";
import { ENTITY_HEADER_GUIDANCE } from "../../../domains/schema/migrate-create/format-file";
import {
  assertSchemaLockHeld,
  markedForSchemaLock,
} from "../../../domains/schema/pipeline/schema-lock";
import type { CommandContext } from "../../context";
import { formatCount } from "../../utils/logger";

import type { MigrateCoreDeps, MigrateCoreResult } from "./core-contract";
import type { AppliedAppMigration, runFileMigrations } from "./file-migrations";
import { runPluginPhase } from "./plugin-phase";

/**
 * Say what Phase 3 did, and what it could not do.
 *
 * Extracted from the command body because the reporting is four independent
 * decisions about one result — could the registries be read, what was recorded,
 * what is waiting for a migration to exist, what is waiting for one to run —
 * and interleaving them with the migrate flow made both harder to follow than
 * either is alone.
 */
export function reportMetadataOutcome(
  metadata: MigrateCoreResult["metadata"],
  logger: CommandContext["logger"]
): void {
  const {
    marked,
    stillPending,
    awaitingMigration,
    unscopedMigrations,
    unreadable,
  } = metadata;

  if (unreadable.length > 0) {
    // Not a count of rows: this is "the sweep could not look". Reported
    // separately because zero repaired and zero readable are the same
    // number and opposite facts.
    logger.warn(
      `Could not read the ${unreadable.join(", ")} registry, so migration ` +
        `status was not reconciled. The tables are in place; re-run \`nextly migrate\`.`
    );
  }

  // Rows the registry source records that could not be written: each is
  // warned on as it fails, and named again here beside the run's outcome, so
  // a run that left them behind never reads as an up-to-date registry.
  if (metadata.rowsNotWritten.length > 0) {
    logger.warn(
      `${formatCount(metadata.rowsNotWritten.length, "registry row")} not brought to the newest applied snapshot: ${metadata.rowsNotWritten.join(", ")}. Re-run \`nextly migrate\` once the cause is fixed.`
    );
  }

  // Rows something other than a migration had changed, now as the newest applied one records
  // them: each named with how it differed, since what it held is gone.
  const setBack = metadata.rowsSetBack ?? [];
  if (setBack.length > 0) {
    logger.success(
      `${formatCount(setBack.length, "stored definition")} brought in line with the newest applied migration: ${setBack.map(rowBroughtInLine).join("; ")}.`
    );
  }

  // The rows of entities an applied migration dropped, removed with it.
  if (metadata.rowsRemoved.length > 0) {
    logger.success(
      `${formatCount(metadata.rowsRemoved.length, "registry row")} of a dropped entity removed: ${metadata.rowsRemoved.join(", ")}.`
    );
  }

  // What deleted entities left in the tables every entity shares, removed once
  // their rows were gone: each entity named with what went.
  for (const line of metadata.leftoversRemoved) {
    logger.success(`Removed what the deleted ${line}.`);
  }

  if (marked > 0) {
    logger.success(
      `${formatCount(marked, "registry row")} recorded as applied.`
    );
  }

  /*
   * Split, because the two causes send an operator to different places. A row
   * whose table is absent is waiting for a migration to be GENERATED; a row
   * whose shape disagrees with the applied migrations has one generated and
   * not yet run, or has been edited since. One combined count says "something
   * is owed" and leaves them to guess which.
   */
  if (unscopedMigrations.length > 0) {
    /*
     * Named, because the remedy is to add one line to those files. Silence here
     * would leave an operator with rows recorded as migrated by a rule that
     * could not see the migration that changes them.
     */
    logger.warn(
      `${formatCount(unscopedMigrations.length, "pending migration")} name no collection, single or field group, ` +
        `so registry rows were recorded from their tables alone: ${unscopedMigrations.join(", ")}. ` +
        // Taken from the formatter rather than restated, because a remediation
        // that drifts from the format tells an operator to do something that
        // does not work — which is exactly how this line came to name only
        // `-- Collections:` while the template named all three.
        `${ENTITY_HEADER_GUIDANCE}.`
    );
  }

  const awaitingTable = stillPending - awaitingMigration;
  if (awaitingTable > 0) {
    logger.warn(
      `${formatCount(awaitingTable, "registry row")} still awaiting a migration. ` +
        `Run \`nextly migrate:create\` if the change has no migration yet.`
    );
  }
  if (awaitingMigration > 0) {
    logger.warn(
      `${formatCount(awaitingMigration, "registry row")} awaiting a migration that has not been applied. ` +
        `Run \`nextly migrate\` without --step to apply it.`
    );
  }
}

/**
 * What is left of `--step` for the app's files once the plugin phase has
 * recorded `pluginRecorded` modules, applied or adopted.
 *
 * `--step N` is "run only N migrations", and the plugin phase runs first, so
 * one budget is shared: handing the whole of it to each phase let
 * `--step 1` apply every pending plugin module and then an app file as well.
 * Undefined, as no limit, when no positive step was given — the meaning
 * `runFileMigrations` already gives an absent one. Zero means the app phase
 * must not run at all, which is why it is not passed on as a step: a zero
 * step reads as no limit there.
 */
export function appStepAfter(
  step: number | undefined,
  pluginRecorded: number
): number | undefined {
  if (step === undefined || !(step > 0)) return undefined;
  return Math.max(0, step - pluginRecorded);
}

/**
 * One statement of the run's own steps, sent as the file runner sends one: refused once the run
 * has lost the schema lock (`assertSchemaLockHeld`), and marked with the lock's claim on the
 * servers (`markedForSchemaLock`), where a run taking over a lapsed lock looks for a statement of
 * the earlier holder still running. SQLite runs one writer at a time and reads a statement's
 * first word, so its statements go unmarked.
 */
async function executeHoldingSchemaLock(
  deps: MigrateCoreDeps,
  statement: string
): Promise<unknown> {
  await assertSchemaLockHeld();
  return (deps.adapter as unknown as DrizzleAdapter).executeQuery(
    deps.dialect === "sqlite" ? statement : markedForSchemaLock(statement)
  );
}

/**
 * Each one-to-one an earlier release left without its uniqueness gets it, judged on the
 * definitions the run's files just left, and refused, creating nothing, while any repeats a value
 * (`makeOneToOnesUnique`). A run `--step` stops short leaves it to one that runs every file; a
 * step of zero or less limits nothing, as the planners read it (`appStepAfter`).
 */
export async function makeOneToOnesUniqueAfterFiles(
  deps: MigrateCoreDeps
): Promise<void> {
  if (appStepAfter(deps.step, 0) !== undefined) return;
  const { makeOneToOnesUnique } = await import(
    "../../../domains/schema/migrate/one-to-one-uniques"
  );
  await makeOneToOnesUnique({
    db: deps.db,
    dialect: deps.dialect,
    executeQuery: statement => executeHoldingSchemaLock(deps, statement),
    logger: deps.logger,
  });
}

/**
 * Each inline UNIQUE an earlier release's Builder gave a one-to-one goes once no field makes its
 * column unique (`letGoOfEarlierInlineUniques`), judged, like the one-to-ones' uniqueness, on the
 * definitions the run's files just left; a run `--step` stops short leaves it to one that runs
 * every file.
 */
export async function letGoOfEarlierInlineUniquesAfterFiles(
  deps: MigrateCoreDeps
): Promise<void> {
  if (appStepAfter(deps.step, 0) !== undefined) return;
  const { letGoOfEarlierInlineUniques } = await import(
    "../../../domains/schema/migrate/earlier-inline-uniques"
  );
  await letGoOfEarlierInlineUniques({
    db: deps.db,
    dialect: deps.dialect,
    executeQuery: statement => executeHoldingSchemaLock(deps, statement),
    logger: deps.logger,
  });
}

/**
 * What runs before each app file applies: `first` once, before the first, and
 * then `each`, as the first run's steps give it. `undefined` when neither is.
 */
export function beforeEachFile(
  first: (() => Promise<void>) | undefined,
  each: ((name: string) => Promise<void>) | undefined
): ((name: string) => Promise<void>) | undefined {
  if (first === undefined) return each;
  let started: Promise<void> | undefined;
  return async name => {
    await (started ??= first());
    await each?.(name);
  };
}

/**
 * Phases 1.5 and 2: the plugins' modules, then the app's files, under one
 * `--step` budget (`appStepAfter`).
 */
export async function runMigrationStreams(
  deps: MigrateCoreDeps,
  runFiles: typeof runFileMigrations,
  judged: ReadonlyMap<string, string>,
  beforeApply?: (name: string) => Promise<void>,
  afterApply?: (applied: AppliedAppMigration) => Promise<void>
): Promise<{ pluginModulesApplied: number; applied: number }> {
  const pluginOutcome = await runPluginPhase(deps);
  const pluginModulesApplied = pluginOutcome.applied + pluginOutcome.adopted;
  const appStep = appStepAfter(deps.step, pluginModulesApplied);
  if (appStep === 0) {
    deps.logger.info(
      "Phase 2: skipped; --step was spent on plugin migrations."
    );
    return { pluginModulesApplied, applied: 0 };
  }
  deps.logger.info("Phase 2: applying user migrations...");
  const applied = await runFiles({
    adapter: deps.adapter,
    db: deps.db,
    dialect: deps.dialect,
    migrationsDir: deps.migrationsDir,
    step: appStep,
    logger: deps.logger,
    knownJunctions: deps.knownJunctions,
    declared: deps.declared,
    ...(deps.refuseUnrecognisedBuilderFiles === true
      ? { refuseUnrecognisedBuilderFiles: true }
      : {}),
    judged,
    ...(beforeApply === undefined ? {} : { beforeApply }),
    ...(deps.defaultLanguage === undefined
      ? {}
      : { defaultLanguage: deps.defaultLanguage }),
    ...(afterApply === undefined ? {} : { afterApply }),
    ...(deps.entitySources === undefined
      ? {}
      : { entitySources: deps.entitySources }),
    ...(deps.busyTable === undefined
      ? {}
      : {
          busyTable: deps.busyTable,
          // A file's busy-table stop names the plugin modules this run applied before it too.
          appliedBefore: pluginOutcome.ran,
        }),
    columnOverrides: overriddenColumns(deps.extensionSchema),
    ...(deps.extensionSchema === undefined
      ? {}
      : { extensionSchema: deps.extensionSchema }),
    ...(deps.extensionSchemaWith === undefined
      ? {}
      : { extensionSchemaWith: deps.extensionSchemaWith }),
    ...(deps.declaredPlugins === undefined
      ? {}
      : { configuredPlugins: deps.declaredPlugins }),
  });
  return { pluginModulesApplied, applied };
}

/** The per-document columns every content table needs (`addDocumentColumns`). */
export async function addDocumentColumnsFor(
  deps: MigrateCoreDeps
): Promise<void> {
  await addDocumentColumns({
    db: deps.db,
    dialect: deps.dialect,
    logger: { info: m => deps.logger.info(m) },
  });
}
