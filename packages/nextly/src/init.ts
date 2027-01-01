/**
 * Nextly Initialization
 *
 * This module provides the main entry point for initializing and accessing
 * Nextly services. `getNextly()` is the primary API, providing a cached
 * singleton instance.
 *
 * The bulky pieces that used to live here have been extracted:
 *
 * - The public `Nextly` interface is defined in `./init/nextly-instance.ts`
 * - `runPostInitTasks()` lives in `./init/post-init-tasks.ts`
 * - `buildServiceConfig()` and `GetNextlyOptions` live in
 *   `./init/build-service-config.ts`
 *
 * All of those names are re-exported from this module so existing
 * imports (`import { Nextly } from "nextly"`, etc.) keep working.
 *
 * @example
 * ```typescript
 * import { getNextly } from 'nextly';
 *
 * // In your API route or server component
 * export async function GET() {
 *   const nextly = await getNextly({
 *     storage: myStorageAdapter,
 *     imageProcessor: myImageProcessor,
 *   });
 *
 *   // Returns ListResult<T> = { items, meta } (Phase 4 canonical shape).
 *   const posts = await nextly.find({ collection: 'posts' });
 *   return Response.json(posts);
 * }
 * ```
 */

import {
  cacheComponentsEnabled,
  warnIfRegisteredWithCacheComponentsOff,
} from "./cache-components";
import type { SanitizedNextlyConfig } from "./collections/config/define-config";
import { checkConsumerDrizzleVersion } from "./database/drizzle-version";
import { startAlone } from "./di/boot/start-alone";
import { recordRegisteredLocalization } from "./di/registered-localization";
import {
  getService,
  isServicesRegistered,
  registrationInFlight,
} from "./di/service-access";
import {
  isStartWaitRefusal,
  refuseStartWaitInsideTransaction,
} from "./di/start-wait-guard";
import { installLegacyFieldGroupsNamespaceGuard } from "./direct-api/legacy-field-groups-namespace";
import { requireNextly as getDirectAPI } from "./direct-api/nextly";
import type { RegistryReadAdapter } from "./domains/field-groups/services/field-group-stored-tables";
import { recordBuildSchemaVersion } from "./domains/schema/build-schema-version";
import { schemaChangeCatchUpsSettled } from "./domains/schema/journal/catch-up-in-flight";
import { NextlyError } from "./errors/nextly-error";
import {
  bootApplyEnabled,
  markNotInLine,
  recordStartFingerprints,
  runBootTimeApplyIfDev,
  unchangedSinceLastStart,
} from "./init/boot-apply";
import { awaitBootMigrations } from "./init/boot-migrations-gate";
import {
  buildServiceConfig,
  type GetNextlyOptions,
} from "./init/build-service-config";
import {
  driftCheckCollections,
  driftCheckFieldGroups,
  driftCheckSingles,
  runDriftCheck,
} from "./init/drift-check";
import type { Nextly } from "./init/nextly-instance";
import {
  provisionUserFieldsAtStart,
  runPostInitTasks,
} from "./init/post-init-tasks";
import { isProductionStart } from "./init/production-start";
import { reloadNextlyConfig } from "./init/reload-config";
import {
  awaitBootSeeding,
  holdBootSeeding,
  seedPermissionsAndRolePresets,
} from "./init/seed-permissions";
import { markStartFailure } from "./init/start-failure";
import {
  awaitPluginsReady,
  awaitStartInFlight,
  clearStart,
  publishStart,
  startInFlight,
} from "./init/start-in-flight";
// HMR listener primitives (F1 PR 2). Lazy WS setup inside getNextly()
// detects code-first config edits and flips a reload flag; the next
// getNextly() call drains the flag, calls reloadNextlyConfig, and then
// returns the cached instance with refreshed schema state.
import { recordCacheComponents } from "./runtime/cache/registered-read";
import {
  ensureHmrListener,
  consumeHmrReloadFlag,
  markHmrReloadInFlight,
  stopHmrListener,
} from "./runtime/hmr-listener";
import { consoleLogger } from "./shared/types";

// ============================================================
// Re-exports
// ============================================================

/**
 * Re-export the Nextly instance type so all existing `import { Nextly }`
 * paths keep working after the interface was moved to `./init/nextly-instance`.
 */
export type { Nextly } from "./init/nextly-instance";
export type { GetNextlyOptions } from "./init/build-service-config";
/**
 * Re-export NextlyServiceConfig type for convenience.
 * This allows users to import from 'nextly' instead of 'nextly/di'.
 */
export type { NextlyServiceConfig } from "./di/register";

// ============================================================
// Singleton Cache
// ============================================================

/**
 * Cached Nextly instance.
 * Instance is created once and reused.
 * Stored on globalThis to survive ESM module duplication in Next.js/Turbopack.
 *
 * The start in flight lives in `init/start-in-flight`, which deduplicates
 * concurrent getNextly() calls: all callers that arrive while initialization
 * is in progress receive the same Promise, preventing multiple simultaneous
 * database connections (which causes ETIMEDOUT storms against cloud databases
 * such as Neon that auto-suspend), and lets the request path and the Direct
 * API's readers wait for that one start.
 */
