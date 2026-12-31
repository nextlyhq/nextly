/**
 * Initializing plugins at boot, in passes, with the `onReady` pass held for a
 * development start's schema apply when the start asks, and sealing every
 * plugin once they have run.
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import type { AnyRelations } from "drizzle-orm";

import { authUiProblems } from "../../auth/handlers/auth-ui";
import {
  buildAuthRouterDeps,
  challengeBudgetWarning,
  readAuthRateLimit,
} from "../../auth/handlers/deps-bridge";
import { resolveRelations } from "../../database/resolve-relations";
import {
  clearConnectionSources,
  registerConnectionSources,
} from "../../domains/connected/plugin-sources";
import type { DataRuns } from "../../domains/data/runs/data-runs";
import type { RunKindRegistry } from "../../domains/data/runs/run-kinds";
import {
  getEmailProviderRegistry,
  resetEmailProviderRegistry,
} from "../../domains/email/services/email-provider-registry";
import type { JobRegistry } from "../../domains/jobs/job-registry";
import type { JobsPassDatabase } from "../../domains/jobs/jobs-runner";
import type { MetaService } from "../../domains/meta";
import type { SingleEntryService } from "../../domains/singles/services/single-entry-service";
import type { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import type { VersionsService } from "../../domains/versions/versions-service";
import type { WebhookFastDrainScheduler } from "../../domains/webhooks/after-drain";
import { NextlyError } from "../../errors/nextly-error";
import { getEventBus } from "../../events/event-bus";
import type { HookRegistry } from "../../hooks/hook-registry";
import { getHookRegistry } from "../../hooks/hook-registry";
import { holdPluginsReady } from "../../init/start-in-flight";
import { subscribeArchiveRebuilds } from "../../plugins/archive/rebuild-on-import";
import {
  closeAiAppAudiences,
  setPluginAuthDepsResolver,
} from "../../plugins/plugin-auth-provider";
import type { PluginGrants } from "../../plugins/plugin-consent";
import type {
  AdapterTransactions,
  PluginContext,
  PluginDefinition,
  PluginServiceName,
} from "../../plugins/plugin-context";
import { createPluginContext } from "../../plugins/plugin-context";
import { sealPluginSettings } from "../../plugins/plugin-settings-provider";
import { PluginStartupRuns } from "../../plugins/plugin-startup-run";
import { PluginStartupTimes } from "../../plugins/plugin-startup-times";
import {
  clearProxyHandlers,
  markProxyHandlersReady,
  registerProxyHandlers,
} from "../../plugins/proxy/proxy-registry";
import { boundActionsOf } from "../../plugins/routes/action-binding";
import {
  rateLimitProxyWarning,
  undeclaredRouteWarning,
  unkeyedAuthRouteWarnings,
} from "../../plugins/routes/route-options";
import { getPluginRouteRegistry } from "../../plugins/routes/route-registry";
import {
  clearPluginServices,
  registerPluginService,
} from "../../plugins/services/plugin-services-registry";
import { clearPluginSubscriptions } from "../../plugins/subscription-tracker";
import type { CollectionRegistryService } from "../../services/collections/collection-registry-service";
import type { CollectionService } from "../../services/collections/collection-service";
import type { EmailService } from "../../services/email/email-service";
import type { FieldGroupRegistryService } from "../../services/field-groups";
import type { MediaService as UnifiedMediaService } from "../../services/media/media-service";
import type { Logger } from "../../services/shared";
import type { UserService } from "../../services/users/user-service";
import type { DatabaseInstance } from "../../types/database-operations";
import { readProxyTrustSettings } from "../../utils/proxy-trust";
import { container, type Container } from "../container";
// Looking a service up needs only the container, so it lives apart from
// this file and its every registration.
import { getService } from "../service-access";

import type { PluginBootContributions } from "./boot-config";
import {
  codedPluginStartError,
  pluginStartMessage,
} from "./plugin-start-error";
import { globalForReg } from "./registry-state";
import type {
  NextlyServiceConfig,
  RegisterServicesOptions,
} from "./service-config";
import { releaseServices } from "./teardown";

/**
 * Seal every plugin's stored settings (`sealPluginSettings`): each plugin's own
 * rows, so the seals run together where the database serves them
 * concurrently, and one after another on SQLite, whose seals share its one
 * connection's transaction. The first failing plugin in plugin order is
 * returned, as when they ran in turn; undefined when none failed.
 */
