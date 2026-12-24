/**
 * Nextly Initialization — Post-Init Tasks
 *
 * Idempotent background tasks executed after the DI container has been
 * registered. Extracted from `init.ts` so the initialization orchestrator
 * can stay focused on lifecycle/cache concerns.
 *
 * @module init/post-init-tasks
 */

import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";

import {
  namedCustomGroups,
  warnAboutContentMenuGroups,
} from "../collections/config/content-menu-group";
import { repairSqliteRegistryTimestamps } from "../database/repair-sqlite-registry-timestamps";
import {
  repairSqliteTimestamps,
  TIMESTAMP_REPAIR_META_KEY,
  type TimestampRepairsDone,
} from "../database/repair-sqlite-timestamps";
import { getService } from "../di/service-access";
import {
  appSystemRunTarget,
  recordStoppedRuns,
} from "../domains/audit/system-run";
import { clearRegistryRowCache } from "../domains/dynamic-collections/services/collection-row-cache";
import { warnAboutUnusableProviders } from "../domains/email/boot-check";
import { warnAboutLateQueuedEmail } from "../domains/email/queued-email-warning";
import { getEmailProviderRegistry } from "../domains/email/services/email-provider-registry";
import { ownershipFromConfig } from "../domains/email/template-ownership";
import { recordSiteFirstStarted } from "../domains/health/scheduled-work-times";
import { announceSystemAlertsMovedAtStart } from "../domains/notices/system-alerts-moved-notice";
import { catchUpSchemaChangeNotices } from "../domains/schema/journal/schema-change-notice";
import { provisionUserFieldStorage } from "../domains/users/services/provision-user-field-storage";

import { isProductionStart } from "./production-start";

/**
 * Sync the code-defined user fields, merge them with the admin's, and make sure
 * user_ext has a column for each.
 *
 * Part of the start, not of the work it leaves running: until the merged
 * fields are loaded, the user services see the code's fields alone, so a
 * request served before then reads a person without the admin's fields and an
 * update to one is dropped while reporting success. `nextly migrate` runs the
 * same step (`provisionUserFieldStorage`); here it also keeps a development
 * database current as fields change. A production start only loads the merged
 * fields: the definitions and their columns are `nextly migrate`'s to write,
 * so it writes neither. Never throws: nothing here may stop the app starting.
 */
export async function provisionUserFieldsAtStart(): Promise<void> {
  try {
    if (isProductionStart()) {
      await getService("userExtSchemaService").loadMergedFields();
      return;
    }
    await provisionUserFieldStorage({
      codeFields: getService("config").users?.fields ?? [],
      fieldDefService: getService("userFieldDefinitionService"),
      userExtSchemaService: getService("userExtSchemaService"),
      db: getService("adapter").getDrizzle(),
      // A sync that fails (its table not migrated yet) doesn't stop the table
      // being made for the fields already recorded, and nothing here may stop
      // the app starting.
      bestEffort: true,
    });
  } catch {
    // Silently skip — the user services may not be registered
  }
}

/**
 * `repair`'s answer, with the registries' cached rows cleared where it rewrote one (`rewrote`) or
 * failed, since a repair can rewrite rows before a later statement of it fails. A repair rewrites
 * rows in place and moves no stored count, so the cached rows, which a production start keeps from
 * its own reads before this runs (`keep-start-reads`), would go on serving the dates from before
 * it. Cleared as a registry write clears them; a repair that changed nothing clears nothing.
 */
async function clearingAfter<T>(
  repair: () => Promise<T>,
  rewrote: (result: T) => boolean
): Promise<T> {
  let result: T;
  try {
    result = await repair();
  } catch (error) {
    clearRegistryRowCache();
    throw error;
  }
  if (rewrote(result)) clearRegistryRowCache();
  return result;
}

/**
 * SQLite's timestamp repairs, each once, under one mark.
 *
 * The first rewrites timestamps an older SQLite writer stored as text. It scans every table, and
 * leaving both encodings in one column is worse than either alone: SQLite orders integers before
 * text whatever the values say, so a half-repaired database sorts wrongly while looking fine.
 * The second rewrites the registries' timestamps an earlier release wrote in milliseconds.
 *
 * One mark records both, so a later start reads it once and sends nothing for either. A date
 * alone is the mark of the first, written before the second was added: that database owes only
 * the second. A failed repair never stops the app starting; the mark stays as it was, so the next
 * start tries again. Nothing during a build, or on another dialect.
 */