const globalForInit = globalThis as unknown as {
  __nextly_cachedInstance?: Nextly | null;
  __nextly_drizzleVersionChecked?: boolean;
  /** The work the newest start left running after it resolved. */
  __nextly_postInitTasks?: Promise<void> | null;
  /**
   * The complete options of a start that failed, until a start succeeds, so
   * `getCachedNextly` can start Nextly again with them (the database down,
   * say): without them a worker whose only start failed stays unusable until
   * it restarts, refusing every read as "called before initialization". The
   * whole options, not the config alone, so a retry keeps a custom adapter,
   * logger, image processor or service overrides the first start was given.
   */
  __nextly_failedStartOptions?: GetNextlyOptions;
  /**
   * How the app starts Nextly, registered by its `cached-read.ts` through
   * `registerNextlyStart`. Run by `getCachedNextly` only when a read finds
   * nothing started, nothing starting and no failed start to retry. It is how
   * the app starts, not state, so `shutdownNextly` leaves it registered.
   */
  __nextly_start?: () => Promise<Nextly>;
  /**
   * Whether `shutdownNextly` stopped Nextly and no explicit `getNextly` has
   * started it since. While stopped, a read never runs the registered start:
   * a late read during teardown (a request or task still in flight) would
   * otherwise reopen the database and plugins just shut down.
   */
  __nextly_stopped?: boolean;
};

/**
 * Run `task` once the current turn of the event loop, the rest of the start
 * included, has finished: background work the start does not wait for.
 */
function afterThisStart(task: () => Promise<void>): Promise<void> {
  return new Promise<void>(resolve => setImmediate(resolve)).then(task);
}

/**
 * Settles once the work the newest `getNextly()` start left running after it
 * resolved has finished: the post-initialisation tasks it does not wait for.
 * Never rejects, since each task catches its own errors. Internal, for tests
 * that judge everything a start does; not part of the package's exports.
 */
export async function startSettled(): Promise<void> {
  await globalForInit.__nextly_postInitTasks;
  // A read during the start may have begun the super admins' schema-change
  // catch-up without waiting for it (`withCurrentSchema`).
  await schemaChangeCatchUpsSettled();
}

// ============================================================
// Instance Construction
// ============================================================

/**
 * Build the public `Nextly` singleton object from the Direct API.
 *
 * Both construction paths — the `getNextly({ config })` factory and the
 * `getCachedNextly()` fallback for services registered via
 * `registerServices()` directly — must hand out the same object, so the
 * object literal lives here and nowhere else. The return type is the public
 * interface, so a member missing from this literal fails to compile rather
 * than shipping an incomplete SDK object on one path.
 */
function buildNextlyInstance(
  directAPI: ReturnType<typeof getDirectAPI>
): Nextly {
  const instance: Nextly = {
    // Direct API methods
    find: directAPI.find.bind(directAPI),
    findByID: directAPI.findByID.bind(directAPI),
    create: directAPI.create.bind(directAPI),
    update: directAPI.update.bind(directAPI),
    rewriteField: directAPI.rewriteField.bind(directAPI),
    publish: directAPI.publish.bind(directAPI),
    unpublish: directAPI.unpublish.bind(directAPI),
    delete: directAPI.delete.bind(directAPI),
    count: directAPI.count.bind(directAPI),
    group: directAPI.group.bind(directAPI),
    timeseries: directAPI.timeseries.bind(directAPI),
    bulkDelete: directAPI.bulkDelete.bind(directAPI),
    duplicate: directAPI.duplicate.bind(directAPI),
    createFromSource: directAPI.createFromSource.bind(directAPI),
    findSingle: directAPI.findSingle.bind(directAPI),
    updateSingle: directAPI.updateSingle.bind(directAPI),
    findSingles: directAPI.findSingles.bind(directAPI),
    publicSiteSettings: directAPI.publicSiteSettings.bind(directAPI),

    // Authentication methods
    login: directAPI.login.bind(directAPI),
    logout: directAPI.logout.bind(directAPI),
    me: directAPI.me.bind(directAPI),
    updateMe: directAPI.updateMe.bind(directAPI),
    register: directAPI.register.bind(directAPI),
    changePassword: directAPI.changePassword.bind(directAPI),
    forgotPassword: directAPI.forgotPassword.bind(directAPI),
    resetPassword: directAPI.resetPassword.bind(directAPI),
    verifyEmail: directAPI.verifyEmail.bind(directAPI),

    // Users API namespace (Direct API style)
    users: directAPI.users,

    // Media API namespace (Direct API style)
    media: directAPI.media,

    // Forms API namespace (Direct API style)
    forms: directAPI.forms,

    // Field groups namespace (Direct API style)
    fieldGroups: directAPI.fieldGroups,

    // Email & User Field namespaces
    emailProviders: directAPI.emailProviders,
    emailTemplates: directAPI.emailTemplates,
    userFields: directAPI.userFields,
    email: directAPI.email,

    // Background jobs. Forwarded like every other namespace: adding one to the
    // `Nextly` CLASS does not put it on the object this builds, so a namespace
    // that stops here exists only on the module-level `nextly` facade and is
    // absent — at compile time and at runtime — from the documented
    // `await getNextly()` path.
    jobs: directAPI.jobs,

    // Plugin-defined signed-in people. Forwarded for the reason stated above.
    principals: directAPI.principals,

    // Plugin-contributed services, forwarded for the reason stated above: a
    // render handed this instance reads a plugin's service through it.
    plugins: directAPI.plugins,

    // Content releases. Forwarded for the reason stated above: a namespace that
    // stops at the class is absent from the documented `await getNextly()`
    // path, which is the one the REST handlers use.
    releases: directAPI.releases,
    // The webhook endpoints, read only, forwarded for the same reason.
    webhooks: directAPI.webhooks,
    // A subject's content events, forwarded for the same reason.
    contentEvents: directAPI.contentEvents,
    // Deleted entries (@experimental), forwarded for the same reason.
    trash: directAPI.trash,
    fields: directAPI.fields,
    // A collection's private files, the checked download, for the same reason.
    files: directAPI.files,
    // A person's own notices, forwarded for the same reason.
    notices: directAPI.notices,
    // The limit store's sweep (@experimental), forwarded for the same reason:
    // a site that sweeps from a scheduled task calls it on this instance.
    rateLimit: directAPI.rateLimit,
    // AI: run, stream, embed, status and the usage hook, forwarded for the
    // same reason.
    ai: directAPI.ai,

    // A translated field and its source, forwarded for the same reason.
    translations: directAPI.translations,
    // Review state under a workflow, and the email delivery log, forwarded
    // for the same reason.
    workflows: directAPI.workflows,
    emailDeliveries: directAPI.emailDeliveries,

    // RBAC namespaces
    roles: directAPI.roles,
    permissions: directAPI.permissions,
    access: directAPI.access,
    // API keys, forwarded for the reason stated above. Checked as REST checks
    // the caller when a call says `overrideAccess: false`.
    apiKeys: directAPI.apiKeys,

    // Service accessors
    collections: getService("collectionService"),
    userService: getService("userService"),
    mediaService: getService("mediaService"),
    storage: getService("mediaStorage"),
    meta: getService("metaService"),

    // Direct adapter access
    adapter: getService("adapter"),

    // Shutdown method
    shutdown: async () => {
      // A Nextly shut down applies no config edit: its start watched the
      // config, and the next start watches it again.
      stopHmrListener();
      // Loaded on use, as the boot loads it: see `getNextly` below.
      const { shutdownServices } = await import("./di/register");
      await shutdownServices();
      globalForInit.__nextly_cachedInstance = null;
      consoleLogger.info("Nextly shutdown complete");
    },
  };

  // The instance is a plain object rather than a `Nextly`, so it does not
  // inherit the class guard: without this, reaching for the pre-rename
  // namespace here would produce the bare TypeError the guard exists to
  // replace, on the very entry point the docs recommend.
  installLegacyFieldGroupsNamespaceGuard(instance);

  return instance;
}

