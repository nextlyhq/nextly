/**
 * `nextly i18n:restore` — replay archived translations back after a localization disable.
 *
 * Disabling localization on an entity is the one data-losing transition, so its migration
 * restores the default locale onto the main table and archives every OTHER language into
 * `nextly_i18n_archive` before dropping the companion. This
 * command is the recovery half: it replays those archived rows back onto the companion.
 *
 * Recovering from a mistaken disable:
 *   1. Turn localization back on for the entity and run `nextly migrate`. The enable migration
 *      recreates the companion and seeds the DEFAULT locale from the main table.
 *   2. `nextly i18n:restore --collection <slug>` — brings the other languages back.
 *
 * A single field that stopped being translated archives its other languages the same way.
 * Make the field translated again, then `nextly i18n:restore --collection <slug> --field <name>`
 * brings back just that field's values.
 *
 * The restore itself is idempotent, so re-running is safe. The archive is kept unless `--purge`
 * is passed, so a restore can be repeated and the audit trail survives.
 *
 * @module cli/commands/i18n-restore
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";
import { and, eq, getTableName, inArray } from "drizzle-orm";

import {
  readStoredFieldGroupTables,
  withStoredTable,
  type RegistryReadAdapter,
} from "../../domains/field-groups/services/field-group-stored-tables";
import {
  chooseRestoreEntity,
  KIND_NAMES,
  kindOption,
  resolveEntityTables,
  type ResolvedEntityTable,
} from "../../domains/i18n/migration/resolve-entity-table";
import {
  restoreI18nArchive,
  type RestoreArchiveResult,
} from "../../domains/i18n/migration/restore-archive";
import { toSnakeCase } from "../../domains/schema/services/field-column-descriptor";
import { loadUiSchema } from "../../domains/schema/ui-schema/loader";
import { NextlyError } from "../../errors/nextly-error";
import type { RuleContextConfig } from "../../init/code-rule-context";
import { nextlyI18nArchiveTables } from "../../schemas/nextly-i18n-archive";
import { UNATTRIBUTED_ARCHIVE_KINDS } from "../../schemas/nextly-i18n-archive/ddl";
import { createContext, type CommandContext } from "../context";
import { reportDryRun, type DryRunChange } from "../dry-run";
import { exitWithError, type CliError } from "../errors";
import {
  actingPersonNotPermitted,
  localOwnerExitStatus,
} from "../errors/areas/local-owner";
import {
  restoreCollectionRequired,
  restoreEntityRefusal,
} from "../errors/areas/sync";
import { unmetNeeds } from "../local-owner/permitted";
import { declareRunTarget, runActingPerson } from "../local-owner/setup-only";
import { openCommandAdapter, withAdapter } from "../utils/adapter";
import { requireDatabaseEnv } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import {
  judgeDataLossAtTerminal,
  readDataLossConsent,
  requireConsented,
  type AcceptDataLossOption,
} from "../utils/data-loss-consent";

export interface I18nRestoreCommandOptions {
  /** Entity slug to restore, as recorded in the archive's `collection` column. */
  collection?: string;
  /**
   * Which kind of entity the slug names: `collection`, `single` or `field-group`. Needed only when
   * the slug names more than one, which a field group can share with a collection or a Single.
   */
  kind?: string;
  /** Restore only this language. Omit to restore every archived language. */
  locale?: string;
  /** Restore only this field's archived values, by its name or its column name. */
  field?: string;
  /** Delete the replayed rows from the archive once written. */
  purge?: boolean;
  /** The data-loss consent `--purge` needs, which deletes from the archive. */
  acceptDataLoss?: AcceptDataLossOption;
  /** `--dry-run`: read and check as a restore does, name its writes, make none. */
  dryRun?: boolean;
  config?: string;
  cwd?: string;
  verbose?: boolean;
  quiet?: boolean;
}