async function repairSqliteTimestampsOnce(building: boolean): Promise<void> {
  try {
    const adapter = getService("adapter");
    if (adapter.dialect !== "sqlite" || building) return;
    const meta = getService("metaService");
    const done = await meta.get<string | TimestampRepairsDone>(
      TIMESTAMP_REPAIR_META_KEY
    );
    if (typeof done === "object" && done?.registries) return;
    const logger = getService("logger");
    if (!done) {
      const { repaired, columns } = await clearingAfter(
        () => repairSqliteTimestamps(adapter),
        result => result.repaired > 0
      );
      if (repaired > 0) {
        logger.info(
          `Repaired ${repaired} timestamp(s) stored as text in ${columns.length} column(s)`,
          { columns }
        );
      }
    }
    const registries = await clearingAfter(
      () => repairSqliteRegistryTimestamps(adapter),
      result => result.repaired > 0
    );
    if (registries.repaired > 0) {
      logger.info(
        `Repaired the timestamps of ${registries.repaired} registry row(s) stored in milliseconds`
      );
    }
    const mark: TimestampRepairsDone = {
      at: new Date().toISOString(),
      registries: true,
    };
    await meta.set(TIMESTAMP_REPAIR_META_KEY, mark);
  } catch {
    // Meta or the adapter may not be registered, or the tables may not exist yet.
  }
}

/**
 * Record when the site first started, as a step of every start: written by
 * the first start and kept, so the scheduled-work health read can give a new
 * site an hour to set up its jobs trigger, and written by an existing site on
 * its first start after the upgrade.
 *
 * Each start also records, as stopped, every system run (an upgrade, a schema
 * sync, a seed, a plugin's start-up) whose process died before it ended: its marker's
 * lease has run out (`recordStoppedRuns`). A run another instance is still
 * running keeps renewing its lease and is left alone.
 *
 * Both cold boots call it: `getNextly`'s start from these tasks, and the route
 * handlers' boot that registers the services itself and runs none of them. A
 * production start may make it, as one of the start's own writes (one
 * `nextly_meta` row, `init/production-start`), not the bookkeeping that is
 * `nextly migrate`'s. Not in `next build`, which writes nothing: the first
 * start after it does. Never throws: nothing here may stop the app starting.
 */
export async function recordSiteFirstStartAtStart(
  building: boolean = isNextBuildPhase()
): Promise<void> {
  if (building) return;
  try {
    await recordSiteFirstStarted(getService("metaService"), new Date());
  } catch {
    // Meta may not be registered, or its table may not exist yet: the next
    // start records it.
  }
  // The site's usage-data identity, made and kept the same way by both cold
  // boots: see `recordUsageIdentityAtStart`.
  await recordUsageIdentityAtStart();
  // The site's environment, and its database's stamp where it has none, after
  // the site ID it is stamped beside: see `decideSiteEnvironmentAtStart`.
  await decideSiteEnvironmentAtStart();
  // Every start's other facts of its own, taken by both cold boots from here:
  // the runs an earlier process left unfinished, and the retention windows.
  const target = appSystemRunTarget();
  if (target !== undefined) await recordStoppedRuns(target);
  await recordRetentionWindowsAtStart();
}

/**
 * Make the site's random ID if its database has none, and keep the install
 * ID the project's environment names (`domains/usage-data/at-start`). One
 * read each on every later start; nothing is sent. Loaded here, not with
 * this module, so a start pays for it only once it runs. Never throws.
 */
async function recordUsageIdentityAtStart(): Promise<void> {
  try {
    const { recordUsageIdentity } = await import(
      "../domains/usage-data/at-start"
    );
    await recordUsageIdentity(getService("metaService"), process.env);
  } catch {
    // Meta may not be registered: the next start makes them.
  }
}

/**
 * Decide the site's environment, stamp its database where it has no stamp,
 * and log the environment, where it came from and whether the site is held
 * (`domains/environments`). Asked here so every start says it; a send that
 * comes first asks the same one answer, so none goes out before it. Loaded
 * here, as the usage-data step is. Never throws: a decision that fails is
 * logged, and the next ask makes it.
 */
async function decideSiteEnvironmentAtStart(): Promise<void> {
  try {
    const { currentSiteEnvironment } = await import(
      "../domains/environments/current"
    );
    await currentSiteEnvironment();
    // A held site on a copy of a database holds what the copy brought with
    // it waiting, before a jobs pass or a drain could reach it. Asking the
    // gate settles a database a held copy marked, on a site that is not held.
    const [{ holdWaitingAtStart, siteHeldWork }, { siteHeldGate }] =
      await Promise.all([
        import("../domains/environments/held/at-start"),
        import("../domains/environments/held/gate"),
      ]);
    await holdWaitingAtStart(siteHeldGate, siteHeldWork());
  } catch (error) {
    try {
      getService("logger").warn(
        `Could not decide the site's environment at start: ${error instanceof Error ? error.message : String(error)}`
      );
    } catch {
      // No logger registered: there is nowhere to say it.
    }
  }
}

