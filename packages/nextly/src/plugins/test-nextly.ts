/**
 * `createTestNextly` — the integration harness.
 *
 * Boots a REAL Nextly instance (not mocks), running the full plugin lifecycle
 * (resolve → setup → schema sync → init), so plugin authors and the framework
 * can integration-test hooks, events, and lifecycle. Lives in core and is
 * re-exported from `@nextlyhq/plugin-sdk/testing`.
 *
 * In-memory SQLite by default, which needs no server and no cleanup. Pass
 * `dialect` to boot against PostgreSQL or MySQL instead: that instance gets a
 * database of its own, dropped when it is destroyed. Column types, default
 * expressions, and JSON handling differ enough between dialects that SQLite
 * alone will not reveal a defect in any of them.
 *
 * @module plugins/test-nextly
 */

import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CollectionConfig } from "../collections/config/define-collection";
import { createAdapter } from "../database/factory";
import {
  createDatabaseStatement,
  dropDatabaseStatement,
  type ProvisionableDialect,
} from "../database/test-database-ddl";
import {
  clearServices,
  type NextlyServiceConfig,
  registerServices,
  shutdownServices,
} from "../di/register";
import { getService } from "../di/service-access";
import { Nextly, resetNextlyInstance } from "../direct-api/nextly";
import { resetEmailProviderRegistry } from "../domains/email/services/email-provider-registry";
import { forgetSiteEnvironmentDecisions } from "../domains/environments/current";
import { normalizeLocalization } from "../domains/i18n/config/normalize";
import type {
  LanguageAddressRule,
  LocalizationConfig,
} from "../domains/i18n/config/types";
import { clearActiveExtensionSchema } from "../domains/schema/extension/active-schema";
import type { SchemaHook } from "../domains/schema/extension/draft";
import { clearFieldTypes } from "../domains/schema/field-types/field-type-registry";
import {
  refreshEndpointPresence,
  resetWebhookActivation,
} from "../domains/webhooks/recording-activation";
import { resetWebhookRecordingPolicy } from "../domains/webhooks/recording-policy";
import type { AdminDashboardConfig } from "../domains/widgets/declaration/dashboard";
import { NextlyError } from "../errors/nextly-error";
import type { EventBus } from "../events/event-bus";
import { getEventBus, resetEventBus } from "../events/event-bus";
import type { FieldGroupConfig } from "../field-groups/config/types";
import { resetFilterRegistry } from "../filters";
import { getHookRegistry, resetHookRegistry } from "../hooks/hook-registry";
import type { HookRegistry } from "../hooks/hook-registry";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../init/schema-snapshot-cache";
import { seedPermissionsAndRolePresets } from "../init/seed-permissions";
import {
  clearStart,
  publishStart,
  startInFlight,
} from "../init/start-in-flight";
import { companionReadinessWarmedForTests } from "../init/warm-companion-readiness";
import { resetDispatcherForTests } from "../route-handler/auth-handler";
import type { Logger } from "../services/shared";
import { _resetEnvCache } from "../shared/lib/env";
import type {
  AdminEnvironmentConfig,
  SecurityConfig,
} from "../shared/types/config";
import type { SingleConfig } from "../singles/config/types";
import { getImageProcessor } from "../storage/image-processor";
import type { StoragePlugin } from "../storage/types";

import {
  PG_ABORTED_TRANSACTION_SQLSTATE,
  isAbortedTransactionError,
  recordAbortedTransaction,
} from "./aborted-transaction-sightings";
import type { PluginPermission } from "./contributions";
import { namingTestConsentOption, type PluginConsent } from "./plugin-consent";
import type { PluginDefinition } from "./plugin-context";
import { resetPluginRouteRegistry } from "./routes/route-registry";
import { clearPluginServices } from "./services/plugin-services-registry";
import { clearPluginSubscriptions } from "./subscription-tracker";
import {
  migrateForTest,
  rememberStartedPlugins,
} from "./test-plugin-migrations";

type TestAdapter = Awaited<ReturnType<typeof createAdapter>>;

/** The dialects a test instance can boot on. */
export type TestDialect = "sqlite" | "postgresql" | "mysql";

/**
 * The environment variable naming the SERVER each non-SQLite dialect connects
 * to. The database in that URL is only used to reach the server: every boot
 * creates and drops its own.
 */
const DIALECT_SERVER_URL_ENV = {
  postgresql: "TEST_POSTGRES_URL",
  mysql: "TEST_MYSQL_URL",
} as const;

/**
 * Which dialects this process is CONFIGURED to boot on.
 *
 * SQLite is always included — it runs in memory with no server. The others are
 * included when their server URL is set, so a suite can cover every dialect a
 * developer has configured without failing on the ones they have not.
 *
 * Configured is not the same as reachable, and this deliberately does not
 * probe: a URL pointing at a stopped container is still reported, and the
 * suite will fail against it rather than skip. That is the intended outcome —
 * a dialect someone asked for and cannot reach is a broken environment, and
 * silently skipping it is how the gaps this harness exists to close were
 * hidden in the first place.
 */
export function getConfiguredTestDialects(): TestDialect[] {
  const configured: TestDialect[] = ["sqlite"];
  for (const dialect of ["postgresql", "mysql"] as const) {
    if (process.env[DIALECT_SERVER_URL_ENV[dialect]]) configured.push(dialect);
  }
  return configured;
}

/**
 * Read the driver's text off an unknown thrown value, for the recorded sighting.
 *
 * Only the two shapes that can actually carry it. Anything else is not a database error, and
 * stringifying it would produce "[object Object]" rather than a message worth reporting. The
 * message is what gets shown to whoever has to find the swallowed error; whether the value counts
 * as an abort at all is decided structurally by `isAbortedTransactionError`.
 */
function driverMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string"
    ? error
    : `aborted transaction reported without a readable message (SQLSTATE ${PG_ABORTED_TRANSACTION_SQLSTATE})`;
}

/**
 * The savepoint pair the abort probe needs from a transaction context.
 *
 * Both optional on the interface, and only implemented where the dialect has savepoints —
 * PostgreSQL being the one that matters here, since it is the only dialect that poisons a
 * transaction in the first place.
 */
interface AbortProbeContext {
  savepoint?: (name: string) => Promise<void>;
  releaseSavepoint?: (name: string) => Promise<void>;
}

/**
 * Fixed name, distinctive enough not to collide with a savepoint a test took itself. Created and
 * released immediately, so nesting cannot leave more than one of these outstanding.
 */
const ABORT_PROBE_SAVEPOINT = "nextly_abort_probe";

/**
 * Ask the transaction for one more statement to find out whether it is still usable.
 *
 * PostgreSQL marks a transaction aborted the moment a statement in it fails and keeps it that
 * way until COMMIT or ROLLBACK. A COMMIT on an aborted transaction is accepted and silently
 * downgraded to a rollback, so a callback that catches its own failure and returns normally
 * leaves `transaction()` resolving over a transaction that discarded every write. From outside,
 * one more statement is the only thing that reveals it: the aborted state answers, because the
 * error that caused it is gone.
 *
 * The statement is a savepoint rather than a `SELECT`, for two reasons. An aborted transaction
 * rejects `SAVEPOINT` with the same code it rejects everything else by, so it answers the question
 * just as well — and it goes through the adapter's own method, which keeps this file free of the
 * SQL string a shipped module has no business carrying. On a healthy transaction the savepoint is
 * released immediately, leaving nothing behind.
 *
 * A probe failure that is NOT the abort signature propagates. The probe is meant to observe the
 * transaction rather than change it, and a statement of its own that fails has changed it: the
 * transaction is now aborted because of this query, and reporting success would be a lie.
 */