// ============================================================
// Main API
// ============================================================

/**
 * Get or initialize the Nextly instance.
 *
 * Cached: subsequent calls return the same instance. The cache survives
 * Next.js HMR via `globalThis`.
 *
 * happens after validation, so even cached lookups must pass config —
 * this matches Payload's `getPayload({ config })` contract and keeps
 * the call site self-documenting. Internal handlers that just need the
 * cached singleton (post-init) should use `getCachedNextly()` instead.
 *
 * @example
 * ```typescript
 * // Recommended: use the @nextly-config path alias.
 * import { getNextly } from 'nextly';
 * import config from '@nextly-config';
 *
 * export async function GET() {
 *   const nextly = await getNextly({ config });
 *   // Returns ListResult<T> = { items, meta } (Phase 4 canonical shape).
 *   const posts = await nextly.find({ collection: 'posts' });
 *   return Response.json(posts);
 * }
 * ```
 */
export async function getNextly(options: GetNextlyOptions): Promise<Nextly> {
  // Config-required contract: config is required on every call. We surface this
  // through NextlyError so it flows through the unified error system and presents
  // a stable code (`CONFIGURATION_ERROR`) plus structured log context for
  // operators. The publicMessage is kept generic per spec §13.8; the precise
  // call-site fix lives in the logMessage so it shows up in the dev console without
  // wire responses if this surfaces inside withErrorHandler.
  if (!options?.config) {
    throw NextlyError.configuration({
      logMessage:
        "getNextly() requires a `config` parameter. Import your config " +
        "and pass it: `getNextly({ config })`. If you are inside a " +
        "Nextly internal handler that just needs the cached singleton, " +
        "use `getCachedNextly()` instead.",
    });
  }
  // Boot-time drizzle-orm version guard: a consumer app
  // that installed its own drizzle-orm at a different version than Nextly's
  // exact pin hits opaque cross-instance is() failures deep inside Drizzle,
  // with no pointer back to the cause. Warn loudly ONCE with the fix
  // command instead. (Warn, not throw: the mismatch only bites when the
  // app's own copy is actually imported.)
  // An explicit start ends a shutdown: reads may run the registered start
  // again once this one is made.
  globalForInit.__nextly_stopped = false;

  if (!globalForInit.__nextly_drizzleVersionChecked) {
    globalForInit.__nextly_drizzleVersionChecked = true;
    const mismatch = checkConsumerDrizzleVersion(process.cwd());
    if (mismatch) consoleLogger.warn(`[nextly] ${mismatch}`);
  }

  // An instance kept from a start whose services were since shut down without
  // it (`shutdownServices` alone, as a test harness tears down) is not a
  // started Nextly: dropped, so this call starts again rather than handing out
  // an instance with nothing registered behind it. A request now begins a
  // start through this function, so it meets such an instance too.
  if (globalForInit.__nextly_cachedInstance && !isServicesRegistered()) {
    globalForInit.__nextly_cachedInstance = null;
  }

  // Fast path: return already-initialised instance immediately.
  if (globalForInit.__nextly_cachedInstance) {
    // F1 PR 2: drain HMR reload flag before returning cached instance.
    // If the user edited nextly.config.ts since the last getNextly call,
    // the WebSocket onmessage handler set the flag; we now reload the
    // config and apply safe schema deltas. Destructive deltas log a
    // warning and are skipped (see reload-config.ts safety stance).
    if (consumeHmrReloadFlag()) {
      const reloadPromise = reloadNextlyConfig();
      markHmrReloadInFlight(reloadPromise);
      await reloadPromise;
    }
    // Even with cached instance, check if we need to register storage plugins.
    // This handles the case where services were initialised before config was
    // available (e.g. different Next.js worker process, or env vars not loaded
    // at init time).
    if (options?.config?.storage && options.config.storage.length > 0) {
      const mediaStorage = getService("mediaStorage");
      // Check if storage has any adapters configured
      if (!mediaStorage.hasAdapter()) {
        // Register the storage plugins from config
        for (const plugin of options.config.storage) {
          mediaStorage.registerPlugin(plugin);
        }
        consoleLogger.info(
          `[Nextly] Late-registered ${options.config.storage.length} storage plugin(s)`
        );
      }
    }
    return globalForInit.__nextly_cachedInstance;
  }

  // Deduplication path: if another call already started initialisation, wait
  // for the same Promise instead of starting a second one.  This prevents the
  // concurrent-connection storm that causes ETIMEDOUT against cloud databases
  // (e.g. Neon) that auto-suspend between requests.
  const inFlight = startInFlight();
  if (inFlight) {
    return inFlight;
  }

  // Begin first-time initialisation and store the Promise so concurrent calls
  // above return it rather than spawning duplicate DB connections.
  //
  // Begun outside the transaction bounds of whoever's call began it: a
  // request (whose transactions are held to the request bounds), a handler
  // under `withErrorHandler`, or a script inside `withTransactionBounds`. The
  // start belongs to no one caller, so every transaction it opens, and every
  // one the work it leaves running opens, takes the start's own bounds
  // (none, or those a plugin's pass names) however it was begun. Entered
  // synchronously, so nothing awaits between the check above and publishing
  // the start below. The caller's own flow keeps its bounds: only the start's
  // flow leaves them. Nor is it held to the request's key (`startAlone`).
  const initPromise = startAlone(async (): Promise<Nextly> => {
    // Released once this boot has seeded, or by the `finally` on any other way
    // out, so a boot waiting on the gate is never left waiting.
    let releaseSeeding: (() => void) | undefined;
    // Whether this start held the plugins' `onReady` pass for its apply.
    let readyHeld = false;
    try {
      // INSIDE the published promise, never before it. An `await` above this
      // point yields after the `startInFlight()` check but before the
      // promise is stored, so two simultaneous cold calls both pass that check
      // and both call `registerServices()` — restoring the duplicate adapter
      // connections the latch exists to prevent, against databases that
      // auto-suspend and time out on a connection storm.
      //
      // When services are ALREADY registered the branch below is skipped
      // entirely, so this is also the only place the public factory learns that
      // another surface is still waiting on the migrate lock.
      await awaitBootMigrations();

      // The registry imports every service registration, so it is loaded
      // here, where a boot needs it, rather than by importing this module.
      // Loaded before the check, so the check, the seeding hold and the
      // registration below still run with nothing awaited between them.
      const { registerServices } = await import("./di/register");

      if (!isServicesRegistered()) {
        // Build final config from provided options
        const finalConfig = buildServiceConfig(options);

        // Taken before the services read as registered: from then until this
        // boot has seeded, the request-path boot finds them registered and
        // waits on this hold rather than serving.
        releaseSeeding = holdBootSeeding();
        // A start, so in production it writes no bookkeeping
        // (`isProductionStart`). In development the plugins' `onReady` waits
        // for this start's schema apply, below, which may add a column an
        // `onReady` reads.
        readyHeld = bootApplyEnabled();
        await registerServices(finalConfig, {
          start: true,
          readyAfterBootApply: readyHeld,
        });
        // What these services hold, so the request path can tell an
        // unchanged `localization` block from an edited one rather than
        // registering them again on its first request.
        recordRegisteredLocalization(options.config);

        // Log capabilities on first initialisation
        const adapter = getService("adapter");
        const capabilities = adapter.getCapabilities();

        consoleLogger.info(
          `Nextly initialized with ${capabilities.dialect} database`
        );
        consoleLogger.info(`  - JSONB support: ${capabilities.supportsJsonb}`);
        consoleLogger.info(
          `  - RETURNING support: ${capabilities.supportsReturning}`
        );
        consoleLogger.info(`  - Full-text search: ${capabilities.supportsFts}`);

        // The drift check, in a development start only. First-run
        // static-table setup already ran inside registerServices (see
        // first-run.ts). This path only logs a single warning when config
        // has drifted from the live schema — it does NOT auto-apply (real
        // apply goes through HMR or `nextly db:sync` which both have a TTY).
        // A production start compares nothing with the live schema: it reads
        // every collection's table to do so, and the deploy step that runs
        // `nextly migrate` is what brings the two together there.
        // The drift check itself is failure-safe; we don't wrap a
        // try/catch around getService("config") so a real DI bug
        // crashes loudly instead of being masked.
        if (process.env.NODE_ENV === "development") {
          const config = getService("config");
          const driftLogger = {
            debug: (msg: string) => consoleLogger.debug(msg),
            info: (msg: string) => consoleLogger.info(msg),
            warn: (msg: string) => consoleLogger.warn(msg),
            error: (msg: string) => consoleLogger.error(msg),
          };
          // Reduced by the drift check's own helpers, which carry every
          // attribute that changes a table (status, declared indexes). An
          // entity whose declaration a start already brought in line is not
          // read again: nothing about it changed since. Every changed entity
          // is, of every kind: a Single's or field group's table is checked
          // as a collection's is, since nothing else at a start vouches for it
          // (the start's reload reads no configuration where none is a file).
          const changed = driftCheckCollections(
            (config.collections ?? []).filter(
              collection =>
                !unchangedSinceLastStart("collection", collection.slug)
            )
          );
          const changedSingles = driftCheckSingles(
            (config.singles ?? []).filter(
              single => !unchangedSinceLastStart("single", single.slug)
            )
          );
          const changedFieldGroups = await fieldGroupsForDriftCheck(
            adapter,
            (config.fieldGroups ?? []).filter(
              group => !unchangedSinceLastStart("fieldGroup", group.slug)
            )
          );
          const [{ previewDesiredSchema }, { operationTargetTable }] =
            await Promise.all([
              import("./domains/schema/pipeline/preview"),
              import("./domains/schema/pipeline/pushschema-pipeline"),
            ]);
          await runDriftCheck({
            adapter,
            collections: changed,
            singles: changedSingles,
            fieldGroups: changedFieldGroups,
            logger: driftLogger,
            deps: {
              // Each entity's own preview, judged on its own: one that fails or finds changes is
              // left unrecorded, so the next start checks it, and warns, again.
              previewDesiredSchema: async args => {
                // The one entity this preview was asked about, by its kind.
                const asked = (
                  [
                    ["collection", args.desired.collections],
                    ["single", args.desired.singles],
                    ["fieldGroup", args.desired.components],
                  ] as const
                ).flatMap(([kind, entries]) =>
                  Object.values(entries ?? {}).map(entry => ({
                    kind,
                    slug: entry.slug,
                    own: entry.tableName,
                  }))
                )[0];
                try {
                  const preview = await previewDesiredSchema(args);
                  // Only an operation on the entity's own tables (its table,
                  // its translations, its junctions): every preview also
                  // reports the plugin and app tables, which are not it.
                  const own = asked?.own;
                  if (
                    asked &&
                    own &&
                    preview.operations.some(operation => {
                      // The pipeline's own reading of the table an operation
                      // targets (a rename by its source).
                      const table = operationTargetTable(operation);
                      return (
                        table !== null &&
                        (table === own || table.startsWith(`${own}_`))
                      );
                    })
                  ) {
                    markNotInLine(asked.kind, asked.slug);
                  }
                  return preview;
                } catch (error) {
                  if (asked) markNotInLine(asked.kind, asked.slug);
                  throw error;
                }
              },
            },
          });
        }

        // Boot-time auto-apply for code-first schema changes (dev only).
        // Shared with `route-handler/auth-handler.ts:ensureServicesInitialized`
        // so the same behavior applies whether the first request hits
        // the direct API or the route-handler dispatcher path.
        await runBootTimeApplyIfDev({ caller: "init" });

        // The production migration phase used to run HERE, and now runs inside
        // `registerServices` before `initializePlugins`. It has to: a plugin's
        // `init()` hook otherwise queries a database whose pending migrations
        // have not been applied, and with plugin-owned tables that is a query
        // against a table nothing has created.
        //
        // It is still NOT failure-safe, deliberately. Ordinary failures are
        // logged and swallowed; a boot that could not establish whether
        // migrations ran THROWS, because serving a schema nobody verified is
        // worse than not starting.

        // A development start seeds the permissions and roles BEFORE
        // getNextly() resolves, as the request-path boot already does. Left to
        // run in the background, a serverless instance could be frozen after
        // its first response with a role's permissions half-written. The
        // seeding writes only what differs, so an unchanged boot pays for its
        // reads alone. Next.js's `after()` would not do: it can only be called
        // inside a request, and getNextly() also runs from instrumentation and
        // scripts.
        //
        // A production start seeds nothing: the permissions, the roles and
        // their grants arrive through `nextly migrate` and a plugin's install
        // and uninstall, so a build older or newer than the one that migrated
        // the database cannot change them, and the start's statements do not
        // grow with the number of entities.
        if (!isProductionStart()) await seedPermissionsAndRolePresets();
        releaseSeeding();
        // The merged user fields too, before getNextly() resolves: a request
        // served before they load sees the code's user fields alone. Read only
        // in production (`provisionUserFieldsAtStart`).
        await provisionUserFieldsAtStart();

        // What this development start brought in line, for the next to skip. Written only when it
        // differs from what is recorded, so a start with nothing changed writes nothing here.
        await recordStartFingerprints(adapter, getService("logger"));

        // The remaining post-initialisation tasks (templates, code-field sync,
        // and the like) run in the background so that getNextly() returns as
        // soon as the database is ready. Each is idempotent and catches its own
        // errors.
        // Kept, so `startSettled` can tell when this work has finished. Begun
        // once this start has handed its instance over, not inside it: on
        // SQLite, whose driver blocks, a task begun here would run its first
        // statements before getNextly() resolved, on the start's own time.
        globalForInit.__nextly_postInitTasks = afterThisStart(runPostInitTasks);
      } else {
        // Registered by the request-path boot, which may still be seeding: wait
        // for it, so this boot does not serve before the roles are written.
        await awaitBootSeeding();
      }

      // Get the Direct API instance and build the singleton from it.
      const directAPI = getDirectAPI();
      const instance = buildNextlyInstance(directAPI);

      globalForInit.__nextly_cachedInstance = instance;

      // F1 PR 2: open the HMR WebSocket lazily after first init succeeds.
      // ensureHmrListener is idempotent and gated on NODE_ENV / the
      // NEXTLY_DISABLE_HMR escape hatch, so this is safe to call here
      // even when the consumer is running tests or in production.
      ensureHmrListener();

      return instance;
    } finally {
      try {
        // The `onReady` pass this start held, where a step before its apply
        // failed and never ran it: no plugin is left started but never ready.
        // Before the seeding is released, so nothing is served before it.
        if (readyHeld) {
          const { readyPluginsAfterBootApply } = await import("./di/register");
          await readyPluginsAfterBootApply();
        }
      } finally {
        releaseSeeding?.();
        // Always clear the in-flight promise so future calls use the cached
        // instance (or retry on failure).
        clearStart();
      }
    }
  });

  // Publish the Promise before we await it so any concurrent getNextly()
  // calls that arrive while we are still in registerServices() will join
  // this Promise rather than starting a new one.
  publishStart(initPromise);
  // A failed start leaves its complete options for `getCachedNextly` to
  // start again with; a start that succeeds clears them. Observed on a branch
  // of its own, so the rejection still reaches every caller awaiting
  // `initPromise`.
  initPromise.then(
    () => {
      globalForInit.__nextly_failedStartOptions = undefined;
      globalForInit.__nextly_stopped = true;
    },
    () => {
      globalForInit.__nextly_failedStartOptions = options;
    }
  );

  return initPromise;
}