/**
 * Record the retention windows this start runs with, and write a security
 * row when they differ from the ones the site last started with
 * (`recordRetentionWindowChange`). The windows are the ones the retention
 * pass deletes on, so a shorter one arriving with a deploy is recorded by the
 * first start that runs with it. A production start makes it as one of the
 * start's own writes (`init/production-start`). Never throws: a failure is
 * logged and the next start compares again.
 */
async function recordRetentionWindowsAtStart(): Promise<void> {
  try {
    const [
      { activeAuditRetention },
      { checkTransaction, recordRetentionWindowChange },
      { buildAuditLogWriter },
    ] = await Promise.all([
      import("../domains/audit/retention-config"),
      import("../domains/audit/retention-window-check"),
      import("../domains/audit/audit-log-writer"),
    ]);
    // The policy a pass prunes with. None when services were registered
    // without a resolved configuration, which prunes nothing and so has no
    // window to record.
    const policy = activeAuditRetention(getService("config").auditRetention);
    if (!policy) return;
    await recordRetentionWindowChange(
      {
        meta: getService("metaService"),
        transaction: checkTransaction(getService("adapter")),
        audit: buildAuditLogWriter(name =>
          getService(name as Parameters<typeof getService>[0])
        ),
      },
      policy
    );
  } catch (error) {
    // An error, not a warning: this start prunes with windows no record and
    // no row describes, which is what the security row exists to prevent.
    // The windows it runs with and the last ones it found are named when the
    // check gave up on them (`retention-windows-not-recorded`).
    try {
      getService("logger").error("Could not record the retention windows", {
        error: error instanceof Error ? error.message : String(error),
        ...((error as { logContext?: Record<string, unknown> })?.logContext ??
          {}),
      });
    } catch {
      // No logger registered: there is nowhere to say it.
    }
  }
}

/**
 * Run idempotent post-initialization tasks after services are registered.
 *
 * - Seeds built-in email templates (welcome, password-reset, email-verification, layout)
 * - Records when the site first started, once (`recordSiteFirstStarted`),
 *   its usage-data identity (`recordUsageIdentityAtStart`), and its
 *   environment and
 *   stamp (`decideSiteEnvironmentAtStart`)
 *
 * The user fields are not here: the start waits for them
 * (`provisionUserFieldsAtStart`), for the reason given there.
 *
 * Permission and role seeding is not here: the boot waits for it
 * (`seedPermissionsAndRolePresets`), because a role's permissions must not be
 * left half-written by an instance frozen after its first response.
 *
 * All operations are idempotent and safe to run on every startup.
 * Failures are caught and logged — they should never prevent Nextly from starting.
 */