async function probeForAbortedTransaction(
  ctx: AbortProbeContext
): Promise<void> {
  if (typeof ctx?.savepoint !== "function") return;
  try {
    await ctx.savepoint(ABORT_PROBE_SAVEPOINT);
  } catch (error) {
    if (isAbortedTransactionError(error)) {
      recordAbortedTransaction(driverMessage(error));
      // Left to resolve or reject as it would have. The callback caused this, and changing the
      // outcome would change the path under test; the recorded sighting is what fails the test.
      return;
    }
    // Anything else means the probe itself broke the transaction — a `statement_timeout` from the
    // `timeoutMs` option is the realistic case. PostgreSQL would then accept the COMMIT as a
    // rollback and the call would resolve having discarded every write, so swallowing this would
    // manufacture exactly the silent loss the guard exists to catch.
    throw error;
  }
  // Reached only when the transaction was healthy, so the savepoint exists and releasing it is
  // what leaves the transaction exactly as the callback left it.
  await ctx.releaseSavepoint?.(ABORT_PROBE_SAVEPOINT);
}

/**
 * Wrap an adapter so a transaction left in PostgreSQL's aborted state is recorded.
 *
 * An existence check is easy to write as "run a query and catch the failure". That is a valid
 * probe on SQLite and MySQL and a transaction-killer on PostgreSQL: the check catches its own
 * error, reports "absent", and every later statement in the same transaction fails. The symptom
 * then surfaces far from its cause, and on one dialect only.
 *
 * Two places can see it and both are needed. An abort that propagates out of `transaction()` is
 * caught below. An abort that never escapes — because the callback swallowed it and returned
 * normally, which is what the bulk write paths do for per-item errors while `stopOnError` is
 * false — cannot reach that catch, and is found instead by probing the context once the callback
 * resolves.
 *
 * Recording is all this does. The assertion lives in the shared setup file so it covers every
 * integration test without each one opting in, and control flow is deliberately left alone:
 * turning a resolved transaction into a rejected one would change the path under test.
 *
 * One case stays uncovered: a callback that swallows the poisoning error and then throws
 * something unrelated. The probe cannot run, and the outer catch sees only the substitute, so
 * the sighting is lost — but that failure is at least loud, because the substitute propagates.
 */
const GUARDED = Symbol.for("nextly.abortedTransactionGuardInstalled");

/** The adapter's dialect, as it reports it; undefined where it reports none. */
function dialectOf(adapter: unknown): string | undefined {
  const reporting = adapter as {
    dialect?: unknown;
    getCapabilities?: () => { dialect?: unknown };
  };
  const dialect =
    typeof reporting.getCapabilities === "function"
      ? reporting.getCapabilities().dialect
      : reporting.dialect;
  return typeof dialect === "string" ? dialect : undefined;
}

function guardAgainstAbortedTransactions<T extends TestAdapter>(adapter: T): T {
  // An adapter can be handed to `createTestNextly` more than once — that is how a test keeps an
  // in-memory database alive across boots. Wrapping the wrapper would nest a probe per boot, so a
  // single abort would report two, three, four times and each transaction would pay for every
  // boot that ever happened.
  const marker = adapter as unknown as Record<symbol, boolean>;
  if (marker[GUARDED]) return adapter;

  // Only PostgreSQL leaves a transaction aborted after a failed statement, so only there is
  // there anything to record. Probing elsewhere can break a healthy transaction instead: on
  // MySQL a schema statement commits the transaction it runs in, the probe's savepoint is gone
  // by the time it is released, and a migration that applied would be reported as failed.
  if (dialectOf(adapter) !== "postgresql") return adapter;

  const originalTransaction = adapter.transaction?.bind(adapter);
  if (!originalTransaction) return adapter;
  // MySQL never poisons a transaction, so it has nothing for the probe to find, and the probe
  // would break it: MySQL commits a transaction before a statement that changes a table's shape,
  // and the savepoints go with it, so a callback that dropped a table leaves the probe's release
  // naming a savepoint that no longer exists. SQLite keeps such statements inside the
  // transaction, so it is probed as before.
  const probes = adapter.getCapabilities().dialect !== "mysql";
  const wrapped = async (...args: unknown[]): Promise<unknown> => {
    const [callback, ...rest] = args;
    // Probe on the context the callback itself used, so the question reaches the transaction
    // that may have been poisoned rather than a fresh connection from the pool.
    const instrumented =
      probes && typeof callback === "function"
        ? async (ctx: AbortProbeContext): Promise<unknown> => {
            const result = await (
              callback as (c: AbortProbeContext) => Promise<unknown>
            )(ctx);
            await probeForAbortedTransaction(ctx);
            return result;
          }
        : callback;
    try {
      return await (
        originalTransaction as (...a: unknown[]) => Promise<unknown>
      )(instrumented, ...rest);
    } catch (error) {
      if (isAbortedTransactionError(error)) {
        recordAbortedTransaction(driverMessage(error));
      }
      throw error;
    }
  };
  (adapter as { transaction: unknown }).transaction = wrapped;
  marker[GUARDED] = true;
  return adapter;
}