async function sealEveryPlugin(
  plugins: readonly PluginDefinition[],
  dialect: SupportedDialect,
  seal: (plugin: PluginDefinition) => Promise<void>
): Promise<{ plugin: PluginDefinition; error: unknown } | undefined> {
  if (dialect === "sqlite") {
    for (const plugin of plugins) {
      try {
        await seal(plugin);
      } catch (error) {
        return { plugin, error };
      }
    }
    return undefined;
  }
  const settled = await Promise.allSettled(plugins.map(seal));
  const at = settled.findIndex(outcome => outcome.status === "rejected");
  const failed = settled[at];
  return failed?.status === "rejected"
    ? { plugin: plugins[at], error: failed.reason }
    : undefined;
}

/**
 * Throws what a plugin's failed `init` stops the start with, the plugin's
 * own error as its cause: a coded one comes back inside core's error with its
 * code and log context logged, a plain one with the message a failed start
 * has always had (`plugin-start-error`).
 */
function throwInitFailure(pluginName: string, error: unknown): never {
  const coded = codedPluginStartError(pluginName, "initialization", error);
  if (coded) throw coded;
  throw new Error(pluginStartMessage(pluginName, "initialization", error), {
    cause: error,
  });
}

/**
 * Initializes plugins that provide an `init()` method. Runs after all
 * services are registered so plugins can access the full service graph
 * via the PluginContext. Calls are awaited sequentially to preserve
 * ordering between plugins.
 */