export async function runPostInitTasks(): Promise<void> {
  // `next build` writes nothing, so the reconciliation and the repair below,
  // which write, wait for the first start after it. The warnings after them
  // only read, and run as at any start.
  const building = isNextBuildPhase();
  // Reconcile email templates with their owners: core's built-ins, each
  // running plugin's contributions, and what the site's code sets. Owned
  // templates follow their owner until the site overrides them, and an edit
  // made before ownership existed is kept as an override. Idempotent.
  // The ownership is this process's own, so the build configures it too; only
  // the reconciliation writes.
  try {
    const emailTemplateService = getService("emailTemplateService");
    emailTemplateService.configureOwnership(
      ownershipFromConfig(getService("config"))
    );
    if (!building) await emailTemplateService.ensureBuiltInTemplates();
  } catch {
    // Silently skip — email services may not be registered,
    // or the email_templates table may not exist yet (migrations not run)
  }

  // SQLite's timestamp repairs, once: see `repairSqliteTimestampsOnce`.
  await repairSqliteTimestampsOnce(building);

  // When the site first started: see `recordSiteFirstStartAtStart`.
  await recordSiteFirstStartAtStart(building);

  // Name each configured translated unique field whose per-language index is not there yet. The
  // boot never creates it, so until a migration or `db:sync` does, the rule is not enforced.
  // Development starts only: it reads each such companion table's indexes, and a production
  // start compares nothing with the live schema; there `nextly migrate:create` writes the index.
  if (process.env.NODE_ENV === "development") {
    try {
      const [
        { storedLocalizableEntities, warnAboutUnindexedTranslatedUnique },
        { configTheCodeOwnsIn },
      ] = await Promise.all([
        import("../domains/i18n/runtime/translated-unique-boot-check"),
        import("../di/load-dynamic-tables"),
      ]);
      const logger = getService("logger");
      const adapter = getService("adapter");
      await warnAboutUnindexedTranslatedUnique(
        adapter,
        // The configuration code still owns: a collection a demote handed to the Schema Builder is
        // judged as the Builder's stored entity below, by the Builder's column rules, and not by
        // its code entry, which the schema roads ignore (`configTheCodeOwns`).
        await configTheCodeOwnsIn(adapter, getService("config")),
        message => logger.warn(message),
        // The Schema Builder's entities too, which no configuration names.
        await storedLocalizableEntities({
          collections: getService("collectionRegistryService"),
          singles: getService("singleRegistryService"),
          fieldGroups: getService("fieldGroupRegistryService"),
        })
      );
    } catch {
      // Silently skip — the adapter may not be registered, or the tables may not exist yet. A
      // diagnostic must never be the reason a server fails to start.
    }
  }

  // Say which collections and Singles the code still groups with the deprecated
  // `admin.sidebarGroup`, and which set it to a different group than `admin.group`, once per
  // development start (`warnAboutContentMenuGroups` says nothing in any other).
  try {
    const settings = getService("generalSettingsService");
    const logger = getService("logger");
    await warnAboutContentMenuGroups(
      getService("config"),
      async () =>
        namedCustomGroups(
          settings.getCustomSidebarGroups(await settings.getSettings())
        ),
      message => logger.warn(message)
    );
  } catch {
    // Silently skip — the settings service may not be registered, or its table may not exist
    // yet. A diagnostic must never be the reason a server fails to start.
  }

  // Say so when a stored provider needs a package this install does not have.
  // Runs LAST, after plugin contributions have registered, because whether a
  // type is usable is a question only the fully seeded registry can answer.
  try {
    const providerService = getService("emailProviderService");
    const logger = getService("logger");

    await warnAboutUnusableProviders({
      listProviderTypes: async () =>
        (await providerService.listProviders()).map(provider => provider.type),
      isAvailable: type => {
        const registry = getEmailProviderRegistry();
        // An unregistered type is unusable too, and `get` throws on one rather
        // than returning nothing -- a stored provider whose plugin was removed
        // reaches exactly that branch. Asked before getting, so the answer is
        // "no" instead of an exception that loses every other provider's.
        if (!registry.has(type)) return false;
        return (
          registry.get(type).checkAvailability?.().status !== "needs-dependency"
        );
      },
      warn: message => logger.warn(message),
    });
  } catch {
    // Silently skip — the email services may not be registered, or the
    // providers table may not exist yet. A diagnostic must never be the
    // reason a server fails to start.
  }

  // Say so when queued email is more than 15 minutes past due: the jobs
  // trigger isn't running, and no retry will be made until it does. The check
  // itself never throws.
  try {
    await warnAboutLateQueuedEmail(getService("adapter"), getService("logger"));
  } catch {
    // The adapter or the logger is not registered; there is nothing to check.
  }

  // The super admins hear of schema changes applied to production's database
  // while this site was not running to journal them, such as a deploy's
  // `nextly migrate`. In the background, after the start: one stamp read on
  // any other database, one indexed journal read on production's. Not in
  // `next build`, which writes nothing.
  if (!building) {
    try {
      await catchUpSchemaChangeNotices("start");
    } catch {
      // It never throws; a failure is its own to log.
    }
    // The steps that need the seeded permissions, which the request path's
    // own boot runs too: see `runAfterSeedingTasks`.
    await runAfterSeedingTasks();
  }
}

/**
 * The start's steps that need the seeded permissions and roles, run by both
 * ways a site boots once its seeding is done: `getNextly`'s start, from
 * {@link runPostInitTasks}, and a request to the route handlers that
 * registers the services itself (`route-handler/auth-handler`), which never
 * runs the post-init tasks. One list, so a step added here reaches a site
 * however it booted. Each step is idempotent and never throws, so a process
 * that boots both ways changes nothing the second time; none runs in
 * `next build`, which writes nothing.
 *
 * - The super admins of an upgraded site hear, once, that system alerts now
 *   reach only the people given "Receive system alerts".
 */
export async function runAfterSeedingTasks(): Promise<void> {
  if (isNextBuildPhase()) return;
  try {
    await announceSystemAlertsMovedAtStart(getService("logger"));
  } catch {
    // The logger is not registered; the next start tries again.
  }
}