export interface CreateTestNextlyOptions {
  /**
   * Boot against a real database server instead of in-memory SQLite.
   *
   * A dedicated database is created for this instance and dropped by
   * `destroy()`, because the shared test database is written to by every other
   * suite in the run and cannot answer a question about schema state. Requires
   * the dialect's server URL (`TEST_POSTGRES_URL` / `TEST_MYSQL_URL`) unless
   * `serverUrl` is given; check `getConfiguredTestDialects()` to skip
   * cleanly when it is not configured.
   *
   * Ignored when `adapter` is supplied: that adapter is used as given, and
   * nothing is provisioned or dropped for it. Note that `destroy()` still
   * disconnects it, as it always has — supplying an adapter chooses the
   * connection, not its lifetime.
   */
  dialect?: TestDialect;
  /**
   * Server to create the throwaway database on, overriding the environment
   * variable for `dialect`. The database named in it is only used to connect.
   */
  serverUrl?: string;
  /**
   * The PostgreSQL schema the installation lives in, as `db.postgres.schema`
   * gives it: the provisioned adapter is built on it and the config names it.
   * Only meaningful with `dialect: "postgresql"`.
   */
  postgresSchema?: string;
  /** Plugins to boot (their full lifecycle runs). */
  plugins?: PluginDefinition[];
  /**
   * Storage plugins, as `storage` in `nextly.config.ts` lists them: for a test
   * whose collections need storage of their own, such as private files.
   */
  storagePlugins?: StoragePlugin[];
  /**
   * @experimental What the app lists plugins for, as `db.rawSqlPlugins` does
   * in `nextly.config.ts`. Absent, nothing is listed, as in an app that lists
   * nothing: a plugin declaring `rawSql` then refuses the boot, and the
   * refusal names this option and the value to pass.
   */
  pluginConsent?: PluginConsent;
  /** Code-first collections to register (tables created on the in-memory DB). */
  collections?: CollectionConfig[];
  /**
   * Widgets the site declares itself, as `admin.dashboard.widgets` in a site
   * config: booted through the same path, so a site's widget can be tested
   * without wrapping it in a plugin.
   *
   * @experimental Until the widget SDK's test helpers settle.
   */
  widgets?: AdminDashboardConfig["widgets"];
  /**
   * The site's own name for its environment and the safety defaults its
   * config changes, as `admin.environment` in a site config: read as a start
   * reads them, so a test can check what a changed default does.
   *
   * @experimental With the environments.
   */
  environment?: AdminEnvironmentConfig;
  /** Code-first singles. */
  singles?: SingleConfig[];
  /** Code-first field groups. */
  fieldGroups?: FieldGroupConfig[];
  /**
   * The workflows the configuration lists (`defineConfig({ workflows })`), which a Schema Builder
   * collection or Single may name whether or not the code attaches them.
   */
  workflows?: NonNullable<NextlyServiceConfig["workflows"]>;
  /** Content-localization config (i18n). Normalized and wired so localized reads resolve. */
  localization?: LocalizationConfig;
  /** How each language's public address is formed, as an app declares it. */
  languageAddresses?: LanguageAddressRule;
  /**
   * The config's `db` block, for a test of where the Schema Builder's
   * definition file and migrations go: both paths resolve below `basePath`.
   * Absent, the defaults (`./ui-schema.json`, `./migrations`).
   */
  db?: {
    migrationsDir?: string;
    uiSchemaFile?: string;
    /** Apply pending migrations at a production start, as `db.runMigrationsOnBoot` does. */
    runMigrationsOnBoot?: boolean;
    /** The app's schema hooks, as `db.schema.extend` declares them. */
    schema?: { extend?: SchemaHook[] };
    /** What transactions through REST and the Direct API are held to (`db.transactionBounds`). */
    transactionBounds?: { idleMs?: number; lockWaitMs?: number };
  };
  /**
   * The configuration's `experimental.perLanguageStorage`, which chooses no layout any longer:
   * every installation keeps its translatable fields per language. Set, the start warns that it
   * is deprecated. A test standing in for an earlier release uses `setPerLanguageStorage` instead.
   *
   * @deprecated Has no effect but the warning.
   */
  perLanguageStorage?: boolean;
  /** Override the adapter (defaults to a fresh in-memory SQLite adapter). */
  adapter?: TestAdapter;
  /**
   * Start on a database the test provisioned (`provisionTestDatabase`), as a
   * site starts on its own: the instance connects to it with an adapter of its
   * own, and points the environment at it for its life. `destroy()` closes
   * that adapter and leaves the database for the test's own `release`, so a
   * `nextly` command can run against it next, and another instance can start
   * on it after. Not with `adapter` or `dialect`, which choose a database too.
   *
   * @experimental With `provisionTestDatabase`.
   */
  database?: TestDatabase;
  /** Override the logger (defaults to a near-silent test logger). */
  logger?: Logger;
  /** The app's `security` block, as `nextly.config.ts` would give it. */
  security?: SecurityConfig;
  /** The app's own custom permissions, as `nextly.config.ts` would declare them. */
  permissions?: PluginPermission[];
  /** An app's password hasher, as `getNextly()` takes it. */
  passwordHasher?: NextlyServiceConfig["passwordHasher"];
  /** The app's `rateLimit` block, sanitized as `defineConfig` leaves it. */
  rateLimit?: NextlyServiceConfig["rateLimit"];
  /**
   * Run the seeding a real boot runs once its services are registered, as
   * `getNextly()` runs it: every permission the config's collections, Singles
   * and plugins declare, the preset roles, the Public role and what boot
   * grants it, plugins' `publicGrants` included. For a test that needs the
   * Public role a real boot makes, since a visitor holds what that role
   * grants and nothing without it. Off by default, so a test that makes its
   * own roles meets no preset of the same slug.
   */
  seedPublic?: boolean;
  /**
   * Boot as a command that starts the site only to run plugin hooks (`nextly migrate`,
   * `nextly plugins install`) does, so plugins read `ctx.startPurpose` as `plugin-hooks`. Left
   * out, the instance starts as a site that serves, or as `next build` inside one.
   *
   * @experimental
   */
  startPurpose?: "plugin-hooks";
  /**
   * Lay the database down as an install's `nextly migrate` does, then start
   * as production starts. Before the start, core's tables are reconciled and
   * each plugin in `plugins` that ships migration modules has them applied
   * through the command's runner, and is recorded as installed, as
   * `nextly plugins install` records it (`applyPluginMigrations`). `through`
   * stops a plugin at the module it names, by plugin name; a name that is not
   * one of the plugin's modules is refused before anything is applied. A
   * plugin stopped short still declares the version its newest module ends
   * at, so its start is refused as behind (below), which is what a test of
   * that refusal wants. To start as an earlier release stood, give the plugin
   * as that release shipped it: its earlier modules, and the version they end
   * at.
   *
   * The start is then a production start: the development push is off, so
   * the instance runs on the tables the modules made and nothing else, and a
   * plugin whose declared schema version is ahead of its applied modules is
   * refused as an install's start refuses it (`PLUGIN_SCHEMA_BEHIND`). A
   * collection a plugin contributes is the app's, made by the app's own
   * migrations, which this does not write. Off by default.
   *
   * @experimental Until a second plugin has used it.
   */
  pluginMigrations?: true | { through?: Readonly<Record<string, string>> };
  /**
   * The directory the instance writes generated files under, as
   * `registerServices` takes it: the Builder's migrations go to
   * `src/db/migrations/dynamic` below it. Used as given and left in place.
   *
   * Absent, the instance gets a new temporary directory of its own, removed
   * by `destroy()`, so a test run writes nothing into the working directory.
   */
  basePath?: string;
}

export interface TestNextly {
  /**
   * A trusted direct-API handle for the test's own setup and assertions.
   *
   * The test is trusted server code, so its calls skip access rules unless
   * they say `overrideAccess: false`, as a site's own seeding asks for trust
   * explicitly. It is NOT the handle product code reaches: `getNextly()`,
   * `requireNextly()` and a hook's `req.nextly` are checked by default, so a
   * plugin's or core's own call that relies on trust it never asked for
   * still fails under this harness. Never hand this handle into code under
   * test in place of those; for the checked view a site's code gets, call
   * this one with `overrideAccess: false`, or use `requireNextly()`.
   *
   * Resolved on access, and built apart from the product instance, so reading
   * it registers nothing in the container.
   */
  nextly: Nextly;
  /** Container accessor for inspecting any registered service. */
  getService: typeof getService;
  /** The live hook registry (assert hook registration/execution). */
  hooks: HookRegistry;
  /** The live event bus (assert emissions; call `events.settle()`). */
  events: EventBus;
  /** The underlying adapter (raw DB inspection). */
  adapter: TestAdapter;
  /**
   * The directory this instance writes generated files under: the
   * `basePath` option when one was given, otherwise the temporary directory
   * made for it, which `destroy()` removes.
   */
  readonly basePath: string;
  /** Tear down: run plugin destroy (T9), disconnect, reset all singletons. */
  destroy(): Promise<void>;
}

/**
 * A throwaway database created for one test instance.
 *
 * `release` drops it and puts the environment back. The adapter itself is not
 * disconnected here: `shutdownServices` owns that, and it has to happen before
 * the drop or PostgreSQL refuses to remove a database still being connected to.
 */
interface ProvisionedDatabase {
  adapter: TestAdapter;
  release(): Promise<void>;
}

/**
 * The variables besides `DATABASE_URL` that name a database (`shared/lib/database-url`): the
 * direct URL paired with it, and `POSTGRES_URL` and its own direct URL.
 */
const OTHER_DATABASE_URLS = [
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
] as const;

/**
 * Removes the other variables naming a database for an instance's life, after `snapshotEnv`
 * recorded them: a direct URL left in the environment (from `vercel env pull`, say) is paired
 * with the `DATABASE_URL` a boot sets, so work that connects directly would reach the developer's
 * database rather than the test's.
 */