/**
 * Wait until Nextly has started, for a reader that needs the services: wait
 * for a start in flight, then, when it failed and left nothing registered,
 * start again with the failed start's options. Resolves without starting
 * anything when nothing was started or the services are registered, so the
 * reader's own check (`requireNextly()`, say) answers as it always has. A
 * retry that fails rejects with its own error, which says what is wrong.
 *
 * The start-up hook no longer waits for its start, so a failed one leaves no
 * caller to begin it again: without this, a worker whose readers only wait
 * would refuse every read until something else started Nextly. Only a failed
 * start is retried, never the app's registered start, so a reader running
 * while `next build` prerenders opens no database it did not open before.
 *
 * @internal
 */
export async function awaitStartOrRetry(): Promise<void> {
  await awaitStartInFlight();
  // A development start registered from a request runs its plugins' `onReady`
  // after its schema apply, once the services already read as registered:
  // wait for that pass too, so a reader never writes before a plugin's hooks.
  await awaitPluginsReady();
  if (isServicesRegistered()) return;
  const failed = globalForInit.__nextly_failedStartOptions;
  if (failed !== undefined) await getNextly(failed);
}

/**
 * Registers how the app starts Nextly, for a read that finds it not started.
 *
 * `getCachedNextly` runs `start` only when nothing has started, nothing is
 * starting and no failed start is left to retry, so nothing starts eagerly:
 * an app page that calls `getNextly` with its own options first is the start
 * that counts. It exists for a read made before anything started Nextly,
 * such as a root layout's `<SiteCode>` on `/_not-found` while `next build`
 * prerenders, where `instrumentation.ts` does not run. An app's
 * `src/nextly/cached-read.ts` registers `() => getNextly({ config })`; an app
 * that passes `getNextly` more than its config passes the same options here.
 * A later registration replaces an earlier one.
 *
 * @public
 */