export async function initializePlugins(
  transformedConfig: NextlyServiceConfig,
  /** What `resolveBootPlugins` granted the plugins of `transformedConfig`. */
  pluginGrants: PluginGrants,
  /**
   * The routes of `transformedConfig.plugins`, collected
   * and validated by `registerServicesOnce` before the adapter connected,
   * so an invalid plugin fails the boot before anything is migrated.
   */
  contributions: PluginBootContributions,
  adapterDrizzleDb: DatabaseInstance,
  dialect: SupportedDialect,
  logger: Logger,
  hookRegistry: HookRegistry | undefined,
  /**
   * Given when the `onReady` pass waits for the development start's schema
   * apply (`RegisterServicesOptions.readyAfterBootApply`): the pass is held
   * rather than run, and the apply runs it.
   */
  readyLater?: { disconnectAdapter: boolean }
): Promise<Array<{ plugin: PluginDefinition; context: PluginContext }>> {
  const plugins = transformedConfig.plugins ?? [];
  // Before the early return: a boot with no plugin left must not keep an
  // earlier boot's proxy handlers answering requests.
  clearProxyHandlers();
  // HMR/re-registration safety (B2): drop every plugin's prior event/hook
  // subscriptions before plugins re-subscribe in init(), so the globalThis
  // EventBus + HookRegistry never accumulate duplicates across module
  // re-evaluation. Mirrors the route registry's clear-and-rebuild below. Core
  // (non-plugin) subscriptions are untracked and untouched. Also before the
  // early return: a plugin removed from the config, the last one, would
  // otherwise keep its handlers, run with the context of a plugin that is gone.
  clearPluginSubscriptions();
  if (plugins.length === 0) return [];

  const collectedRoutes = contributions.routes;

  // Reported once here rather than wherever the auth UI or deps are rebuilt,
  // which is every `/auth/*` request and every `ctx.auth` call.
  for (const problem of authUiProblems(plugins)) logger.warn?.(problem);
  const budgetWarning = challengeBudgetWarning(plugins, transformedConfig);
  if (budgetWarning) logger.warn?.(budgetWarning);
  const proxyWarning = rateLimitProxyWarning(
    collectedRoutes,
    readProxyTrustSettings(() => transformedConfig).trustProxy
  );
  if (proxyWarning) logger.warn?.(proxyWarning);
  const undeclared = undeclaredRouteWarning(collectedRoutes);
  if (undeclared) logger.warn?.(undeclared);
  for (const warning of unkeyedAuthRouteWarnings(
    collectedRoutes,
    readAuthRateLimit(() => transformedConfig).requestsPerHour > 0
  )) {
    logger.warn?.(warning);
  }

  const pluginHookRegistry = hookRegistry ?? getHookRegistry();

  /**
   * What each service name a plugin context may ask for resolves to.
   *
   * A RECORD keyed by the name rather than a switch, because that makes the
   * mapping exhaustive by CONSTRUCTION: a name added to
   * `PLUGIN_SERVICE_NAMES` with no entry here fails to compile at this
   * declaration, naming the missing key. A `switch` can only report a missing
   * name from its `default` arm, which is a runtime throw inside a running
   * application rather than a build failure.
   *
   * Each entry is a thunk so nothing is constructed until asked for. Several
   * of these are lazy on the context side for the same reason, and eager
   * lookups here would undo that.
   */
  // The container a plugin context looks its services up in, boxed so
  // `clearServices()` can re-point it at the registrations it moves aside.
  // Boxed per registration, so a later one never re-points this
  // registration's plugins, nor this one later ones: a timer a failed
  // `destroy` left running resolves the services its plugin was started
  // with, never the next registration's. What a context reaches through the
  // container itself is put back for the teardown by `runRegistrationAttempt`.
  const services: { container: Container } = { container };
  globalForReg.__nextly_pluginServiceContainer = services;

  const pluginServiceResolvers: Record<
    PluginServiceName,
    () =>
      | CollectionService
      | UserService
      | UnifiedMediaService
      | EmailService
      | VersionsService
      | SingleRegistryService
      | SingleEntryService
      | CollectionRegistryService
      | FieldGroupRegistryService
      | DatabaseInstance
      | AnyRelations
      | SupportedDialect
      | Logger
      | NextlyServiceConfig
      | AdapterTransactions
      | JobRegistry
      | JobsPassDatabase
      | DataRuns
      | RunKindRegistry
      | WebhookFastDrainScheduler
      | MetaService
      | null
  > = {
    collectionService: () =>
      services.container.get<CollectionService>("collectionService"),
    userService: () => services.container.get<UserService>("userService"),
    mediaService: () =>
      services.container.get<UnifiedMediaService>("mediaService"),
    emailService: () => services.container.get<EmailService>("emailService"),
    versionsService: () =>
      services.container.get<VersionsService>("versionsService"),
    singleRegistryService: () =>
      services.container.get<SingleRegistryService>("singleRegistryService"),
    singleEntryService: () =>
      services.container.get<SingleEntryService>("singleEntryService"),
    collectionRegistryService: () =>
      services.container.get<CollectionRegistryService>(
        "collectionRegistryService"
      ),
    fieldGroupRegistryService: () =>
      services.container.get<FieldGroupRegistryService>(
        "fieldGroupRegistryService"
      ),
    db: () => adapterDrizzleDb,
    // The adapter's own answer. Everything that turns a plugin's settings into
    // SQL picks its table metadata and its upsert spelling from this, and the
    // database handle a plugin receives is a restricted wrapper that carries
    // no dialect of its own to infer one from.
    dialect: () => dialect,
    // The relations config behind ctx.db.query. The context asks for it on
    // every relational access, like BaseService.db, so a registry
    // invalidation propagates immediately; it builds the handle itself, from
    // the pool or from a transaction's client as the call requires.
    relations: () => resolveRelations(dialect),
    logger: () => logger,
    config: () => transformedConfig,
    // The transaction-capable adapter, for core-owned stores that must run on
    // EVERY dialect: Drizzle's better-sqlite3 transaction cannot carry awaited
    // work, so SQLite writes ride the adapter's manual BEGIN IMMEDIATE path.
    adapter: () => services.container.get<AdapterTransactions>("adapter"),
    // This registration's job registry and the adapter its runner reads,
    // through the same box: a plugin running one of its sweeps now runs it
    // on the instance its context belongs to.
    jobRegistry: () => services.container.get<JobRegistry>("jobRegistry"),
    jobsDatabase: () => services.container.get<JobsPassDatabase>("adapter"),
    // This registration's run record, so a plugin's runs are started and
    // steered on the instance its context belongs to.
    dataRuns: () => services.container.get<DataRuns>("dataRuns"),
    dataRunKinds: () => services.container.get<RunKindRegistry>("dataRunKinds"),
    // Through the same box, so a plugin's committed webhook event is offered
    // to this registration's drain, never the next one's; null where
    // webhooks are not registered.
    webhookFastDrainScheduler: () =>
      services.container.has("webhookFastDrainScheduler")
        ? services.container.get<WebhookFastDrainScheduler>(
            "webhookFastDrainScheduler"
          )
        : null,
    // This registration's `nextly_meta`, where each plugin's sealed digest
    // key is kept.
    metaService: () => services.container.get<MetaService>("metaService"),
  };

  const getServiceForPlugin = <T extends PluginServiceName>(name: T) =>
    pluginServiceResolvers[name]();

  // Teach `ctx.auth` how to reach the auth router, and drop any memo held from
  // a previous registration. Registered rather than imported by the provider,
  // because the auth bridge reaches back into the plugin context it would
  // otherwise have to import. Lazy on purpose: the deps are built on first
  // use, after every service is registered, and kept until this runs again
  // — on the next boot — rather than rebuilt on every call.
  setPluginAuthDepsResolver(() =>
    // The container's own resolver, not the plugin-facing one: the auth
    // bridge asks for services (the adapter, the config) that are
    // deliberately outside what a plugin may name.
    buildAuthRouterDeps(getService as (name: string) => unknown)
  );

  // Re-register plugin services from scratch each boot (D64) — same
  // clear-and-rebuild posture as subscriptions/routes, so HMR never leaks stale
  // service instances.
  clearPluginServices();
  clearConnectionSources();
  // Reset the email provider registry to built-ins, then re-register plugin
  // providers below (C2/D65) — clear-and-rebuild so HMR can't double-register.
  resetEmailProviderRegistry();

  const teardown: Array<{ plugin: PluginDefinition; context: PluginContext }> =
    [];
  const contexts = new Map<string, PluginContext>();
  // Only the plugins whose lifecycle RAN — `init` or `onReady` (init is
  // optional, and a plugin may start all of its work in onReady). A subset
  // of `teardown`, which holds every enabled plugin from the moment its
  // context is built. A failed boot rolls back exactly these, never one
  // whose lifecycle was never reached.
  const initialized: Array<{
    plugin: PluginDefinition;
    context: PluginContext;
  }> = [];

  /**
   * Destroy every initialized plugin, reverse init order, on a boot that is
   * about to fail.
   *
   * The caller of a failed `initializePlugins` never receives the teardown
   * list, and `shutdownServices` cannot stand in: registration never
   * completed, so it returns without touching plugins. Without this loop, a
   * timer or connection opened by an EARLIER plugin's init survived the
   * failed boot — and a retry booted a second copy beside it. Each destroy is
   * isolated for the same reason the shutdown loop isolates them: one
   * plugin's failure to clean up must not spare the others'.
   */
  const destroyInitializedPlugins = async (): Promise<void> => {
    // The proxy handlers registered so far belong to plugins about to be
    // destroyed: the Proxy must not run them against a failed boot.
    clearProxyHandlers();
    for (let i = initialized.length - 1; i >= 0; i -= 1) {
      const { plugin, context } = initialized[i];
      if (!plugin.destroy) continue;
      try {
        await plugin.destroy(context);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn?.(
          `Plugin "${plugin.name}" destroy failed during boot rollback: ${message}`
        );
      }
    }
  };

  // PASS 1 — build every enabled plugin's context, register its contributed
  // services (D64) and declared event names. Services register BEFORE any init
  // runs, so a plugin's `init` can resolve any other plugin's service lazily via
  // `ctx.services.plugins.<name>.<svc>`, regardless of init order.
  for (const plugin of plugins) {
    // D49: `enabled: false` skips behavior (init/hooks/events/destroy). The
    // plugin's `setup` already ran in applyPluginConfigTransformers, so its
    // declarative schema is still applied.
    if (plugin.enabled === false) continue;

    // Build a per-plugin context so `ctx.self` resolves to this plugin's own
    // entities (D54). Built for every enabled plugin (even without `init`) so
    // `destroy` has a context at shutdown.
    // The registry goes in directly, as it does everywhere else a context is
    // built. A hand-written pass-through wrapper used to sit here, and because
    // it re-declared each signature it silently dropped the `owner` argument the
    // context supplies -- recording every plugin's handler as the config's own.
    // `createPluginContext` still constrains what a context may reach: its
    // parameter names the four methods, so passing the whole registry widens
    // nothing.
    const pluginContext = createPluginContext(
      getServiceForPlugin as Parameters<typeof createPluginContext>[0],
      pluginHookRegistry,
      plugin,
      pluginGrants
    );
    teardown.push({ plugin, context: pluginContext });
    contexts.set(plugin.name, pluginContext);

    // Register contributed services, lazily bound to this plugin's context (D64).
    for (const [svcName, factory] of Object.entries(
      plugin.contributes?.services ?? {}
    )) {
      registerPluginService(plugin.name, svcName, () => {
        // First resolution recorded as the plugin having RUN: the factory is
        // the plugin's own code, and it may open a connection the moment it
        // executes. A later plugin's init resolving this service and then
        // throwing left that connection out of the rollback — the boot
        // failed, but the plugin whose factory ran was never "initialized",
        // so its destroy never came. Partial-safe, like init's own entry.
        if (!initialized.some(entry => entry.plugin === plugin)) {
          initialized.push({ plugin, context: pluginContext });
        }
        return factory(pluginContext);
      });
    }

    // The kinds of connection it keeps, asked with this context by the list
    // of what is connected to the site.
    registerConnectionSources(
      plugin.name,
      plugin.contributes?.connections,
      pluginContext
    );

    // Register contributed email providers (C2/D65) — fail-fast on type collision.
    for (const provider of plugin.contributes?.emailProviders ?? []) {
      // Already erased by defineEmailProvider at the plugin's own boundary, so
      // a contributed provider is indistinguishable from a shipped one here.
      getEmailProviderRegistry().register(provider);
    }

    // Register custom event names this plugin declares (D9) so its emits
    // don't trigger an "undeclared event" warning.
    const declaredEvents = plugin.contributes?.events?.map(e => e.name) ?? [];
    if (declaredEvents.length > 0) {
      getEventBus().registerDeclaredEvents(declaredEvents);
    }
  }

  // Before any `init`: a stored setting the manifest now calls secret, but
  // that was saved while its path was public, is encrypted before this plugin
  // or any other can run and read, log or back it up, and one sealed under a
  // rotated secret is sealed again under the current one. A read or a write
  // would repair both too, but only once one happens. A failure fails the
  // boot, naming the plugin: starting it would break the manifest's promise
  // that the value is not stored as plain text.
  //
  // A disabled plugin is sealed too. Sealing runs none of its code, only the
  // settings service over its stored rows, and skipping it left its values
  // under the secret a rotation retires: once that secret was removed they
  // could not be read when the plugin was enabled again.
  //
  // Each plugin's own rows, so the seals run together where the database
  // serves them concurrently (one after another on SQLite, whose seals share
  // its one connection's transaction). A failure is reported for the first
  // failing plugin in plugin order, as when they ran in turn.
  const sealFailure = await sealEveryPlugin(plugins, dialect, plugin =>
    sealPluginSettings(plugin, adapterDrizzleDb, dialect, () =>
      container.get<AdapterTransactions>("adapter")
    )
  );
  if (sealFailure) {
    const { plugin, error } = sealFailure;
    await destroyInitializedPlugins();
    throw NextlyError.internal({
      ...(error instanceof Error ? { cause: error } : {}),
      logContext: {
        reason: "plugin-settings-seal-failed",
        plugin: plugin.name,
        detail: `A stored secret setting could not be sealed under the current secret before the plugin started: ${error instanceof Error ? error.message : String(error)}`,
      },
    });
  }

  // Each plugin's own start-up code (its `init` and `onReady`) is timed, and
  // the slow ones named once every plugin has started.
  const startupTimes = new PluginStartupTimes();
  // And each plugin's start-up writes, its `init` and `onReady` together,
  // are one run of its own: one activity row naming the plugin, with the
  // counts, not a row per write.
  const startupRuns = new PluginStartupRuns();

  // PASS 2 — run `init` for each enabled plugin (services from any plugin are now
  // resolvable). Topological order is preserved from `plugins`.
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    const pluginContext = contexts.get(plugin.name)!;

    if (plugin.init) {
      // Recorded BEFORE the hook runs, so a plugin whose init throws is part
      // of its own rollback: init may have opened a timer or connection
      // before failing, and those survive a boot that did not. Its destroy
      // must therefore tolerate partial initialization — a destroy that
      // assumes finished state leaks on exactly the failure it exists for.
      initialized.push({ plugin, context: pluginContext });
      try {
        await startupTimes.time(plugin.name, () =>
          startupRuns.run(plugin.name, () => plugin.init?.(pluginContext))
        );
        logger.info?.(`Plugin "${plugin.name}" initialized`);
      } catch (error) {
        // A plugin that cannot finish starting has not started — and nothing
        // that DID start may survive the boot that is now failing. See
        // `destroyInitializedPlugins` for why this loop runs here rather than
        // in the caller.
        await destroyInitializedPlugins();
        throwInitFailure(plugin.name, error);
      }
    }

    // Post-init lifecycle event (D8) — best-effort, observe-only; other plugins
    // that subscribed in their own init can react.
    getEventBus().emit("plugin.initialized", {
      name: plugin.name,
      version: plugin.version,
    });
  }

  // Every `init` has run: the AI-app audiences each door registered there are
  // the ones this boot serves, and a later `registerAudience` throws.
  closeAiAppAudiences();

  // The started plugins' archive `rebuild`s, subscribed to the event a data
  // run's end announces, recorded with the plugins' subscriptions, which the
  // next start, a shutdown or a rollback drops (`clearPluginSubscriptions`):
  // an import or restore writes entries without the hooks a plugin keeps its
  // own bookkeeping in, finished or cancelled part-way alike.
  subscribeArchiveRebuilds(plugins, name => contexts.get(name));

  // Register contributed routes into the global registry (D25). Rebuilt every
  // boot (cleared first) so HMR / re-registration never accumulates. Each route
  // carries its plugin's boot-built context; the dispatcher adds per-request
  // user/params at call time.
  const routeRegistry = getPluginRouteRegistry();
  routeRegistry.clear();
  if (collectedRoutes.length > 0) {
    const byPlugin = new Map(teardown.map(t => [t.plugin.name, t]));
    for (const collected of collectedRoutes) {
      const entry = byPlugin.get(collected.pluginName);
      if (entry) {
        // The declared actions that run the route, read from the definition
        // it was collected from, so a plugin list rewritten after boot cannot
        // make a bound route read as unbound.
        routeRegistry.register(
          collected.pluginName,
          collected.route,
          entry.context,
          // Through every configured plugin, disabled ones included: their
          // collections are still served, under their renamed slugs.
          boundActionsOf(entry.plugin, collected.route, plugins)
        );
      }
    }
    logger.info?.(`Registered ${collectedRoutes.length} plugin route(s)`);
  }

  // The proxy handlers, each with its plugin's context, registered with the
  // routes so they too are rebuilt on every boot rather than accumulated.
  registerProxyHandlers(
    contributions.proxy,
    new Map(teardown.map(t => [t.plugin.name, t.context]))
  );

  // The `onReady` pass and what follows it, run here, or, for a development
  // start whose schema apply runs after registering, once that apply has run:
  // an `onReady` reading a field the apply adds would otherwise fail before
  // the apply that adds it, at every start.
  const ready = async (): Promise<void> => {
    // PASS 3 — `onReady`, after every plugin's init AND after the route registry
    // is rebuilt, so a plugin reading the assembled system sees all of it. In
    // topological order like init, so a plugin still observes its dependencies
    // before itself.
    for (const { plugin, context } of teardown) {
      if (!plugin.onReady) continue;
      // Recorded BEFORE the hook runs — `init` is optional, so onReady may be
      // where a plugin opens everything it owns, and a throw after partial
      // work deserves the same rollback a throwing init now gets. Only when
      // init did not record it already, so the reverse-order rollback visits
      // each plugin once.
      if (!initialized.some(entry => entry.plugin === plugin)) {
        initialized.push({ plugin, context });
      }
      try {
        await startupTimes.time(plugin.name, () =>
          startupRuns.run(plugin.name, () => plugin.onReady?.(context))
        );
        logger.info?.(`Plugin "${plugin.name}" ready`);
      } catch (error) {
        // Same policy as init: a plugin that cannot finish starting has not
        // started, and carrying on would run the system in a state it declared
        // itself unfit for. The destroy loop runs for the reason init's does:
        // the throw below reaches the caller before anything else can clean up.
        const message = error instanceof Error ? error.message : String(error);
        await destroyInitializedPlugins();
        throw NextlyError.internal({
          ...(error instanceof Error ? { cause: error } : {}),
          logContext: {
            reason: "plugin-onready-failed",
            plugin: plugin.name,
            message,
          },
        });
      }
    }

    // Every plugin has started: each start-up that wrote something is
    // recorded, and how long each one's own code took, with a warning naming
    // each that took longer than it should.
    await startupRuns.finishAll();
    startupTimes.report(logger);

    // Every plugin is ready, so the Proxy may now run their handlers; until
    // here it lets each request through as the page alone.
    markProxyHandlersReady();
  };
  await readyNowOrAfterApply(ready, readyLater);
  return teardown;
}