function withoutOtherDatabaseUrls(): void {
  for (const name of OTHER_DATABASE_URLS) {
    Reflect.deleteProperty(process.env, name);
  }
}

/**
 * Capture the environment variables a boot is about to change, and return the
 * function that puts them back.
 *
 * A variable that was absent has to be removed rather than assigned back:
 * `process.env.X = undefined` stores the string "undefined", and the files that
 * follow in this process would read it as configured. Restoring the variables
 * is not enough on its own either — the validated environment is cached from
 * its first read.
 */
function snapshotEnv(): () => void {
  const previousUrl = process.env.DATABASE_URL;
  const previousDialect = process.env.DB_DIALECT;
  const previousSecret = process.env.NEXTLY_SECRET;
  const previousEnvironment = process.env.NEXTLY_ENV;
  const previousOtherUrls = OTHER_DATABASE_URLS.map(
    name => [name, process.env[name]] as const
  );
  // One-shot. `destroy()` may be called more than once, and a repeat must not
  // reapply a snapshot that has already been honoured — by then the values it
  // holds are stale, and whatever set the environment since (the next test's
  // setup, the next instance) owns it. The same reasoning covers a retried
  // release: the first attempt restored, so the retry has nothing to put back.
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
    if (previousDialect === undefined) delete process.env.DB_DIALECT;
    else process.env.DB_DIALECT = previousDialect;
    if (previousSecret === undefined) delete process.env.NEXTLY_SECRET;
    else process.env.NEXTLY_SECRET = previousSecret;
    if (previousEnvironment === undefined) delete process.env.NEXTLY_ENV;
    else process.env.NEXTLY_ENV = previousEnvironment;
    for (const [name, value] of previousOtherUrls) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else Object.assign(process.env, { [name]: value });
    }
    _resetEnvCache();
  };
}

/**
 * A secret for an instance booted without one, so a test that signs a person
 * in (`runWidgetLoad`) works as written. Random per instance and put back by
 * the instance's environment snapshot; one already set is kept.
 */
function giveTestSecret(): void {
  process.env.NEXTLY_SECRET ??= randomBytes(32).toString("hex");
}

/**
 * The environment of a booted instance's site: production, unless the test
 * names another in `NEXTLY_ENV` before the boot. The environment decides what
 * a site sends (a local site writes its email to the log), and where the
 * database is would otherwise decide it per dialect: a database on this
 * machine makes a site local, and in-memory SQLite, which has no address,
 * production. Put back by the instance's environment snapshot.
 */
function giveTestEnvironment(): void {
  process.env.NEXTLY_ENV ??= "production";
}

/**
 * The secret for a boot on the caller's own adapter (`supplied`), which
 * changes nothing else about the environment: given only when none is set,
 * with a snapshot to put it back by (the one an abandoned instance left, when
 * there is one). A boot that makes its own adapter gives the secret there.
 */
function secretForCallerAdapter(
  supplied: TestAdapter | undefined,
  inherited: (() => void) | undefined
): (() => void) | undefined {
  if (!supplied || process.env.NEXTLY_SECRET !== undefined) return inherited;
  const restore = inherited ?? snapshotEnv();
  giveTestSecret();
  _resetEnvCache();
  return restore;
}

/**
 * What the currently booted instance has done to this process, held here
 * rather than only in its closure.
 *
 * A handle that is never destroyed still owns a database and an environment,
 * and the next `createTestNextly` call can only reach them through this: its
 * defensive reset disconnects the previous adapter, but the previous handle's
 * closure is gone. Without it, an abandoned server-backed instance leaks its
 * database on every recovery, and an abandoned SQLite one leaves `DB_DIALECT`
 * reading `sqlite` for the rest of the run.
 *
 * `provisioned` is set for a server-backed boot (its `release` restores the
 * environment itself); `restoreEnv` is set for a SQLite boot, which changes
 * the environment but provisions nothing. `scratchDir` is the temporary
 * directory made for an instance given no `basePath`.
 */
let active: {
  provisioned?: ProvisionedDatabase;
  restoreEnv?: () => void;
  scratchDir?: string;
} = {};

/**
 * A temporary directory for an instance's generated files.
 *
 * `registerServices` falls back to `process.cwd()` for them, which under a
 * test runner is the package being tested: a Builder save would write its
 * migration into that package's `src/db/migrations/dynamic` and leave it
 * there, and a later boot in that package reads the folder as the app's own.
 */
function makeScratchDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "nextly-test-"));
}

/**
 * Where an instance writes its generated files: the caller's directory as
 * given, or a temporary one the instance owns (`scratchDir`) and removes.
 */
interface InstanceDirs {
  basePath: string;
  scratchDir?: string;
}

async function instanceDirs(given: string | undefined): Promise<InstanceDirs> {
  if (given !== undefined) return { basePath: given };
  const scratchDir = await makeScratchDir();
  return { basePath: scratchDir, scratchDir };
}

/** Remove an instance's temporary directory; gone already counts as removed. */
function removeScratchDir(dir: string | undefined): Promise<void> {
  return dir ? rm(dir, { recursive: true, force: true }) : Promise.resolve();
}

/**
 * Finish the work an instance started and did not await.
 *
 * Boot fires an endpoint-presence read without awaiting it
 * (`di/registrations/register-webhooks.ts`), and plugin event handlers are
 * post-commit and asynchronous. Either can still be in flight when the
 * connection goes away, and the consequences differ by dialect: on MySQL a
 * query reaching a closed pool is raised as an unhandled exception, which ends
 * the whole run; on PostgreSQL the session it holds open makes a later
 * `DROP DATABASE` fail, which the recovery path swallows — leaking the
 * database for good.
 *
 * Handlers settle first: draining them can schedule webhook work, so the
 * presence read has to come after.
 */
async function drainPendingWork(): Promise<void> {
  await getEventBus()
    .settle()
    .catch(() => {});
  await refreshEndpointPresence().catch(() => {});
}

/**
 * Reclaim the database a previous instance left behind, and hand back the
 * environment snapshot it never got to restore.
 *
 * Deliberately not symmetric with `destroy()`. The environment belongs to
 * whoever boots next: a boot that provisions immediately sets its own, and a
 * boot that supplies its own adapter inherits the current one on purpose —
 * restoring here would leave that second kind with no dialect configured at
 * all.
 *
 * Discarding the snapshot instead would strand the process one instance short
 * of where it started: the incoming boot would capture the abandoned
 * instance's `sqlite` as the value to return to, so no later `destroy()` could
 * reach the environment that existed before it. Returning it lets the next
 * instance adopt it and put the process back properly.
 *
 * A provisioned handle restores its own snapshot inside `release`, because the
 * environment it set names a database about to be dropped; only the SQLite
 * path leaves one pending. Best-effort by design — a failed drop is swallowed
 * here rather than blocking the boot that is trying to start.
 */
async function releaseActiveDatabase(): Promise<(() => void) | undefined> {
  const previous = active;
  active = {};
  await previous.provisioned?.release().catch(() => {});
  // The temporary directory goes with the database, on the same terms.
  await removeScratchDir(previous.scratchDir).catch(() => {});
  return previous.restoreEnv;
}

/**
 * A database made on a server for one test, with an adapter on it, and the
 * drop that removes it.
 */
interface ServerDatabase {
  /** The database's address: the server's, with this database's name. */
  url: string;
  adapter: TestAdapter;
  /**
   * Drop the database through the server connection, then close that
   * connection. Safe to call twice; a drop that fails can be tried again.
   */
  drop(): Promise<void>;
}