export function registerNextlyStart(start: () => Promise<Nextly>): void {
  globalForInit.__nextly_start = start;
}

/**
 * The already-initialised Nextly instance, waiting for boot to settle first.
 *
 * ## Which of the three to reach for
 *
 * `getNextly({ config })` from `nextly` INITIALISES. It takes the config, is
 * idempotent and cached, and is correct whether or not anything has booted. An
 * application reaches for this one.
 *
 * This function READS what has already booted, and waits. It takes no config,
 * so it is what to use where the config is not in scope, and it is async, so it
 * can await the boot migration gate rather than refusing while that gate is
 * still open. Nextly's own API handlers under `src/api/*` use it, and so does
 * plugin code doing server work outside a route, where there is no
 * `ctx.services` to reach through. A plugin should import it from
 * `@nextlyhq/plugin-sdk`, which is the surface plugin compatibility is governed
 * on. It is `@experimental` there today, so it carries no promise yet; what the
 * SDK gives is that the promise, when it comes, is made about that import path
 * and not about core's internal layout.
 *
 * `requireNextly()` from `nextly/runtime` also reads, but SYNCHRONOUSLY, so it
 * cannot wait and asserts instead: it throws when the migration gate has not
 * settled. Correct inside a request lifecycle, where boot is already proven.
 *
 * Throws when nothing has registered. The usual fix is an `instrumentation.ts`
 * that calls `createRegister(config)`, so init runs once per worker before the
 * first request.
 *
 * ## Why this is published from the Node-safe root
 *
 * Importing `nextly/runtime` pulls `next/*` into the module graph, because that
 * is the entry allowed to reach for it. This function needs none of it, and its
 * callers include a plugin whose code is bundled for the browser and a CLI that
 * runs outside a request. Publishing it there would drag Next.js into both.
 *
 * What that does NOT buy is avoiding the dependency: `next` is the one peer
 * this package does not mark optional, so a consumer installs it whichever
 * subpath they import. The boundary is about what a module GRAPH pulls in, not
 * about what a package manager resolves.
 *
 * @public
 */