export async function runI18nRestore(
  options: I18nRestoreCommandOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;

  const slug = options.collection;
  if (!slug) {
    exitWithError(logger, restoreCollectionRequired());
  }

  // Fail before touching the network if the DB env is unusable.
  requireDatabaseEnv(logger);

  const configResult = await loadConfig({
    // Reads the app's entities: with no configuration file it refuses rather than act on none.
    missing: "refuse",
    configPath: options.config,
    cwd: options.cwd,
    debug: options.verbose,
  });

  // Resolve the slug in the code config and in the UI-built entities in ui-schema.json. A
  // Builder-created collection/single/field group is not in nextly.config.ts, but its disable
  // migration still archives rows under its slug — so restore must resolve its table name from
  // the manifest too, mirroring how migrate:create folds the manifest. An absent manifest is an
  // empty one, so a code-only project keeps the previous behavior. The config wins for a kind both
  // know; a kind only the manifest knows is added, since a field group may share the slug.
  const manifest = await loadUiSchema({
    projectRoot: options.cwd ?? process.cwd(),
    uiSchemaFile: configResult.config.db.uiSchemaFile,
  });
  const fromConfig = resolveEntityTables(configResult.config, slug);
  const matches = [
    ...fromConfig,
    ...resolveEntityTables(manifest, slug).filter(
      m => !fromConfig.some(c => c.kind === m.kind)
    ),
  ];
  const chosen = chooseRestoreEntity(slug, matches, options.kind);
  if ("problem" in chosen) {
    exitWithError(
      logger,
      restoreEntityRefusal({
        slug,
        kind: options.kind,
        found: matches.length,
        problem: chosen.problem,
      })
    );
  }
  const { entity } = chosen;
  // The entity chosen, Builder-made ones included, is what the person acted as must be allowed
  // to change: the gate reads it at the first connection, below.
  declareRunTarget({ kind: entity.kind, slug });

  logger.keyValue("Entity", `${slug} (${entity.kind})`);
  if (options.locale) logger.keyValue("Locale", options.locale);
  if (options.field) logger.keyValue("Field", options.field);

  // What a restore reads and checks, the same for a real run and a dry run, once the database
  // has said which translations table the entity's values go to (`companionOf`).
  const restoreArgsFor = (companionTableName: string) => {
    logger.keyValue("Companion", companionTableName);
    return {
      collection: slug,
      kind: entity.kind,
      // Naming the kind is what lets a restore take rows whose owner the archive does not know.
      claimUnknown: options.kind !== undefined,
      companionTableName,
      locale: options.locale,
      field: options.field,
      purge: options.purge,
    };
  };

  // A dry run deletes nothing, so it needs no consent, and opens read-only.
  if (options.dryRun === true) {
    await previewRestore(
      entity,
      slug,
      restoreArgsFor,
      logger,
      configResult.config,
      // The languages the real run would judge the person on, read the same way.
      adapter =>
        restoredLanguages(adapter, slug, entity.kind, {
          locale: options.locale,
          field: options.field,
          claimUnknown: options.kind !== undefined,
        })
    );
    return;
  }

  // `--purge` deletes the replayed rows from the archive, so it takes the
  // data-loss consent, decided before the database is reached: without it, a
  // person is asked where one can be, and otherwise nothing changes, not even
  // the restore, and the run names the consent.
  if (options.purge) {
    requireConsented(
      await judgeDataLossAtTerminal({
        deletions: [{ kind: "rows", table: "nextly_i18n_archive" }],
        consent: readDataLossConsent({
          flag: options.acceptDataLoss,
          warn: message => logger.warn(message),
        }),
        print: line => logger.info(line),
      })
    );
  }

  await withAdapter(
    async adapter => {
      const restoreArgs = restoreArgsFor(
        await companionOf(adapter, entity, slug)
      );
      // The languages the restore would write, judged before it writes any: archived languages
      // the site no longer configures included.
      if (actingAs() !== undefined) {
        await refuseUnlessMayRestore(
          adapter as unknown as DrizzleAdapter,
          entity,
          slug,
          await restoredLanguages(
            adapter as unknown as DrizzleAdapter,
            slug,
            entity.kind,
            {
              locale: options.locale,
              field: options.field,
              claimUnknown: options.kind !== undefined,
            }
          ),
          configResult.config
        );
      }
      const result = await restoreI18nArchive({
        adapter: adapter as unknown as DrizzleAdapter,
        ...restoreArgs,
      });

      const reportUnattributed = () => {
        if (result.rowsUnattributed === 0) return;
        logger.warn(
          `${result.rowsUnattributed} archived value(s) for "${slug}" were written before the archive ` +
            "recorded which kind of entity they belong to, and could not be matched to one. " +
            `They are kept. If they are this ${KIND_NAMES[entity.kind]}'s, ` +
            `restore them with --kind ${kindOption(entity.kind)}.`
        );
      };
      if (result.rowsClaimed > 0) {
        logger.info(
          `Took ${result.rowsClaimed} archived value(s) of unknown kind as this entity's.`
        );
      }

      if (result.rowsRead === 0) {
        logger.warn(
          `Nothing archived for "${slug}"${options.field ? ` field ${options.field}` : ""}${options.locale ? ` in ${options.locale}` : ""} — nothing to restore.`
        );
        reportUnattributed();
        return;
      }

      logger.success(
        `Restored ${result.rowsRestored} translation row(s) across ${result.locales.join(", ")}.`
      );
      if (options.purge) {
        logger.info(`Purged ${result.rowsRead} archived value(s).`);
      } else {
        logger.info(
          "The archive was kept. Re-run with --purge to remove the replayed rows."
        );
      }
      reportUnattributed();
    },
    { logger }
  );
}