/**
 * Create a database on `serverUrl` with a name of its own, and connect to it.
 *
 * The one way a test database is made on a server: a boot's own database
 * (`provisionDatabase`) and a test's (`provisionTestDatabase`) both come from
 * here, and differ only in what they do with the environment. `beforeConnect`
 * runs once the database exists and before the adapter on it is made, for a
 * caller that must point the environment at it first. Creating an adapter
 * reads pool settings through the lazy env proxy, whose validation requires
 * `DATABASE_URL` even when the URL is passed explicitly, so the caller sets
 * that and the dialect before calling.
 */
async function createServerDatabase(
  dialect: ProvisionableDialect,
  serverUrl: string,
  options: {
    postgresSchema?: string;
    beforeConnect?: (url: string) => void;
  } = {}
): Promise<ServerDatabase> {
  // Random, not derived from the process id: containers routinely run node as
  // PID 1, so two runners sharing one server would pick the same name and
  // delete each other's database mid-run. Random names are also why nothing
  // is dropped before creating — there is no stale name to clear, and a
  // pre-emptive DROP is exactly the statement that would destroy a peer's
  // database if a name ever did collide.
  const name = `nextly_t_${randomBytes(12).toString("hex")}`;
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${name}`;
  const url = databaseUrl.toString();

  let server: TestAdapter | undefined;
  let databaseExists = false;
  try {
    server = await createAdapter({ type: dialect, url: serverUrl });
    const serverAdapter = server;
    await serverAdapter.executeQuery(createDatabaseStatement(dialect, name));
    databaseExists = true;
    options.beforeConnect?.(url);
    const adapter = await createAdapter({
      type: dialect,
      url,
      ...(options.postgresSchema === undefined
        ? {}
        : { schema: options.postgresSchema }),
    });

    // A handle dropped twice — an explicit cleanup plus an `afterEach` — must
    // not drop the database a second time through a server adapter the first
    // call already disconnected.
    let dropped = false;
    return {
      url,
      adapter,
      async drop() {
        if (dropped) return;
        // Marked dropped only once the drop has actually happened, and the
        // server connection is left open until then. A drop that fails — a
        // transient error, or a session the server still counts as attached —
        // is therefore retryable by a later call, rather than leaking a
        // randomly named database for the rest of the run.
        await serverAdapter.executeQuery(dropDatabaseStatement(dialect, name));
        dropped = true;
        await serverAdapter.disconnect();
      },
    };
  } catch (error) {
    // Nothing is returned to drop on this path, so the database and the
    // connection to the server are cleaned up here. The database is dropped
    // only when it was actually created: without this a failure to connect to
    // it — a transient blip, an exhausted connection limit — would abandon it
    // on the server for good.
    if (databaseExists && server) {
      await server
        .executeQuery(dropDatabaseStatement(dialect, name))
        .catch(() => {});
    }
    await server?.disconnect().catch(() => {});
    throw error;
  }
}

/**
 * Create a dedicated database for this boot and connect to it.
 *
 * The environment is set before the adapters are built and restored by
 * `release`: creating an adapter reads pool settings through the lazy env
 * proxy, whose validation requires `DATABASE_URL` even when the URL is passed
 * explicitly. It stays set for the lifetime of the instance because code
 * reached during a test reads it too — the HMR and dispatcher apply paths take
 * the MySQL database name from it.
 */
async function provisionDatabase(
  dialect: ProvisionableDialect,
  serverUrl: string,
  postgresSchema?: string
): Promise<ProvisionedDatabase> {
  const restoreEnv = snapshotEnv();
  try {
    withoutOtherDatabaseUrls();
    process.env.DATABASE_URL = serverUrl;
    process.env.DB_DIALECT = dialect;
    giveTestSecret();
    giveTestEnvironment();
    // Everything that reads the dialect through the `env` proxy — the boolean
    // conversion in `toDialectBool`, the schema services' fallback — would
    // otherwise answer for whichever dialect booted first in this process.
    _resetEnvCache();
    const database = await createServerDatabase(dialect, serverUrl, {
      ...(postgresSchema === undefined ? {} : { postgresSchema }),
      beforeConnect: url => {
        process.env.DATABASE_URL = url;
        _resetEnvCache();
      },
    });
    return {
      adapter: database.adapter,
      async release() {
        // The environment is put back whether or not the drop succeeds: it
        // names a database this instance owns, and the files that follow
        // share this process. The snapshot restores once, so a retried
        // release changes nothing a second time.
        try {
          await database.drop();
        } finally {
          restoreEnv();
        }
      },
    };
  } catch (error) {
    restoreEnv();
    throw error;
  }
}

/**
 * A database a test provisioned for itself (`provisionTestDatabase`): its
 * address, an adapter connected to it, and the release that removes it.
 *
 * @experimental With the provisioning that makes it.
 */
export interface TestDatabase {
  readonly dialect: TestDialect;
  /**
   * The database's address, as `DATABASE_URL` names it: what a `nextly`
   * command run against this database is given. On SQLite, a `file:` address
   * in a temporary folder of its own.
   */
  readonly url: string;
  /** An adapter connected to the database, for the test's own reads and writes. */
  readonly adapter: TestAdapter;
  /**
   * Close the adapter and remove the database: dropped on its server, or its
   * folder deleted on SQLite. Destroy any instance started on it first. Safe
   * to call twice.
   */
  release(): Promise<void>;
}

/** Where `provisionTestDatabase` makes a server database. */
export interface ProvisionTestDatabaseOptions {
  /** The server to make it on, overriding `TEST_POSTGRES_URL` / `TEST_MYSQL_URL`. */
  serverUrl?: string;
}

/**
 * Make a database for a test on `dialect`, apart from any instance's: a
 * database of its own on the dialect's server, or a SQLite file in a
 * temporary folder, so a `nextly` command run in another process reaches the
 * same database. Each one stays until its own `release`, however many a test
 * makes, and an instance `createTestNextly` makes alongside keeps its own.
 *
 * The environment is pointed at the database only while its adapter is made,
 * and put back before this returns: a test starts an instance on it with
 * `createTestNextly({ database })`, which points the environment at it for
 * that instance's life, and runs a command with `url` in the command's own
 * environment.
 *
 * @experimental Until a second plugin has used it.
 */
export async function provisionTestDatabase(
  dialect: TestDialect,
  options: ProvisionTestDatabaseOptions = {}
): Promise<TestDatabase> {
  const restoreEnv = snapshotEnv();
  try {
    withoutOtherDatabaseUrls();
    if (dialect === "sqlite") return await provisionSqliteFile();
    const serverUrl = resolveServerUrl(
      dialect,
      options.serverUrl,
      `provisionTestDatabase("${dialect}")`
    );
    process.env.DATABASE_URL = serverUrl;
    process.env.DB_DIALECT = dialect;
    _resetEnvCache();
    const database = await createServerDatabase(dialect, serverUrl, {
      beforeConnect: url => {
        process.env.DATABASE_URL = url;
        _resetEnvCache();
      },
    });
    let released = false;
    return {
      dialect,
      url: database.url,
      adapter: database.adapter,
      async release() {
        if (released) return;
        // The test's own connection first: PostgreSQL refuses to drop a
        // database a session is still attached to.
        await database.adapter.disconnect().catch(() => {});
        await database.drop();
        released = true;
      },
    };
  } finally {
    restoreEnv();
  }
}

/**
 * A SQLite database in a file of its own, in a temporary folder its release
 * deletes. The caller holds the environment snapshot.
 */
async function provisionSqliteFile(): Promise<TestDatabase> {
  const folder = await mkdtemp(join(tmpdir(), "nextly-test-database-"));
  const url = `file:${join(folder, "test.sqlite")}`;
  process.env.DATABASE_URL = url;
  process.env.DB_DIALECT = "sqlite";
  _resetEnvCache();
  let adapter: TestAdapter;
  try {
    adapter = await createAdapter({ type: "sqlite", url });
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  let released = false;
  return {
    dialect: "sqlite",
    url,
    adapter,
    async release() {
      if (released) return;
      await adapter.disconnect().catch(() => {});
      await rm(folder, { recursive: true, force: true });
      released = true;
    },
  };
}

/**
 * Refuse options that choose two databases: a provisioned `database` beside
 * the caller's own `adapter`, or beside a `dialect` the instance would make a
 * database of its own for. Either would leave one of the two unused, with
 * nothing to say which.
 */
function refuseTwoDatabases(
  opts: Pick<CreateTestNextlyOptions, "database" | "adapter" | "dialect">
): void {
  if (opts.database === undefined) return;
  const other =
    opts.adapter !== undefined
      ? "adapter"
      : opts.dialect !== undefined
        ? "dialect"
        : undefined;
  if (other === undefined) return;
  throw NextlyError.invalidInput({
    message: `createTestNextly takes \`database\` or \`${other}\`, not both: each chooses the database the instance starts on.`,
  });
}