export async function getCachedNextly(): Promise<Nextly> {
  let instance: Nextly | undefined;
  try {
    instance = await startedOrStarting();
  } catch (error) {
    // Recorded, so a reader can tell later that Nextly could not be started
    // (`errors/unavailable`), whatever the error's own shape says. A value
    // that is not an object cannot be recorded, so it is made an error
    // carrying it first. The start-wait guard's refusal is a caller's
    // mistake, not a start that failed, and is thrown as it is: recorded, it
    // would read as Nextly unavailable while the start itself succeeds.
    if (isStartWaitRefusal(error)) throw error;
    if (typeof error === "object" && error !== null) {
      markStartFailure(error);
      throw error;
    }
    const failure = NextlyError.internal({ logContext: { rejection: error } });
    markStartFailure(failure);
    throw failure;
  }
  if (instance !== undefined) return instance;

  // Nothing has started and nothing can be: no start was made, so this is
  // not recorded as a start that failed.
  throw NextlyError.configuration({
    logMessage:
      "getCachedNextly() called before initialization. Ensure " +
      "`getNextly({ config })` (or `createRegister(config)` from " +
      "instrumentation.ts) has run at least once before any internal " +
      "handler executes. See https://nextlyhq.com/docs/getting-started.",
  });
}

/**
 * The started Nextly, waiting for a start in flight or making one where one
 * can be made; undefined where nothing has started and nothing can start it.
 * Rejects with the start's own error when a start fails.
 */