/** The person the run acts as, on a database on this machine; undefined elsewhere. */
function actingAs() {
  const person = runActingPerson();
  return person?.kind === "person" ? person : undefined;
}

/** The slice of the query builder the archive's languages are read through. */
interface ArchiveLanguagesDb {
  selectDistinct(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): Promise<Array<{ locale: unknown }>>;
    };
  };
}

/**
 * The languages a restore of `slug`, an entity of `kind`, would write: the one `--locale` names,
 * or each language the archive holds for it (and for `--field`, where given), read as one
 * distinct list in the database rather than with the values. The rows are the restore's own: of
 * its entity's kind, and of no recorded kind only where it takes those (`claimUnknown`, as
 * naming `--kind` does). The real run and its dry run both judge the person on this one list.
 *
 * @experimental
 */
export async function restoredLanguages(
  adapter: DrizzleAdapter,
  slug: string,
  kind: ResolvedEntityTable["kind"],
  options: Pick<I18nRestoreCommandOptions, "locale" | "field"> & {
    claimUnknown?: boolean;
  }
): Promise<string[]> {
  if (options.locale !== undefined) return [options.locale];
  const { nextlyI18nArchive } = nextlyI18nArchiveTables(adapter.dialect);
  if (!(await adapter.tableExists(getTableName(nextlyI18nArchive)))) return [];
  const rows = await adapter
    .getDrizzle<ArchiveLanguagesDb>()
    .selectDistinct({ locale: nextlyI18nArchive.locale })
    .from(nextlyI18nArchive)
    .where(
      and(
        eq(nextlyI18nArchive.collection, slug),
        inArray(nextlyI18nArchive.entityKind, [
          kind,
          ...(options.claimUnknown === true ? UNATTRIBUTED_ARCHIVE_KINDS : []),
        ]),
        ...(options.field !== undefined
          ? [eq(nextlyI18nArchive.field, toSnakeCase(options.field))]
          : [])
      )
    );
  return rows.map(row => String(row.locale));
}

/**
 * Refuses a restore the person acted as may not make: an update of the entity in every language
 * it would write, `locales` as the archive stores them. A field group's restore was held to
 * `update-settings` at the gate.
 */
async function refuseUnlessMayRestore(
  adapter: DrizzleAdapter,
  entity: ResolvedEntityTable,
  slug: string,
  locales: readonly string[],
  config: RuleContextConfig
): Promise<void> {
  const person = actingAs();
  if (person === undefined || entity.kind === "fieldGroup") return;
  if (locales.length === 0) return;
  const unmet = await unmetNeeds(
    adapter,
    person,
    [
      {
        kind: "entity",
        action: "update",
        entity: { kind: entity.kind, slug },
        languages: locales,
      },
    ],
    config
  );
  if (unmet.length > 0) {
    throw actingPersonNotPermitted(person.name, "i18n:restore", unmet);
  }
}

/**
 * The changes a restore's dry run names, in the order the restore makes them: the archive brought
 * up to date (created, its kind column added, its legacy rows labelled), then the translation rows
 * written, the values claimed and, with `--purge`, those deleted.
 */