/**
 * An adapter of the instance's own on a database the test provisioned
 * (`CreateTestNextlyOptions.database`), with the environment pointed at it for
 * the instance's life, as a boot's own database points it. The instance's
 * `destroy()` closes this adapter and puts the environment back; the database
 * itself is left to the test's own `release`.
 */
async function adapterOnTestDatabase(
  database: TestDatabase,
  inherited: (() => void) | undefined
): Promise<{ adapter: TestAdapter; restoreEnv: () => void }> {
  const restoreEnv = inherited ?? snapshotEnv();
  try {
    withoutOtherDatabaseUrls();
    process.env.DATABASE_URL = database.url;
    process.env.DB_DIALECT = database.dialect;
    giveTestSecret();
    giveTestEnvironment();
    _resetEnvCache();
    const adapter = await createAdapter({
      type: database.dialect,
      url: database.url,
    });
    return { adapter, restoreEnv };
  } catch (error) {
    restoreEnv();
    throw error;
  }
}

/**
 * Resolve the server URL for a dialect, or explain what is missing.
 */
function resolveServerUrl(
  dialect: ProvisionableDialect,
  override: string | undefined,
  caller = `createTestNextly({ dialect: "${dialect}" })`
): string {
  const envName = DIALECT_SERVER_URL_ENV[dialect];
  const url = override ?? process.env[envName];
  if (!url) {
    // The guidance is the whole value of this error, so it goes in the public
    // message: `internal()` would reduce it to "An unexpected error occurred."
    // and the harness has no logger wired up to surface the context instead.
    throw NextlyError.invalidInput({
      message:
        `${caller} needs a server to ` +
        `connect to. Set ${envName}, or pass serverUrl. Use ` +
        `getConfiguredTestDialects() to skip when it is not configured.`,
    });
  }
  return url;
}

// Near-silent logger so the boot doesn't flood test output, but real failures
// still surface via error().
const defaultTestLogger: Logger = {
  debug() {},
  info() {},
  // Silenced so the boot doesn't flood test output; real failures still
  // surface via error().
  warn() {},
  error(message, meta) {
    console.error(message, meta ?? "");
  },
};

/**
 * Boot a real, isolated Nextly instance on in-memory SQLite.
 *
 * Always call `await handle.destroy()` (e.g. in `afterEach`) so the next boot
 * starts clean — `registerServices` throws if services are already registered.
 */
export async function createTestNextly(
  opts: CreateTestNextlyOptions = {}
): Promise<TestNextly> {
  // Before anything is reset or made: options that name two databases.
  refuseTwoDatabases(opts);
  // Before the reset below, which discards the promises: `shutdownServices`
  // disconnects the adapter and `resetEventBus` drops pending handlers, so an
  // instance the caller never destroyed would otherwise have its unawaited
  // work land on a closed pool — or keep a session open that makes its own
  // database undroppable.
  await drainPendingWork();
  // Defensive reset in case a prior test left services registered.
  await shutdownServices();
  resetHookRegistry();
  resetEventBus();
  clearPluginSubscriptions();
  clearPluginServices();
  resetEmailProviderRegistry();
  clearFieldTypes();
  resetFilterRegistry();
  resetWebhookRecordingPolicy();
  resetWebhookActivation();
  resetPluginRouteRegistry();
  resetNextlyInstance();
  // The site's environment is decided once per adapter for the process; a
  // boot is a start of its own, so an adapter the caller boots again is
  // decided afresh, with this boot's config.
  forgetSiteEnvironmentDecisions();
  // The REST dispatcher is cached for the process and keeps the adapter it was
  // built on. A previous instance's adapter is disconnected by now, so its
  // dispatcher would answer this instance's REST requests from a closed
  // database: dropped here, the first request builds one on this instance's.
  resetDispatcherForTests();
  // Each boot is a fresh, distinct in-memory database. The schema-snapshot
  // cache is a globalThis singleton scoped to a single live DB; if left
  // warm from a prior boot it makes the runtime auto-sync skip the push
  // ("schema unchanged"), so the new DB never gets its tables. Clear it so
  // every boot pushes its full desired schema (replaces the old
  // ensureCollectionTables workaround).
  clearCachedSnapshot();
  clearLiveSnapshots();
  // The previous instance's extension schema, for the same reason `destroy()`
  // clears it: an instance that was never destroyed left it published.
  clearActiveExtensionSchema();
  // After `shutdownServices` above has disconnected the previous adapter, so a
  // database this drops has nothing attached to it. Covers the instance that
  // was never destroyed: its closure is unreachable, but its database is not.
  // Any environment snapshot it never restored comes back here to be adopted
  // below, so the process can still be returned to where it started.
  const inheritedRestore = await releaseActiveDatabase();

  let adapter = opts.adapter;
  // Created for a non-SQLite boot and dropped by destroy(). Undefined when the
  // caller supplied their own adapter or the boot is on in-memory SQLite.
  let provisioned: ProvisionedDatabase | undefined;
  // Set when this boot changes the environment without provisioning anything,
  // so `destroy()` can put it back the way the provisioned path does. Starts
  // as whatever an abandoned instance left pending: adopting it is what makes
  // this instance's teardown restore the environment that predates it, and it
  // is the right target even for a boot that changes nothing itself.
  //
  // Adopted BEFORE anything can fail. Acquiring the database is the first
  // step that throws — an unset server URL, an unreachable server — and until
  // this instance owns the pending snapshot there is nothing to put the
  // environment back with.
  let restoreEnv = secretForCallerAdapter(adapter, inheritedRestore);
  if (opts.database !== undefined) {
    ({ adapter, restoreEnv } = await adapterOnTestDatabase(
      opts.database,
      restoreEnv
    ));
  } else if (!adapter && opts.dialect && opts.dialect !== "sqlite") {
    try {
      provisioned = await provisionDatabase(
        opts.dialect,
        resolveServerUrl(opts.dialect, opts.serverUrl),
        opts.postgresSchema
      );
    } catch (error) {
      // `provisionDatabase` restores its own snapshot; this is the abandoned
      // instance's, which nothing else will reach once this boot gives up.
      restoreEnv?.();
      throw error;
    }
    adapter = provisioned.adapter;
  }
  if (!adapter) {
    ({ adapter, restoreEnv } = await defaultSqliteAdapter(inheritedRestore));
  }
  const logger = opts.logger ?? defaultTestLogger;
  adapter = guardAgainstAbortedTransactions(adapter);
  active = { provisioned, restoreEnv };
  // The database laid down by `nextly migrate`'s runner before the start,
  // where the test asks: inside the try below, so a refusal or a failed run
  // removes the database as a failed boot does.

  try {
    // Made inside the try, and recorded on `active` before the boot uses it,
    // so a boot that fails removes it with the database below.
    const dirs = await instanceDirs(opts.basePath);
    active.scratchDir = dirs.scratchDir;
    if (opts.pluginMigrations !== undefined) {
      const through =
        opts.pluginMigrations === true
          ? undefined
          : opts.pluginMigrations.through;
      await migrateForTest(
        adapter,
        opts.plugins ?? [],
        new Map(Object.entries(through ?? {})),
        { beforeStart: true }
      );
    }
    const booted = await bootServices(
      adapter,
      logger,
      opts,
      provisioned,
      restoreEnv,
      dirs
    );
    // The boot resolves each translation table in the background once it has taken its turn
    // (`init/warm-companion-readiness`). Settled before the instance is handed over, so a test
    // that counts or watches what follows the boot meets none of that warm-up's reads among its
    // own, landing there or not by the machine's timing.
    await companionReadinessWarmedForTests();
    // The plugins it started with, which `applyPluginMigrations` sorts a
    // plugin among, as `nextly migrate` sorts it among the configuration's.
    rememberStartedPlugins(booted, opts.plugins ?? []);
    return booted;
  } catch (error) {
    // Two different failures reach here, and each needs a different half.
    //
    // If registration SUCCEEDED and a later step failed, the plugins are live
    // and their `destroy()` callbacks have to run — only `shutdownServices`
    // does that, and it no-ops harmlessly when registration never completed.
    await shutdownServices().catch(() => {});
    // If registration did NOT complete, the flag was never set, so nothing
    // above cleared the container. It has to be cleared explicitly:
    // `registerSingleton` installs a factory that keeps any instance already
    // built, so a half-registered adapter would survive re-registration and
    // the next boot would be handed this disconnected one — pointing at a
    // database that no longer exists.
    clearServices();
    // Disconnected before the database is dropped, and regardless of who
    // supplied it: a successful boot's `destroy()` closes the adapter through
    // `shutdownServices` either way, so doing anything else here would make
    // teardown depend on whether the boot got far enough to succeed.
    await adapter.disconnect().catch(() => {});
    // A boot that fails after the database was created would otherwise leave
    // it on the server, along with whatever this instance changed about the
    // environment — on either the provisioned or the SQLite path. Unlike the
    // recovery path above, nothing is about to set an environment here.
    await releaseActiveDatabase();
    restoreEnv?.();
    throw error;
  }
}