async function startedOrStarting(): Promise<Nextly | undefined> {
  // Before ANY return, including the cached one. Everything below keys off
  // `isServicesRegistered()`, which says nothing about whether this process's
  // boot migrations allowed it to serve. Awaiting rather than testing means a
  // caller racing a boot that is still migrating waits for its answer, and a
  // process that refused keeps refusing.
  await awaitBootMigrations();

  if (globalForInit.__nextly_cachedInstance) {
    return globalForInit.__nextly_cachedInstance;
  }
  // Concurrent first-call: another caller is mid-init; share their Promise.
  // Each branch from here that waits for a start not finished first refuses
  // to from inside an open transaction, which would sit idle holding its
  // locks meanwhile (`refuseStartWaitInsideTransaction`). The branches that
  // read a finished start (cached, or built from registered services) wait
  // for nothing and are not refused.
  const inFlight = startInFlight();
  if (inFlight) {
    refuseStartWaitInsideTransaction("getCachedNextly()");
    return inFlight;
  }

  // A registration begun without `getNextly` (a route's request-path boot, or
  // `createTestNextly`) is still running: work a plugin started during it
  // without awaiting it, such as a seed begun in `onReady`, waits for it here
  // as it would for `getNextly`'s start, and reads the instance once it is
  // done. A registration that fails rejects, with its own error.
  const registering = registrationInFlight();
  if (registering !== undefined && !isServicesRegistered()) {
    refuseStartWaitInsideTransaction("getCachedNextly()");
    await registering;
    if (globalForInit.__nextly_cachedInstance) {
      return globalForInit.__nextly_cachedInstance;
    }
  }

  // Fallback path: services may have been registered via
  // `registerServices()` directly (e.g. from `createDynamicHandlers`'s
  // `ensureServicesInitialized` in routeHandler.ts) without ever
  // calling the public `getNextly({ config })` factory. In that case
  // the DI container has services but the public Nextly singleton was
  // never built. Build it now from whatever config is reachable so
  // internal API handlers that only need `getService(...)` keep
  // working. This means BOTH paths converge on the same cached
  // Nextly instance, so a later `getNextly({ config })` call from
  // user code returns the same singleton.
  if (isServicesRegistered()) {
    const instance = buildNextlyInstance(getDirectAPI());
    globalForInit.__nextly_cachedInstance = instance;
    return instance;
  }

  // A start was made and failed, leaving nothing to read and nothing in
  // flight: start again with the same complete options, so a worker recovers
  // once what failed it (the database, say) is back, rather than refusing
  // every read until it restarts. A start that fails again rejects with its
  // own error, which says what is wrong.
  const failedStart = globalForInit.__nextly_failedStartOptions;
  if (failedStart !== undefined) {
    refuseStartWaitInsideTransaction("getCachedNextly()");
    return getNextly(failedStart);
  }

  // Nothing has started: start Nextly the way the app registered, so a read
  // made before any page started it (the root layout's `<SiteCode>` on
  // `/_not-found` while `next build` prerenders, where instrumentation does
  // not run) finds it starting. Only here, after every other path, so an app
  // page that calls `getNextly` with its own options first is the start that
  // counts.
  // Not after a shutdown, until the app starts Nextly again itself.
  const start = globalForInit.__nextly_start;
  if (start !== undefined && globalForInit.__nextly_stopped !== true) {
    refuseStartWaitInsideTransaction("getCachedNextly()");
    return start();
  }

  return undefined;
}

/**
 * Create a Next.js instrumentation `register` function for Nextly.
 *
 * This is the recommended way to initialize Nextly via Next.js's
 * `instrumentation.ts` hook, which runs **once** in each server worker
 * process before the first request is handled. It begins `getNextly()` and
 * returns without waiting for it, so the server answers requests that need no
 * database (the admin page, static files) while Nextly starts. A request that
 * needs the database waits for this same start rather than beginning another,
 * and a start that fails is logged and begun again by the next such request.
 *
 * @param config - Pre-loaded Nextly configuration from `nextly.config.ts`.
 *                 Pass the default export of your config file so storage
 *                 plugins and collections are registered on startup.
 * @returns An async `register()` function that satisfies the Next.js
 *          instrumentation contract.
 *
 * @example
 * ```typescript
 * // instrumentation.ts  (project root)
 * import { createRegister } from 'nextly';
 * import nextlyConfig from './nextly.config';
 *
 * export const register = createRegister(nextlyConfig);
 * ```
 *
 * @param host - What the app's own `instrumentation.ts` knows about the Next.js
 *               build it runs in. `cacheComponents` is the value Next.js
 *               inlines there for `process.env.__NEXT_CACHE_COMPONENTS`. With
 *               it on, a cached read finding no `"use cache"` read function
 *               registered is said once, naming the file to add. With it off,
 *               or not passed, Nextly warns once at start: it supports only
 *               Cache Components on. `buildSchemaVersion` is the value
 *               Next.js inlines there for
 *               `process.env.NEXTLY_BUILD_SCHEMA_VERSION`, which `withNextly`
 *               sets: the build's newest migration, which a production start
 *               compares with the database's schema version. Not passed, the
 *               start reads the variable from its own environment, which only
 *               `next start` has.
 */
export function createRegister(
  config: SanitizedNextlyConfig,
  host: RegisterHost = {}
): () => Promise<void> {
  // Not `async`: it awaits nothing, since it begins the start and returns.
  // Run inside the promise, so a throw from the steps before the start still
  // reaches Next.js as a rejection, as it did when this waited for the start;
  // the start is published before the promise Next.js awaits settles.
  return function register(): Promise<void> {
    return Promise.resolve().then(() => beginStart(config, host));
  };
}