export function restoreDryRunChanges(
  result: RestoreArchiveResult,
  restoreArgs: { companionTableName: string; purge?: boolean }
): DryRunChange[] {
  const changes: DryRunChange[] = [];
  const upgrade = result.archiveUpgrade;
  if (upgrade?.createTable !== undefined) {
    changes.push({
      action: "create",
      target: `the archive table ${upgrade.createTable}`,
    });
  }
  if (upgrade?.addColumn !== undefined) {
    changes.push({
      action: "add",
      target: `the ${upgrade.addColumn.column} column to ${upgrade.addColumn.table}`,
    });
  }
  for (const { kind, rows } of upgrade?.labels ?? []) {
    changes.push({ action: "label", target: `${rows} legacy rows as ${kind}` });
  }
  if (result.rowsRestored > 0) {
    changes.push({
      action: "write",
      target: `${result.rowsRestored} translation row(s) into ${restoreArgs.companionTableName} (${result.locales.join(", ")})`,
    });
  }
  if (result.rowsClaimed > 0) {
    changes.push({
      action: "record",
      target: `${result.rowsClaimed} archived value(s) of unknown kind as this entity's`,
    });
  }
  if (restoreArgs.purge && result.rowsRead > 0) {
    changes.push({
      action: "remove",
      target: `${result.rowsRead} archived value(s) from the archive`,
    });
  }
  return changes;
}

/**
 * What a restore would do, named and not done: the translation rows it writes,
 * the archived values it claims, and with `--purge` the ones it deletes, from
 * the database opened read-only. A field the restore refuses is named as the
 * real run's refusal.
 */
async function previewRestore(
  entity: ResolvedEntityTable,
  slug: string,
  restoreArgsFor: (
    companionTableName: string
  ) => Omit<Parameters<typeof restoreI18nArchive>[0], "adapter">,
  logger: CommandContext["logger"],
  config: RuleContextConfig,
  languagesOf: (adapter: DrizzleAdapter) => Promise<string[]>
): Promise<void> {
  const adapter = await openCommandAdapter({ dryRun: true }, logger);
  // Its database is not there, which the open has already said.
  if (adapter === undefined) return;
  try {
    const restoreArgs = restoreArgsFor(
      await companionOf(adapter, entity, slug)
    );
    // The real run's refusal, where the person acted as may not write a language it would: asked
    // first, as the real run asks it before the restore does anything.
    try {
      await refuseUnlessMayRestore(
        adapter as unknown as DrizzleAdapter,
        entity,
        slug,
        await languagesOf(adapter as unknown as DrizzleAdapter),
        config
      );
    } catch (error) {
      if (localOwnerExitStatus(error) !== 2) throw error;
      reportDryRun(logger, {
        changes: [],
        refusals: [(error as CliError).what],
      });
      return;
    }
    const result = await restoreI18nArchive({
      adapter: adapter as unknown as DrizzleAdapter,
      ...restoreArgs,
      dryRun: true,
    });
    reportDryRun(logger, {
      changes: restoreDryRunChanges(result, restoreArgs),
    });
  } catch (error) {
    // A field not translated now: the real restore's refusal.
    if (!NextlyError.is(error) || error.code !== "CONFLICT") throw error;
    reportDryRun(logger, { changes: [], refusals: [error.publicMessage] });
  } finally {
    await adapter.disconnect();
  }
}

/**
 * The translations table a restore writes `entity`'s values to. A field group's is read from the
 * registry, under the table its row names: on a site on the current field-group names that is
 * `fg_<slug>`, which the configuration alone would name `comp_<slug>`. A registry that is there
 * but cannot be read refuses the restore (`withStoredTable`).
 */
async function companionOf(
  adapter: unknown,
  entity: ResolvedEntityTable,
  slug: string
): Promise<string> {
  if (entity.kind !== "fieldGroup") return entity.companionTableName;
  const stored = await readStoredFieldGroupTables(
    adapter as RegistryReadAdapter
  );
  return withStoredTable(entity, slug, stored).companionTableName;
}

/** The action of `nextly i18n:restore`, loaded when it runs. */
export async function i18nRestoreAction(
  cmdOptions: I18nRestoreCommandOptions,
  cmd: Command
) {
  const globalOpts = cmd.optsWithGlobals();
  const context = createContext(globalOpts);
  try {
    await runI18nRestore(
      {
        ...cmdOptions,
        config: globalOpts.config,
        verbose: globalOpts.verbose,
        quiet: globalOpts.quiet,
        cwd: globalOpts.cwd,
      },
      context
    );
  } catch (error) {
    exitWithError(context.logger, error, localOwnerExitStatus(error));
  }
}