/**
 * The in-memory SQLite adapter a boot given none runs on, with the snapshot
 * that puts back what it changes about the environment.
 *
 * The environment is changed before the adapter exists, and the boot's own
 * failure path only starts once it does, so an adapter that cannot be created
 * (the package or its native module missing) puts the environment back here,
 * as a failed boot would, before the error goes on: nothing else holds the
 * snapshot yet.
 */
async function defaultSqliteAdapter(
  inheritedRestore: (() => void) | undefined
): Promise<{ adapter: TestAdapter; restoreEnv: () => void }> {
  // The inherited snapshot points further back than one taken now would, so
  // it wins when there is one.
  const restoreEnv = inheritedRestore ?? snapshotEnv();
  // Force the SQLite dialect so the env validation the factory triggers
  // (env.DATABASE_URL access) passes without a configured database — SQLite
  // needs no DATABASE_URL, and production-only checks are skipped under test.
  process.env.DB_DIALECT = "sqlite";
  withoutOtherDatabaseUrls();
  giveTestSecret();
  giveTestEnvironment();
  // Same reason as the provisioned path: a previous boot on another dialect
  // would otherwise still be the one this process's `env` reports.
  _resetEnvCache();
  try {
    // `memory: true` forces an in-memory DB. The factory otherwise falls back
    // to a default SQLite *file*, which would persist across test runs. The
    // SqliteAdapter honours `memory` ahead of any url, but the factory's
    // AdapterConfig type doesn't declare it — hence the cast.
    const adapter = await createAdapter({
      type: "sqlite",
      memory: true,
    } as Parameters<typeof createAdapter>[0]);
    return { adapter, restoreEnv };
  } catch (error) {
    restoreEnv();
    throw error;
  }
}

/** Where `getCachedNextly` keeps the started instance, as `init` keeps it. */
const startedInstance = globalThis as unknown as {
  __nextly_cachedInstance?: unknown;
};

/**
 * Forget the instance an earlier boot in this process left, whose services
 * that boot's `destroy()` shut down: it is not this boot's. Kept, it would be
 * handed to work this boot's plugins begin before the boot is over, as the
 * started Nextly, before this boot's own start (`seedingStart`) is waited
 * for.
 */
function forgetEarlierInstance(): void {
  startedInstance.__nextly_cachedInstance = null;
}

/**
 * A start in flight for the length of the harness's registration and its
 * seeding, published as `getNextly`'s own start is, so a caller asking for
 * the instance meanwhile (`getCachedNextly`) waits for the seeding as it
 * would at a development start, where the permissions are seeded before the
 * instance is handed out. `settle` ends it: the instance is then read as a
 * registration made without `getNextly` is read, or, where the registration
 * failed, the start fails with it.
 */
function seedingStart(): { settle: (failure?: unknown) => void } {
  let settle: (failure?: unknown) => void = () => {};
  const settled = new Promise<unknown>(resolve => {
    settle = failure => resolve(failure);
  });
  // Named before it runs, so the start can tell whether it is still the
  // one in flight when it ends.
  const own: { start?: Promise<unknown> } = {};
  const start = (async () => {
    const failure = await settled;
    // Cleared before the instance is read, so the read does not wait on
    // this very start.
    if (startInFlight() === own.start) clearStart();
    if (failure !== undefined) {
      throw failure instanceof Error
        ? failure
        : NextlyError.fromUnexpected(failure);
    }
    const { getCachedNextly } = await import("../init");
    return getCachedNextly();
  })();
  own.start = start;
  // A caller that never asked meets a failed start on its own way in.
  start.catch(() => undefined);
  publishStart(start);
  return { settle };
}

/**
 * The site config's `admin` block a test's options give: its own widgets and
 * its environment, where it names either; nothing otherwise.
 */
function adminConfigOf(
  opts: Pick<CreateTestNextlyOptions, "widgets" | "environment">
): { admin?: NextlyServiceConfig["admin"] } {
  if (opts.widgets === undefined && opts.environment === undefined) return {};
  return {
    admin: {
      ...(opts.widgets ? { dashboard: { widgets: opts.widgets } } : {}),
      ...(opts.environment ? { environment: opts.environment } : {}),
    },
  };
}

/**
 * Register the services as the test's start asks. Where the database was laid
 * down by `nextly migrate`'s runner (`pluginMigrations`), a production start on
 * the tables it made: the development push off, and a plugin's schema checked
 * as an install's start checks it. Otherwise a development start, or a start
 * to run plugin hooks where `startPurpose` says so.
 */
async function startServices(
  services: Parameters<typeof registerServices>[0],
  opts: Pick<CreateTestNextlyOptions, "pluginMigrations" | "startPurpose">
): Promise<void> {
  if (opts.pluginMigrations !== undefined) {
    await asProductionStart(() => registerServices(services, { start: true }));
    return;
  }
  await registerServices(
    services,
    opts.startPurpose === "plugin-hooks" ? { forPluginHooks: true } : {}
  );
}