/** What the app's `instrumentation.ts` tells `createRegister` about its build. */
export interface RegisterHost {
  cacheComponents?: string | boolean;
  buildSchemaVersion?: string;
}

/** What `register()` does: record the host's settings, then begin the start. */
function beginStart(config: SanitizedNextlyConfig, host: RegisterHost): void {
  // Kept for the cached reads: under Cache Components they go through the
  // app's `"use cache"` function, one that was never registered is said, and
  // their lifetime takes no release bound (`release-cache-window`).
  // Nextly cannot read this itself: Next.js inlines the setting only into
  // code it bundles, and Nextly is a server-external package.
  // `__NEXT_CACHE_COMPONENTS` is an undocumented Next.js internal;
  // `cache-components.test.ts` pins it, so a rename fails loudly there.
  recordCacheComponents(
    host.cacheComponents === undefined
      ? undefined
      : cacheComponentsEnabled(host.cacheComponents)
  );
  // Before Nextly starts, so the line comes first in the server's output.
  warnIfRegisteredWithCacheComponentsOff(host.cacheComponents);
  // Kept for the production start's schema version comparison, which reads
  // it (`buildSchemaVersion`): Next.js inlines the value only into the app's
  // own bundled code, as it does the Cache Components setting above.
  recordBuildSchemaVersion(host.buildSchemaVersion);
  // Begun here and not waited for. Next.js serves nothing until `register()`
  // returns, so waiting would hold every request, the admin page and static
  // files among them, for the whole start: over a minute against a database
  // far from the server. A request that needs the database waits for this
  // same start instead (`init/start-in-flight`), and one that needs none is
  // answered at once. `getNextly` publishes the start before its first
  // `await`, so a request arriving after this returns always finds it.
  getNextly({ config }).catch((error: unknown) => {
    // Said here, because nothing else awaits this start: left unhandled, a
    // failed start would be an unhandled rejection, which ends the process.
    // The start's own options are kept for a retry (`getCachedNextly`), so
    // the next read that needs the database starts Nextly again.
    //
    // A `NextlyError`'s `message` is its public one, which in production is
    // generic; its log message says what happened and, for a failure with a
    // remedy, what to run, on lines of its own. So it is the logged line
    // itself, not a field the console would print with its line breaks
    // escaped.
    if (NextlyError.is(error) && error.logMessage) {
      consoleLogger.error(`Nextly failed to start. ${error.logMessage}`);
      return;
    }
    consoleLogger.error("Nextly failed to start", {
      detail: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * Shutdown the Nextly instance and clean up resources.
 *
 * This will:
 * - Disconnect the database adapter
 * - Clear all service registrations
 * - Reset the cached Nextly instance
 *
 * After calling this, the next call to `getNextly()` will create
 * a new instance with fresh connections.
 *
 * **Use Cases:**
 * - Application shutdown (SIGTERM/SIGINT handlers)
 * - Testing (reset between tests)
 * - Hot reload scenarios
 *
 * @example
 * ```typescript
 * // Graceful shutdown on process signals
 * process.on('SIGTERM', async () => {
 *   await shutdownNextly();
 *   process.exit(0);
 * });
 *
 * process.on('SIGINT', async () => {
 *   await shutdownNextly();
 *   process.exit(0);
 * });
 * ```
 *
 * @example
 * ```typescript
 * // In tests
 * afterEach(async () => {
 *   await shutdownNextly();  // Clean up between tests
 * });
 *
 * test('creates a post', async () => {
 *   const nextly = await getNextly(testConfig);
 *   const post = await nextly.collections.create('posts', data, context);
 *   expect(post).toBeDefined();
 * });
 * ```
 *
 * @example
 * ```typescript
 * // Using the instance method
 * const nextly = await getNextly(config);
 *
 * // Later...
 * await nextly.shutdown();  // Or use shutdownNextly()
 * ```
 */
export async function shutdownNextly(): Promise<void> {
  // A shut-down process is not one to start again on its next read. The
  // registered start stays: it says how the app starts, not that it did.
  globalForInit.__nextly_failedStartOptions = undefined;
  // A start still running when the process is told to stop (the start-up hook
  // no longer waits for its start) would otherwise finish after this returns,
  // reopening the database and plugins just shut down. Waited for, then shut
  // down with the rest.
  await awaitStartInFlight();
  // Again after the wait: a start that failed while it was waited for has left
  // its options for a retry, and a read after this shutdown must not make it.
  // Stopped either way, so no read runs the app's registered start either.
  globalForInit.__nextly_failedStartOptions = undefined;
  globalForInit.__nextly_stopped = true;
  if (globalForInit.__nextly_cachedInstance) {
    await globalForInit.__nextly_cachedInstance.shutdown();
  }
}

/**
 * The field groups a start's drift check previews, each under the table its registry row names
 * (`driftCheckFieldGroups`). Where the registry cannot be read, which table a group is in is not
 * known, and its preview is left out rather than made of a guessed name.
 */
async function fieldGroupsForDriftCheck(
  adapter: RegistryReadAdapter,
  groups: Parameters<typeof driftCheckFieldGroups>[0]
): Promise<ReturnType<typeof driftCheckFieldGroups>> {
  if (groups.length === 0) return [];
  const { readStoredFieldGroupTables } = await import(
    "./domains/field-groups/services/field-group-stored-tables"
  );
  const stored = await readStoredFieldGroupTables(adapter);
  return stored.usable ? driftCheckFieldGroups(groups, stored) : [];
}
