/**
 * One registration, start to finish: the boot sequence `registerServices()`
 * runs for each attempt.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";

import {
  edgeProxyWarning,
  unkeyedStrategyWarnings,
} from "../../auth/handlers/proxy-posture";
import { issueSetupTokenAtBoot } from "../../auth/setup-token/setup-gate";
import { recordAIQuietPlugins } from "../../domains/ai/ai-switch";
import type { LanguageRegistry } from "../../domains/i18n/language-registry";
import {
  perLanguageStorageEnabled,
  warnPerLanguageStorageSetting,
} from "../../domains/i18n/per-language-storage";
import { LanguageSettingsService } from "../../domains/i18n/services/language-settings-service";
import { coreRateLimitStoreFor } from "../../domains/limits/core-limit-store";
import type { LimitStore } from "../../domains/limits/limit-store";
import { limitsInMemoryWarning } from "../../domains/limits/limits-in-memory-warning";
import { selectLimitStore } from "../../domains/limits/select-limit-store";
import { publishJsonMediaReferences } from "../../domains/media/usage/json-media-references";
import { pluginSettingsSecrets } from "../../domains/plugins/settings-service";
import { startAddressPhase } from "../../domains/public-addresses/address-phase";
import type { ConsentRefusal } from "../../domains/schema/ownership/schema-version-check";
import { followRegisteredWorkflows } from "../../domains/workflows/follow-registered";
import { workflowSeededPermissions } from "../../domains/workflows/permissions";
import { workflowFollowHeldBack } from "../../domains/workflows/registry";
import { recheckReleasesInWorkflowScopes } from "../../domains/workflows/release-recheck-signal";
import {
  getHookRegistry,
  setActiveHookRegistry,
} from "../../hooks/hook-registry";
import { bootApplyEnabled, readStartFingerprints } from "../../init/boot-apply";
import { languageRegistryFor } from "../../init/code-rule-context";
import { recordNewDatabaseAtStart } from "../../init/new-database-at-start";
import { startCompanionReadinessWarmUp } from "../../init/warm-companion-readiness";
import { env } from "../../lib/env";
import type { RateLimitStore } from "../../middleware/rate-limit";
import { maskingServiceLogger } from "../../observability/mask-emails";
import { recordStartedAITasks } from "../../plugins/ai-tasks/registry";
import { recordCapabilityProviders } from "../../plugins/capabilities";
import { setInitializedPlugins } from "../../plugins/initialized-plugins";
import { warnHyphenatedActions } from "../../plugins/permissions/action-hyphen-check";
import { collectCustomPermissions } from "../../plugins/permissions/collect-permissions";
import type { PluginGrants } from "../../plugins/plugin-consent";
import { publishPluginDependencies } from "../../plugins/plugin-dependencies";
import { leftAloneWarnings } from "../../plugins/schema/apply-contributions";
import { setBootedConfig } from "../../route-handler/handler-config";
import { publishFillWaitMs } from "../../runtime/cache/use-cache-handler";
import { setMigrationLogRoot } from "../../runtime/notifications/production";
import { consoleLogger } from "../../services/shared";
import type { Logger } from "../../services/shared";
import {
  isProductionRuntime,
  showBuilderProductionNotice,
} from "../../shared/builder-refusal";
import { loadBlocksEngineWhereRequireCannot } from "../../shared/lib/blocks-engine-on-demand";
import type { DatabaseInstance } from "../../types/database-operations";
import { container } from "../container";
import { withDevelopmentStartSchemaLock } from "../development-start-schema-lock";
import { registerConfigTablesQuietly } from "../register-config-tables";
import {
  followsWorkflowsAtStart,
  migrateAtStart,
  publishRegistrationMode,
  publishStartPurpose,
  stepsUnlessPlanOnly,
  unlessPlanOnly,
} from "../registration-mode";
import {
  resetWidgetRegistries,
  type RegistrationContext,
} from "../registrations";
import { languageChangeContentCache } from "../registrations/language-change-content-cache";
// Looking a service up needs only the container, so it lives apart from
// this file and its every registration.
import { announceServicesRegistered, getService } from "../service-access";
import {
  beginStartReads,
  endStartReads,
  runStartStepsTogether,
} from "../start-reads";

import {
  logRegisteredPlugins,
  resolveBootConfig,
  validateBootContributions,
} from "./boot-config";
import { bindDirectApi, registerGlobalHooks } from "./boot-hooks";
import { registerBootMediaStorage } from "./boot-media";
import {
  assertBootPluginInstallStates,
  assertBootPluginSchemaVersions,
  assertBootRelationsResolve,
  checkForeignKeysToCodeFirstTables,
  ledgerPublicationOf,
  prepareExtensionTablesForInit,
  publishLedgerIfAt,
  recordBootParticipation,
  refuseMixedStorageInConfig,
  refuseOlderCodesStillStored,
  refuseUnmigratedDatabaseInBuildPhase,
  registerMigrationJournal,
  reportStartSchemaVersion,
  resealKeysUnderCurrentSecret,
  runBootMigrations,
  withStartRegistrationsSetAside,
} from "./boot-migrations";
import {
  createSchemaRegistry,
  initializeSchemaRegistry,
  installConfigFieldFunctions,
  databaseEmptyAtStart,
  newSiteNamingAtStart,
  prepareBootSchema,
  refuseDatabaseNotSetUp,
  resolveAdapter,
  startStructureOf,
} from "./boot-schema";
import { judgeWorkflows, reconcileBuilderTargets } from "./builder-targets";
import {
  publishDeclaredCodeFirstEntities,
  reportStartRowsBehindBuild,
  syncCodeFirstEntities,
} from "./code-first-sync";
import { registerDomainServices } from "./domain-services";
import { initializePlugins, readyLaterFor } from "./plugin-init";
import {
  publishStoredRecordingPolicies,
  publishWebhookRecordingPolicies,
} from "./recording-policies";
import { globalForReg } from "./registry-state";
import type {
  NextlyServiceConfig,
  RegisterServicesOptions,
} from "./service-config";

/** The registration itself; see `registerServices` for what surrounds it. */
export async function registerServicesOnce(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): Promise<void> {
  // Where this Node can't `require` an ES module, the blocks engine core loads
  // on demand can only come through `import()`: loaded first, before any
  // service can ask for it. Elsewhere this loads nothing.
  await loadBlocksEngineWhereRequireCannot();
  const {
    transformedConfig,
    transformedPlugins,
    deferredExtends,
    pluginGrants,
    leftAlone,
    aiLock,
    aiQuiet,
  } = await resolveBootConfig(config);
  const {
    unresolvedRelations,
    unresolvedPermissions,
    pluginBootContributions,
  } = validateBootContributions(transformedConfig, transformedPlugins, config);
  // Before any plugin context exists to read them: the dependencies `ctx.db`
  // grants table access by are the ones this boot's plugins declare.
  publishPluginDependencies(transformedPlugins);
  // The media each collection's and Single's own `json` fields declare they
  // name by id: functions, which the registry keeps no copy of, so the usage
  // record reads them from this boot's configuration, a plugin's included.
  publishJsonMediaReferences(transformedConfig);

  const {
    adapter: providedAdapter,
    databasePool,
    storagePlugins,
    imageProcessor,
    logger,
    hookRegistry: providedHookRegistry,
    basePath,
    schemasDir,
    migrationsDir,
    passwordHasher,
  } = transformedConfig;

  // Default to the global hook registry when the boot path didn't supply one.
  // Both production boot paths (init.ts instrumentation + auth-handler.ts
  // request-path) omit `hookRegistry`; only the `createTestNextly` harness
  // passed it. Without a real registry the collection services' hook execution
  // resolves to a stub, so `ctx.services.collections` reads (used by plugin
  // routes — e.g. the redirects lookup + SEO sitemap) throw
  // "executeBeforeOperation is not a function" in production. Defaulting here
  // also ensures sanitization + activity-log "*" hooks register on every boot.
  const hookRegistry = providedHookRegistry ?? getHookRegistry();
  // Remembered so anything that later clears or replaces these registrations --
  // shutdown, and the config reload -- reaches the instance they went into
  // rather than whichever one happens to be global at the time.
  setActiveHookRegistry(hookRegistry);
  // Core's public-address question joins this registry while any plugin
  // keeps an address record (`ctx.publicAddresses.participate`).
  startAddressPhase(hookRegistry);

  // Masked once here, whatever logger the app supplied: every service is
  // handed this one, so no line it writes carries a full email address
  // outside development and test, the app's own logger included.
  const resolvedLogger = maskingServiceLogger(logger ?? consoleLogger);
  const resolvedBasePath = basePath ?? process.cwd();
  // The migration log is kept below the same root as every other generated
  // file: the working directory in an app, a folder of its own for each
  // test harness instance.
  setMigrationLogRoot(resolvedBasePath);

  logRegisteredPlugins(transformedConfig, resolvedLogger);
  for (const warning of leftAloneWarnings(leftAlone)) {
    resolvedLogger.warn?.(warning);
  }

  // Said once per boot, whatever plugins are present: an app on an edge that
  // reports the client, with security.trustProxy unset, rate-limits sign-in
  // without client addresses and nothing else would tell its operator.
  const edgeWarning = edgeProxyWarning(transformedConfig);
  if (edgeWarning) resolvedLogger.warn?.(edgeWarning);
  // Likewise a production start whose limits count in one process's memory:
  // each instance would count a budget of its own, and nothing at the limit
  // can tell whether the site runs one.
  const memoryWarning = limitsInMemoryWarning(
    transformedConfig,
    process.env.NODE_ENV === "production"
  );
  if (memoryWarning) resolvedLogger.warn?.(memoryWarning);
  // Likewise a production start whose config turns the schema builder on,
  // which has no effect there: the operator is told once, at start, rather
  // than finding out from a refused save.
  const builderNotice = showBuilderProductionNotice(
    transformedConfig,
    isProductionRuntime()
  );
  if (builderNotice) resolvedLogger.warn?.(builderNotice);
  // Likewise each configured auth strategy the sign-in limiter cannot ask
  // which account a request names: its sign-ins are limited by email instead.
  for (const warning of unkeyedStrategyWarnings(transformedConfig)) {
    resolvedLogger.warn?.(warning);
  }

  const structure = startStructureOf(config, options);
  // Published before any plugin context is made, so each reads the mode it started in, and
  // what it started for.
  publishRegistrationMode(structure.planOnly ? "plan-only" : "full");
  publishStartPurpose(
    options.forPluginHooks === true
      ? "plugin-hooks"
      : isNextBuildPhase()
        ? "build"
        : "serve"
  );

  // ----------------------------------------
  // Layer 1: Create and Connect Adapter
  // ----------------------------------------
  // The RAW configured value goes to the adapter, which validates it itself
  // at the point of interpolation and is the only dialect that reads it.
  const adapter = await resolveAdapter(
    providedAdapter,
    resolvedLogger,
    transformedConfig.db?.postgres?.schema,
    {
      createsSchema: structure.mayDefine,
      ...(databasePool === undefined ? {} : { pool: databasePool }),
      // Checked by `resolveAdapter`, and applied by the MySQL adapter it
      // builds from the environment.
      mysqlTransactionIsolation:
        transformedConfig.db?.mysql?.transactionIsolation,
    }
  );

  // ----------------------------------------
  // Layer 2: Register Infrastructure
  // ----------------------------------------

  // Extract the adapter's drizzle instance to share with legacy services.
  // This avoids creating a SECOND connection pool via drizzle.ts, which
  // can exhaust cloud database connection limits (e.g., Neon pooler).
  const adapterDrizzleDb = adapter.getDrizzle<DatabaseInstance>();

  container.registerSingleton<DrizzleAdapter>("adapter", () => adapter);
  // Against a database with no Nextly tables, a production start that does
  // not migrate itself refuses, naming `nextly migrate`, before anything else
  // reads a table it would not find. After the registration above, so a
  // refusal releases the adapter. A start with migrations at start asks after
  // them instead, below: they set such a database up.
  await refuseDatabaseNotSetUp(
    adapter,
    structure,
    "before migrations at start"
  );
  // The cache handlers read expiries from this adapter's ledger, and writes
  // made outside a request record theirs into it, for every instance. A
  // stored page is served only once it is published, so it is published as
  // soon as nothing this start does can expire a tag first: here, where the
  // app does not opt into migrations at start, and after them where it does,
  // below. The steps between change no content, and each of their round trips
  // held the admin page's first byte.
  const ledgerAt = ledgerPublicationOf(structure, config);
  // The site's bound on how long a `use cache` read waits for another
  // request's fill, always overwritten, so a registration whose config
  // omits it returns to the default rather than keeping the previous one's.
  publishFillWaitMs(config.cache?.fillWaitMs);
  publishLedgerIfAt("before the schema reads", ledgerAt, adapter);
  await refuseUnmigratedDatabaseInBuildPhase(adapter);

  // Whether the database holds no Nextly table, asked once, before anything reads or writes it,
  // and only of a start that may set a database up: every check below that means nothing on a
  // database this start sets up is handed this answer rather than finding out by failing
  // (`init/new-database-at-start`). Undefined where the probe could not be made.
  const emptyAtStart = structure.mayDefine
    ? await databaseEmptyAtStart(adapter)
    : false;
  // The names an empty database starts its field groups on, one value for the compile below and
  // the setup: its history's (`new-database-naming`). Asked here, where a history whose names
  // cannot be told refuses the start before anything is set up, and only of a start that may set
  // a database up.
  const newSiteFieldGroupNaming = structure.mayDefine
    ? await newSiteNamingAtStart(
        emptyAtStart,
        resolvedBasePath,
        transformedConfig
      )
    : undefined;
  const bootSchema = await prepareBootSchema(
    adapter,
    transformedConfig,
    transformedPlugins,
    resolvedLogger,
    newSiteFieldGroupNaming
  );

  let bootExtensionSchema = bootSchema.schema;

  // Before the migrations and the hold below, and touching no database: the
  // schema lock writes its rows through the table resolver this sets.
  const staticRegistry = await createSchemaRegistry(adapter);

  // Before any step that writes to the database or the registry, the
  // migrations at start included: they would otherwise apply a refused
  // plugin's modules, and the Builder reconcile and the code-first sync below
  // would add its fields and tables before the refusal. Here where no
  // development hold is taken, which is wherever the migrations at start can
  // run; inside that hold otherwise, below, so a development start judges the
  // plugins after any install or uninstall holding the lock has finished.
  await assertBootPluginInstallStates(
    transformedConfig,
    adapter,
    adapterDrizzleDb,
    resolvedLogger,
    bootExtensionSchema,
    "before the hold",
    structure.takesHold
  );

  // Migrations at start, where the app turns them on: `nextly migrate` run by
  // the start, under the one schema lock, before anything of the registry is
  // read. It sets an empty database up as the command does and applies what is
  // pending, so the rest of the start reads what it wrote, as a start after
  // `nextly migrate` does, and writes no bookkeeping or schema itself.
  // The data-loss consent's refusal of those migrations, where it refused
  // them: the start serves through it, and a plugin it leaves behind is
  // refused below (`assertBootPluginSchemaVersions`), naming the consent.
  let consentRefusal: ConsentRefusal | undefined;
  // A plan-only start migrates nothing, whatever the setting.
  const migratedAtBoot = await migrateAtStart(structure, () =>
    withStartRegistrationsSetAside(
      async () =>
        await runBootMigrations(config, transformedConfig, deferredExtends, {
          adapter,
          logger: resolvedLogger,
          onDataLossRefusal: refusal => {
            consentRefusal = refusal;
          },
        })
    )
  );
  // After the migrations at start where they run, which record their
  // expiries through the ledger they lend themselves, on their own
  // transaction, as `nextly migrate` does.
  publishLedgerIfAt("after migrations at start", ledgerAt, adapter);

  // A run that failed before it set the database up leaves it as it was.
  await refuseDatabaseNotSetUp(adapter, structure, "after migrations at start");

  // A database this start sets up itself: one that held no table when it began, and that no
  // migrations at start set up instead (a run that did leaves a migration history, which the
  // checks below then read as on any database). Recorded for the development start's schema
  // apply, which runs after this returns and forgets it, so only for a start: a command's
  // registration runs no such apply, and would leave the record behind it.
  const newDatabase = emptyAtStart === true && !migratedAtBoot;
  recordNewDatabaseAtStart(adapter, newDatabase && options.start === true);

  // A production start reads the catalog and the Schema Builder registries
  // once, together, and every step below that asks is answered from that
  // reading (`di/start-reads`): its waits on the database stay few and do not
  // grow with the number of entities. Closed before anything changes either.
  // The stored schema version, read before anything of the registry is: the
  // start's definitions are recorded as loaded at it (`definitionsLoaded`),
  // and a label read after the rows it labels could name a change those rows
  // do not hold. A change landing after it is still seen as a move by the
  // first follow. Both after the migrations at start, which change them.
  const { versionBeforeLoading, definitionsLoaded } = await import(
    "../../route-handler/schema-version"
  );
  // On a new database there is no version to read: its table is created by this start's setup,
  // below, so the read is not made, rather than made and reported as a failure.
  const definitionsVersion = await versionBeforeLoading(adapter, {
    newDatabase,
  });
  if (structure.productionStart) beginStartReads(adapter);

  // Empty the `globalThis`-pinned widget registries before anything registers
  // into them, so a dev-server hot reload re-registering the same ids never
  // collides with itself while a genuine duplicate within one boot still
  // fails loudly. This is the one place both of Nextly's boot paths funnel
  // through, so it is the one place the reset needs wiring. It runs before the
  // schema hold below: it touches no database, so a start that stops at the
  // lock has still cleared the previous boot's widgets.
  //
  // Deliberately a reset and nothing more. Collection sources are DERIVED from
  // the collection registry, which is registered in Layer 3 and populated by
  // Layer 4's sync -- both after this point -- and which keeps changing
  // afterwards as the Schema Builder creates collections in a running process.
  // `domains/widgets/collection-sources.ts` reads it where the answer is
  // needed. Building them from `transformedConfig.collections` here was the
  // defect: a Builder-authored collection has no config entry at all, so one
  // of the framework's two schema modes had no queryable source.
  resetWidgetRegistries(
    transformedConfig.plugins ?? [],
    transformedConfig.admin?.dashboard,
    transformedConfig.collections
  );

  // Every schema write a development start makes runs inside one hold of the
  // schema lock, waiting for a migration or sync another process is running:
  // the registry's initialisation, which creates the core schema on a new
  // database and a translated entity's missing translation table; the Builder
  // reconcile and the code-first sync, which write registry rows and storage;
  // and the extension tables' preparation. One hold from the first of them to
  // the last, so no other process changes the schema between two of them; the
  // first start's own lock, taken inside it, runs in this claim. Production
  // reaches its schema through migrations and takes no lock here.
  const schemaRegistry = await withDevelopmentStartSchemaLock(
    adapter,
    resolvedLogger,
    async () => {
      // Before anything below reads it: a Schema Builder save the hold waited
      // for may have changed the records the schema hooks were compiled by.
      bootExtensionSchema = await bootSchema.now();
      const completeness = { complete: true };
      const registry = await initializeSchemaRegistry(
        adapter,
        staticRegistry,
        bootExtensionSchema,
        transformedConfig,
        // A production start registers a translated entity without the
        // translation table no migration made; the migrations at start, which
        // ran before this, make it as `nextly migrate` does.
        {
          createMissingCompanions: !structure.productionStart,
          completeness,
          // Only where the development schema apply follows: never for a
          // command, which runs in development mode against a live database too.
          updateCoreTables:
            options.start === true && !structure.planOnly && bootApplyEnabled(),
          // The names the compile above read a new database's groups on.
          ...(newSiteFieldGroupNaming === undefined
            ? {}
            : { newSiteFieldGroupNaming }),
        }
      );

      // Publish the webhook recording policy from the config INDEPENDENTLY of the
      // schema registry. `registerConfigTablesInResolver` (below) only runs when the
      // registry initialized, but the recording opt-out must hold even in the
      // executeQuery fallback path taken when it does not — otherwise a
      // `webhooks: false` collection (e.g. form submissions) would silently record
      // PII-bearing events despite the opt-out.
      publishWebhookRecordingPolicies(transformedConfig);

      // Inside the hold, before the Builder reconcile and the code-first sync
      // below, which would otherwise add a refused plugin's fields and tables
      // before the refusal; outside it, above, before the migrations at start.
      await assertBootPluginInstallStates(
        transformedConfig,
        adapter,
        adapterDrizzleDb,
        resolvedLogger,
        bootExtensionSchema,
        "inside the hold",
        structure.takesHold
      );

      await publishStoredRecordingPolicies(adapter, transformedConfig);

      const overrides = { differed: false };
      await registerConfigTablesQuietly(
        registry,
        transformedConfig,
        adapter,
        resolvedLogger,
        overrides
      );
      // Recorded once the start's definitions are final, at the version read
      // before the start read any of them, so the first follow does not load
      // them all again: only for a load that registered every definition, and
      // only where the configuration replaced no registry-backed table with
      // other columns (an older build than the one that migrated the
      // registry, say). Otherwise the first follow loads them again from the
      // registry, as before.
      definitionsLoaded(
        adapter,
        definitionsVersion,
        registry !== undefined && completeness.complete && !overrides.differed
      );

      installConfigFieldFunctions(transformedConfig);

      // F8 PR 3: SchemaChangeService + DrizzlePushService DI registration
      // removed. The legacy preview path now uses pipeline/preview.ts +
      // legacy-preview/translate.ts (no DI lookup); the apply path uses
      // applyDesiredSchema (already DI-wired). bumpSchemaVersion is now
      // called directly from the dispatcher's apply handler after a
      // successful pipeline apply (was previously wired via
      // SchemaChangeService.setOnApplySuccess). PR 4 deleted the legacy
      // service classes themselves.

      // F8 PR 5: MigrationJournal — records every pipeline apply
      // (success/failure/abort) into nextly_migration_journal. Construction
      // is dialect-aware: the same DB instance + dialect the adapter wraps.
      await registerMigrationJournal(adapter, resolvedLogger);

      container.registerSingleton<Logger>("logger", () => resolvedLogger);
      container.registerSingleton<NextlyServiceConfig>(
        "config",
        () => transformedConfig
      );
      // Where limits on the limit store contract count: memory by default, the
      // database, or an app's own store, as `rateLimit.store` selects. Built on
      // first use; what it runs on its own stops when the services are released.
      container.registerSingleton<LimitStore>("limitStore", () => {
        const selected = selectLimitStore(
          transformedConfig.rateLimit?.limitStore ?? "memory",
          {
            adapter,
            secret: env.NEXTLY_SECRET,
            maxEntries: transformedConfig.rateLimit?.maxEntries,
            timeoutMs: transformedConfig.rateLimit?.storeTimeoutMs,
            sweep: transformedConfig.rateLimit?.sweep,
          }
        );
        globalForReg.__nextly_closeLimitStore = selected.close;
        return selected.store;
      });
      // Where core's own limits count. An app's store of the older contract keeps
      // serving them, as it did before the limit store existed; without one they
      // count in the selected store, so on the database store every instance
      // counts one budget.
      container.registerSingleton<RateLimitStore>("coreRateLimitStore", () =>
        coreRateLimitStoreFor(
          transformedConfig.rateLimit?.store,
          () => container.get<LimitStore>("limitStore"),
          env.NEXTLY_SECRET,
          transformedConfig.rateLimit?.storeTimeoutMs
        )
      );
      // Beside the config rather than in it: what the boot granted, decided once
      // when the plugin list was resolved. The auth router builds its plugin
      // contexts from this entry, as `initializePlugins` does from the same value.
      container.registerSingleton<PluginGrants>(
        "pluginGrants",
        () => pluginGrants
      );

      const { mediaStorage, storage } = registerBootMediaStorage(
        storagePlugins,
        resolvedLogger,
        resolvedBasePath,
        transformedConfig.collections ?? []
      );

      // Before any schema work, a database laid out for the other choice of the setting is refused:
      // with it on, the push that follows would plan to drop translatable columns a database laid
      // out before the setting still holds on its main tables; with it off, reads would ask main
      // tables for columns the setting kept per language.
      // At a development start, what the last one recorded of each entity's declaration, read once
      // before any per-entity work, so the reads below can skip what has not changed.
      await readStartFingerprints(
        adapter,
        resolvedLogger,
        transformedConfig,
        bootExtensionSchema?.fingerprint ?? null
      );
      await refuseMixedStorageInConfig(
        adapter,
        transformedConfig,
        // The layout this installation keeps, which no configuration chooses any longer.
        perLanguageStorageEnabled()
      );
      // Every installation keeps its translatable fields per language: the setting no longer
      // chooses a layout, and a site that still sets it is told so.
      warnPerLanguageStorageSetting(
        transformedConfig.perLanguageStorage,
        message => resolvedLogger.warn?.(message)
      );
      // A configured code written the earlier way (`pt_BR`) is read in standard form (`pt-BR`):
      // the start says so, and refuses while rows are still stored under the older spelling.
      await refuseOlderCodesStillStored(
        adapter,
        transformedConfig,
        resolvedLogger
      );

      // ----------------------------------------
      // Layer 3: Domain Service Registrations
      // ----------------------------------------
      const ctx: RegistrationContext = {
        adapter,
        adapterDrizzleDb,
        logger: resolvedLogger,
        config: transformedConfig,
        basePath: resolvedBasePath,
        // The construction a command builds for its rules too (`withRuleContextOf`).
        languages: languageRegistryFor(adapter, transformedConfig),
        schemasDir,
        migrationsDir,
        deferredExtends,
        storage,
        mediaStorage,
        imageProcessor,
        hookRegistry,
        passwordHasher,
      };

      // Reachable by name for the request path, which refreshes it, and for code that asks which
      // languages the site has without a service of its own.
      container.registerSingleton<LanguageRegistry>(
        "languageRegistry",
        () => ctx.languages
      );
      container.registerSingleton<LanguageSettingsService>(
        "languageSettingsService",
        // With the content cache, so a committed change also flushes the cached content reads that
        // were resolved in the previous default language.
        () =>
          new LanguageSettingsService(
            adapter,
            ctx.languages,
            ctx.logger,
            languageChangeContentCache()
          )
      );

      registerDomainServices(ctx);

      // After the services are registered, so the workflows can be judged from
      // inside the reconcile: on the definitions it is about to write, before it
      // writes them, and before the code-first syncs below.
      const judgement = await reconcileBuilderTargets({
        adapter,
        logger: resolvedLogger,
        schemaRegistry: registry,
        transformedConfig,
        transformedPlugins,
        deferredExtends,
        unresolvedRelations,
        unresolvedPermissions,
        beforeWrites: (changedComponents, builder) =>
          judgeWorkflows(
            transformedConfig,
            changedComponents,
            builder,
            resolvedLogger
          ),
        // A production start adds no plugin field to a Builder entity, neither
        // its column nor its registry row: the entity is served as migrated.
        materialize: !structure.productionStart,
        // A development start's own reload warns from the definition file, so
        // the start speaks at once only where that reload is not to come.
        ...(options.start === true && {
          warnOfBuilderProblems: bootApplyEnabled()
            ? ("unless-reloaded" as const)
            : ("now" as const),
        }),
      });

      // The workflows registered, with the Builder entities that fell back to none.
      const workflows = judgement.registered;

      // A permission no check by its slug can ask for is told whoever declares it. Here, as the
      // ones an attached workflow seeds are left out, and only now is each attachment known, a
      // Schema Builder entity's included.
      warnHyphenatedActions(
        collectCustomPermissions(transformedConfig, transformedPlugins),
        workflowSeededPermissions([...workflows.values()]),
        resolvedLogger
      );

      // A production start writes no registry row, no permission and no
      // migration status: it serves the registry `nextly migrate` wrote, and
      // only publishes what the configuration declares in this process.
      if (structure.productionStart) {
        await publishDeclaredCodeFirstEntities(transformedConfig, judgement);
        // Rows behind the build, named from the rows the start already read.
        await reportStartRowsBehindBuild(transformedConfig, resolvedLogger);
      } else {
        await syncCodeFirstEntities(
          adapter,
          resolvedLogger,
          transformedConfig,
          judgement
        );
      }

      // After the boot migrations, which store a new version where they run:
      // the database's schema version against the build's, read once.
      await reportStartSchemaVersion(adapter, adapterDrizzleDb, resolvedLogger);

      // A development start brings review state into line with the workflows it registered, and
      // so does a production start that applied its own migrations, as `nextly migrate` would
      // have. Any other production start reads nothing of the schema, so there `nextly migrate`,
      // the deploy step, does this instead (`followWorkflowsAfterMigrate`).
      if (followsWorkflowsAtStart(structure, migratedAtBoot)) {
        // Review state follows the workflows this boot registered, then approvals given under an
        // earlier definition are withdrawn (`followRegisteredWorkflows`). Not where a Builder
        // registry could not be read: the entities it holds are unknown, and following would remove
        // their review state as though their workflows had been taken away.
        if (workflowFollowHeldBack(judgement)) {
          resolvedLogger.warn?.(
            `Review state was not brought into line with the workflows at this start: ${(judgement.builderRowsUnread ?? []).join(", ")} could not be read. The next start, or \`nextly migrate\`, does it.`
          );
        } else {
          await followRegisteredWorkflows(adapter, workflows.values());
        }
      }

      // The stored language list is read before any plugin starts and before registration publishes:
      // until its first read the registry knows no stored languages, and a plugin's `init` writing
      // through the services, or a request served in that gap, would read a site with languages as
      // one without, sending translated values to the main table. After the boot migrations, so the
      // table exists; a read that fails for any other reason fails the boot.
      // Read together with the plugins' recorded schema versions: neither needs the other.
      await runStartStepsTogether(adapter.getCapabilities().dialect, [
        () => ctx.languages.refresh({ force: true }),
        async () => {
          await assertBootPluginSchemaVersions(
            transformedConfig,
            adapter,
            adapterDrizzleDb,
            resolvedLogger,
            consentRefusal,
            newDatabase
          );
        },
      ]);

      await prepareExtensionTablesForInit(
        adapter,
        resolvedLogger,
        bootExtensionSchema,
        structure
      );

      return registry;
    },
    // A plan-only start holds no lock: it writes no schema.
    structure.takesHold
  );

  await checkForeignKeysToCodeFirstTables(adapter, bootExtensionSchema);

  assertBootRelationsResolve(schemaRegistry, resolvedLogger);

  // The meta rows, read once for the keys' reseal and the setup token, which
  // each ask of their own rows.
  const metaService = getService("metaService");
  let metaRows: Promise<Record<string, unknown>> | undefined;
  const storedMeta = () => (metaRows ??= metaService.getAll());
  // A plan-only start reseals nothing and issues no token.
  await runStartStepsTogether(
    adapter.getCapabilities().dialect,
    stepsUnlessPlanOnly(structure, [
      // Before any plugin starts, as stored plugin secrets are.
      () =>
        resealKeysUnderCurrentSecret(
          adapter,
          pluginSettingsSecrets(env),
          storedMeta
        ),
      // In production, until the install has an administrator, setup needs a
      // token: this output says how to get one, and never holds one.
      async () => {
        if (env.NODE_ENV !== "production") return;
        const { superAdminRoleHeld } = await import(
          "../../domains/users/services/last-super-admin"
        );
        const { getDialectTables } = await import("../../database/index");
        const { SETUP_TOKEN_META_KEY } = await import(
          "../../auth/setup-token/setup-token"
        );
        await issueSetupTokenAtBoot({
          meta: metaService,
          hasAdministrator: () =>
            superAdminRoleHeld(adapter.getDrizzle(), getDialectTables()),
          tokenStored: async () => SETUP_TOKEN_META_KEY in (await storedMeta()),
          logger: resolvedLogger,
        });
      },
    ])
  );

  // ----------------------------------------
  // Layer 7: Initialize Plugins
  // ----------------------------------------
  // Stash the resolved plugins + their contexts so shutdownServices can run
  // destroy() in reverse order (D4).
  // Recorded at the call site rather than inside `initializePlugins`, which
  // returns early when the config declares no plugins -- a record written after
  // that return is skipped exactly when the answer is "none", leaving the
  // previous registration's names in place for a reload to believe.
  // A lifecycle command's boot initialises only its target: see
  // `pluginsToInitialize`. Every other boot initialises every configured plugin.
  // What the start read of the registries and the catalogue, kept for the
  // requests after it, under the count it read before those reads began, so
  // none of them reads it again (`init/keep-start-reads`).
  if (structure.productionStart) {
    const { keepStartReads } = await import("../../init/keep-start-reads");
    await keepStartReads(adapter, definitionsVersion.seq);
  }
  // Plugins' own start-up code may change what the start read.
  endStartReads();
  const { pluginsToInitialize } = await import(
    "../../domains/schema/ownership/plugin-lifecycle-state"
  );
  globalForReg.__nextly_pluginTeardown = await initializePlugins(
    {
      ...transformedConfig,
      plugins:
        options.startPlugins === false
          ? []
          : pluginsToInitialize(transformedConfig.plugins ?? []),
    },
    pluginGrants,
    pluginBootContributions,
    adapterDrizzleDb,
    adapter.getCapabilities().dialect,
    resolvedLogger,
    hookRegistry,
    readyLaterFor(config, options)
  );
  setInitializedPlugins(
    globalForReg.__nextly_pluginTeardown.map(entry => entry.plugin.name)
  );
  // Which plugins take part in keeping public addresses unique, against the
  // set the last start ran with; a plan-only start records nothing.
  await unlessPlanOnly(structure, () =>
    recordBootParticipation(adapter, metaService, storedMeta, resolvedLogger)
  );
  // Which of the started plugins provides each capability, for code that asks
  // a provider at request time: the route helpers ask the page-metadata
  // provider for every page's head. From the same list, so a plugin that never
  // ran its `init` is never the one asked.
  // The AI lock is recorded at the same point, once, from the sources the
  // start copied before any `setup` ran, so no `setup` or `init` that changed
  // `NEXTLY_AI` or the config's `ai` since can lift it.
  recordCapabilityProviders(
    globalForReg.__nextly_pluginTeardown.map(entry => entry.plugin),
    { ai: transformedConfig.ai, aiLock }
  );
  // Beside the lock, the plugins this start kept quiet for it, so the AI
  // status names them for the rest of the boot without judging them again.
  recordAIQuietPlugins(aiQuiet);
  // The AI tasks the same started plugins declare, recorded for the AI
  // contract from what the start checked before any database work: a plugin
  // that did not start declares none, and nothing its `init` changed since is
  // read again.
  recordStartedAITasks(
    pluginBootContributions.aiTasks,
    globalForReg.__nextly_pluginTeardown.map(entry => entry.plugin.name)
  );

  // ----------------------------------------
  // Layer 8: Register Global Sanitization + Activity Log Hooks
  // ----------------------------------------
  if (hookRegistry) {
    registerGlobalHooks(
      hookRegistry,
      transformedConfig,
      transformedPlugins,
      resolvedLogger
    );
  }

  // now Payload-style: an auth-gated POST route in the project's app
  // (templates/blog/src/app/admin/api/seed/route.ts) imports the seed
  // function directly and runs it on user action. This eliminates an
  // ordering-fragile pre-init pathway that silently failed if the
  // cached singleton was bootstrapped before the boot-time seed
  // attempted to run. System bootstrap (permissions table) still
  // happens automatically — see permission-seed-service.

  bindDirectApi();

  // No boot-migrations gate is opened here. Migrations ran at Layer 6.5,
  // before this flag, and `runProdMigrationsIfEnabled` opens and settles the
  // gate itself — so by the time registration publishes, the gate is either
  // settled or refused, never pending.

  globalForReg.__nextly_isRegistered = true;
  // Work a plugin started during the boot without awaiting it (an address
  // catch-up, say) waits for this moment rather than failing before it.
  announceServicesRegistered();

  // Re-point the handler store at the TRANSFORMED plugin list, and only now.
  //
  // `createDynamicHandlers` stores the raw config when the route module is
  // imported, which is the earliest the config exists but is before any `setup`
  // transformer has run — so the public admin-meta endpoint, which reads that
  // store without initializing services, was describing plugins as their author
  // declared them rather than as they boot. A plugin a transformer enables was
  // reported disabled while its routes were mounted.
  //
  // AFTER the registered flag, not beside the transform that produced the list,
  // because this metadata claims a runtime that only exists once registration
  // has succeeded. Published early, a failure in adapter connection, schema
  // synchronisation or plugin init would leave the endpoint reporting routes as
  // active for a boot that never mounted them — and admin-meta deliberately
  // bypasses service initialisation, so nothing downstream would correct it.
  //
  // Unconditional: a config whose transformers removed every plugin must clear
  // the store rather than leave the author's raw list standing there.
  // The WHOLE transformed config, not a hand-picked field list. A `setup`
  // transformer may add a top-level collection or single as well as change the
  // plugin list, and the permission fold decides whether a `publish`
  // declaration names an entity — so anything left out here silently leaves the
  // endpoint folding against the raw route config for that field.
  setBootedConfig(transformedConfig);

  // Every translated entity's translation table resolved in the background, so
  // a write inside a caller's own transaction finds the verdict it can only
  // read (see `init/warm-companion-readiness`). Not awaited: a cold start does
  // not wait for one probe per translated entity. The services' teardown stops
  // it, and waits for a read under way, before the connection closes.
  startCompanionReadinessWarmUp({
    adapter,
    registries: {
      collections: getService("collectionRegistryService"),
      singles: getService("singleRegistryService"),
      fieldGroups: getService("fieldGroupRegistryService"),
    },
    logger: resolvedLogger,
  });

  // Every scheduled release holding a document of a collection or Single with a workflow attached
  // is checked again now that review state follows this boot's workflows: approvals a change of
  // definition withdrew, here or in `nextly migrate`, and a workflow attached for the first time,
  // leave nothing else to signal from. Last, once the services are registered and the boot is
  // published, as the checks resolve them; a stop it cannot make is logged, never failing the boot.
  // A plan-only start stops no release.
  await unlessPlanOnly(structure, () => recheckReleasesInWorkflowScopes());
}