/**
 * Whether a registration holds the plugins' `onReady` pass for the development
 * apply: only when the caller runs that apply next. A failure then releases the
 * services as a failed registration does, the adapter included unless the
 * caller handed it in.
 */
export function readyLaterFor(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): { disconnectAdapter: boolean } | undefined {
  return options.readyAfterBootApply === true
    ? { disconnectAdapter: config.adapter === undefined }
    : undefined;
}

/**
 * Run the plugins' `onReady` pass now, or hold it for the development apply to
 * run (`readyPluginsAfterBootApply`) when `readyLater` says so.
 */
async function readyNowOrAfterApply(
  ready: () => Promise<void>,
  readyLater: { disconnectAdapter: boolean } | undefined
): Promise<void> {
  if (readyLater === undefined) {
    await ready();
    return;
  }
  // Taken before the services read as registered, so a reader that waits for
  // the start (`awaitStartOrRetry`) also waits for this pass, as it did when
  // the pass ran inside registration.
  globalForReg.__nextly_pendingPluginReady = {
    ready,
    disconnectAdapter: readyLater.disconnectAdapter,
    releaseReaders: holdPluginsReady(),
  };
}

/**
 * Run the plugins' `onReady` pass a development start held for its schema
 * apply (`RegisterServicesOptions.readyAfterBootApply`); nothing when none is
 * held. Called by the apply once it has run, whatever it did.
 *
 * A plugin whose `onReady` fails has not started, as when the pass runs inside
 * registration: the pass has already destroyed the plugins it started, and the
 * services are released here, as a failed registration's are, so the next
 * call starts again rather than serving without them. The error is thrown on.
 *
 * @internal
 */
export async function readyPluginsAfterBootApply(): Promise<void> {
  const pending = globalForReg.__nextly_pendingPluginReady;
  if (pending === undefined) return;
  globalForReg.__nextly_pendingPluginReady = undefined;
  try {
    await pending.ready();
  } catch (error) {
    // Destroyed by the pass already, the plugins that started: none is
    // destroyed twice, and one that never started is not destroyed, as a
    // registration whose `onReady` failed leaves them.
    globalForReg.__nextly_pluginTeardown = undefined;
    await releaseServices({ disconnectAdapter: pending.disconnectAdapter });
    throw error;
  } finally {
    // After a failure's release, so a waiting reader finds the services
    // unregistered rather than serving without the plugins.
    pending.releaseReaders();
  }
}