/**
 * Run `start` with the environment a production start reads: `NODE_ENV` set to
 * production, and the public address a production configuration requires,
 * unless the test set one. Both are put back once the start ends, so the
 * instance's later calls run under the test's own environment, as the rest of
 * the harness does; what a production start decides, it decides during the
 * start.
 */
async function asProductionStart<T>(start: () => Promise<T>): Promise<T> {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  };
  Object.assign(process.env, { NODE_ENV: "production" });
  process.env.NEXT_PUBLIC_APP_URL ??= "http://localhost";
  _resetEnvCache();
  try {
    return await start();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else Object.assign(process.env, { [name]: value });
    }
    _resetEnvCache();
  }
}

/**
 * The boot itself, split out so a failure anywhere in it can release the
 * database its caller created.
 */
async function bootServices(
  adapter: TestAdapter,
  logger: Logger,
  opts: CreateTestNextlyOptions,
  provisioned: ProvisionedDatabase | undefined,
  restoreEnv: (() => void) | undefined,
  dirs: InstanceDirs
): Promise<TestNextly> {
  // A test that asks for the boot's seeding gets it in the order a
  // development start runs it: the instance is the start's answer, so work a
  // plugin begins during registration and reads the instance with afterwards
  // (a seed begun in `onReady`) waits until the seeding has run.
  forgetEarlierInstance();
  const seeding = opts.seedPublic === true ? seedingStart() : undefined;
  // A consent refusal names the `pluginConsent` option to pass rather than
  // the `nextly.config.ts` line a test has no file to write.
  try {
    // The services a start registers, as `getNextly()` would be given them.
    const services: Parameters<typeof registerServices>[0] = {
      adapter,
      // Every generated-file path (migrations, schemas) is derived from this;
      // left out, it would be the working directory.
      basePath: dirs.basePath,
      imageProcessor: getImageProcessor(),
      logger,
      // Wire the (freshly reset) global hook registry into the collection
      // services so the entry/query/mutation/bulk paths run hooks — without it
      // those services get `hookRegistry: undefined` and any read/bulk-write
      // through `ctx.services.collections` throws "executeBeforeOperation is not
      // a function". Mirrors production boot (registerServices always gets one).
      hookRegistry: getHookRegistry(),
      plugins: opts.plugins,
      pluginConsent: opts.pluginConsent,
      ...(opts.storagePlugins ? { storagePlugins: opts.storagePlugins } : {}),
      collections: opts.collections,
      // A site's own widgets and environment reach boot where a site config
      // puts them.
      ...adminConfigOf(opts),
      singles: opts.singles,
      fieldGroups: opts.fieldGroups,
      ...(opts.workflows === undefined ? {} : { workflows: opts.workflows }),
      ...(opts.db === undefined && opts.postgresSchema === undefined
        ? {}
        : {
            db: {
              migrationsDir: "./migrations",
              uiSchemaFile: "./ui-schema.json",
              ...opts.db,
              ...(opts.postgresSchema === undefined
                ? {}
                : { postgres: { schema: opts.postgresSchema } }),
            },
          }),
      localization: opts.localization
        ? normalizeLocalization(opts.localization)
        : undefined,
      ...(opts.languageAddresses === undefined
        ? {}
        : { languageAddresses: opts.languageAddresses }),
      security: opts.security,
      ...(opts.permissions === undefined
        ? {}
        : { permissions: opts.permissions }),
      passwordHasher: opts.passwordHasher,
      ...(opts.rateLimit === undefined ? {} : { rateLimit: opts.rateLimit }),
      // Record every event by default so machinery tests are independent of
      // webhook endpoint setup; suites that exercise the endpoint gate turn this
      // off. Passed through the config (not set after) so it is published before
      // plugin init() runs, and boot-time plugin events are recorded too.
      webhookAuditEnabled: true,
      // Passed only where a test sets it: the setting chooses no layout, and a site that sets it
      // is told it is deprecated, which a test of that warning reads.
      ...(opts.perLanguageStorage === undefined
        ? {}
        : { perLanguageStorage: opts.perLanguageStorage }),
    };
    await startServices(services, opts);
  } catch (error) {
    seeding?.settle(error);
    throw namingTestConsentOption(error, opts.pluginConsent);
  }

  // Physical tables for code-first + plugin-contributed collections are created
  // non-interactively by the runtime auto-sync during registerServices (the
  // applyDesiredSchema add_table fast-path), so no harness-side DDL is needed.

  // The boot's seeding, where the test asks for it (`seedPublic`). Each step
  // logs its own failure, as at boot. Then the start is over, and what waited
  // for the instance reads it.
  if (seeding !== undefined) {
    try {
      await seedPermissionsAndRolePresets();
    } finally {
      seeding.settle();
    }
  }

  // A handle a caller assigned over `nextly`. The property was a plain data
  // property before it became lazy, and `TestNextly.nextly` is not declared
  // readonly, so `handle.nextly = stub` compiles and has to keep working --
  // a getter without a setter would turn that into a TypeError under the
  // strict mode ES modules always run in.
  let nextlyOverride: Nextly | undefined;
  // The test's own trusted handle, made once per harness on first use.
  let trustedNextly: Nextly | undefined;

  return {
    // Resolved on access, not while assembling this object, and built apart
    // from the product instance. `requireNextly()` registers the
    // `nextlyDirectAPI` container binding that `req.nextly` resolves through,
    // so building that instance here made the binding exist whatever the code
    // under test did -- the harness answering the question a test asks. And
    // the product instance is checked by default while a test's own calls are
    // trusted server code: one handle cannot be both.
    get nextly(): Nextly {
      return (
        nextlyOverride ??
        (trustedNextly ??= new Nextly({ overrideAccess: true }))
      );
    },
    set nextly(replacement: Nextly) {
      nextlyOverride = replacement;
    },
    getService,
    hooks: getHookRegistry(),
    events: getEventBus(),
    adapter,
    basePath: dirs.basePath,
    async destroy() {
      // Everything the instance started but did not await has to finish while
      // the connection is still open.
      await drainPendingWork();
      // shutdownServices runs plugin destroy() once T9 wires it, then
      // disconnects the adapter and clears the container.
      await shutdownServices();
      resetHookRegistry();
      resetEventBus();
      clearPluginSubscriptions();
      clearPluginServices();
      resetEmailProviderRegistry();
      clearFieldTypes();
      resetFilterRegistry();
      resetWebhookRecordingPolicy();
      resetPluginRouteRegistry();
      resetNextlyInstance();
      // The dispatcher built on the adapter just disconnected, for the same
      // reason the boot above drops it.
      resetDispatcherForTests();
      clearCachedSnapshot();
      clearLiveSnapshots();
      // Process state keyed by dialect: a later boot on another dialect
      // publishes beside this one's schema rather than over it, and a lookup
      // that takes whichever dialect it finds first would read this one.
      clearActiveExtensionSchema();
      // Last, and only after the adapter is closed: PostgreSQL will not drop a
      // database that still has a session attached. `shutdownServices`
      // normally does the disconnecting, but it swallows a rejection from it
      // and then no-ops on every later call, so a repeat would have no way to
      // clear a session left behind — this is idempotent and does. The SQLite
      // path provisions nothing but still changed the environment, so that is
      // put back here too.
      if (!opts.adapter) await adapter.disconnect().catch(() => {});
      await provisioned?.release();
      restoreEnv?.();
      // Last, after nothing can write to it any more. A removal that throws
      // leaves `active` set, so the next boot's recovery tries it again.
      await removeScratchDir(dirs.scratchDir);
      active = {};
    },
  };
}
