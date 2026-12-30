/**
 * Plugin Context System
 *
 * Provides a type-safe context for plugins to access Nextly services.
 * Plugins receive this context during initialization, enabling them
 * to interact with core services and register hooks.
 *
 * @module plugins/plugin-context
 * @since 1.0.0
 */

// The types a plugin sees live in `./context/`, one module per area; this
// file keeps `createPluginContext` and what only it uses, and re-exports what
// it always exported, so every import of it keeps working.

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SupportedDialect,
  TransactionContext,
  TransactionOptions,
} from "@nextlyhq/adapter-drizzle/types";
import { getTableName, type AnyRelations, type Table } from "drizzle-orm";

import {
  readSubjectEvents,
  type SubjectEventsQuery,
} from "../api/subject-events";
import { runAsPrincipal } from "../auth/principal-scope";
import { withTransactionBounds } from "../database/transaction-bounds";
import type { NextlyServiceConfig } from "../di/register";
import { registrationMode, startPurpose } from "../di/registration-mode";
import type { CollectionRegistryService } from "../domains/collections/services/collection-registry-service";
import { collectionFields } from "../domains/collections/services/collection-utils";
import type { StoredReads } from "../domains/collections/services/stored-field-read";
import type { ContentEventSubject } from "../domains/content-events/record";
import {
  type ForgetSendsInput,
  forgetPluginSends,
} from "../domains/email/plugin-send-forgetting";
import {
  onQueuedEmailChange,
  RECIPIENT_DIGEST_PURPOSE,
  useRecipientDigester,
} from "../domains/email/queued-send-changes";
import { pluginKeyScope, scopedSender } from "../domains/email/send-claims";
import type {
  BulkSendDeclaration,
  BulkSendDecision,
} from "../domains/environments/bulk-sends/declare";
import {
  registerBulkSendKind,
  registerHeldKind,
  type BulkSendHandlers,
  type HeldKindDeclaration,
} from "../domains/environments/bulk-sends/registry";
import type { DeclaringMeta } from "../domains/environments/bulk-sends/store";
import { deployProductionAddresses } from "../domains/environments/production-addresses";
import type { FieldGroupRegistryService } from "../domains/field-groups/services/field-group-registry-service";
import type { JobRegistry } from "../domains/jobs/job-registry";
import type { JobsPassDatabase } from "../domains/jobs/jobs-runner";
import {
  createDurableEventRecorder,
  durableEventNames,
  type DurableEventsAdapter,
} from "../domains/plugin-events/durable-events";
import { getDurableEventsKick } from "../domains/plugin-events/kick";
import { getDurableSubscribers } from "../domains/plugin-events/subscribers";
import { pluginSettingsSecrets } from "../domains/plugins/settings-service";
import { getActiveExtensionSchema } from "../domains/schema/extension/build-extension-schema";
import type {
  ExtensionColumn,
  SchemaOwner,
} from "../domains/schema/extension/types";
import type { SingleEntryService } from "../domains/singles/services/single-entry-service";
import type { SingleRegistryService } from "../domains/singles/services/single-registry-service";
import type { VersionsService } from "../domains/versions/versions-service";
import type { WebhookFastDrainScheduler } from "../domains/webhooks/after-drain";
import { createPluginWebhooks } from "../domains/webhooks/plugin-record";
import { NextlyError } from "../errors/nextly-error";
import type { EventBus, EventHandler, EventName } from "../events/event-bus";
import { getEventBus, isReservedEventName } from "../events/event-bus";
import { getFilterRegistry } from "../filters";
import { singleHookNamespace } from "../hooks/register-single-hooks";
import type {
  BeforeOperationHandler,
  CollectionDeleteRunner,
  HookContextPhase,
  HookHandler,
  HookOwner,
  InTransactionRunner,
  SingleChange,
  SingleChangeRunner,
} from "../hooks/types";
import { env } from "../lib/env";
import type { CollectionService } from "../services/collections/collection-service";
import type { EmailService } from "../services/email/email-service";
import type { MediaService } from "../services/media/media-service";
import type { Logger } from "../services/shared";
import type { UserService } from "../services/users/user-service";
import { runInPluginTransaction } from "../shared/lib/plugin-transaction-scope";
import { runReadsInTransaction } from "../shared/lib/read-transaction-scope";
import {
  adapterAfterCommit,
  afterCommit as holdUntilCommit,
  runAdapterTransaction,
} from "../shared/lib/run-adapter-transaction";
import {
  generationsCurrentFirst,
  secretGenerations,
} from "../shared/lib/secret-generations";
import type { DatabaseInstance } from "../types/database-operations";

import type {
  PluginRawDatabase,
  AdapterTransactions,
  AdapterTransactionHandles,
} from "./context/database";
import type { PluginDefinition } from "./context/definition";
import type { PluginEmitOptions, PluginDurableEvents } from "./context/events";
import type {
  InTransactionHandler,
  PluginHookRegistry,
  PluginFilterRegistry,
  PluginActionRegistry,
} from "./context/hooks";
import type {
  PluginServiceName,
  QueuedEmailChangeHandler,
} from "./context/services";
import { PLUGIN_EMAIL_METHODS } from "./context/services";
import type { PluginSiteView, PluginSiteReading } from "./context/site-view";
import type { PluginContext } from "./context/surface";
import type {
  PluginStoredValue,
  PluginStoredValuesTarget,
  PluginStoredValueTarget,
} from "./contributions";
import { getCoreVersion } from "./core-version";
import type { ContributedColumn } from "./database/access";
import {
  bindPluginDatabase,
  createPluginDatabase,
  type PluginDatabase,
  type PluginDatabaseDeps,
  type PluginTransaction,
  type PluginTransactionHandles,
} from "./database/plugin-database";
import { linkedTransaction } from "./database/plugin-transaction-link";
import { createPayloadChecker, getDeclaredHookPoints } from "./hook-points";
import { contextSweepHost, pluginJobsNamespace } from "./jobs/plugin-jobs";
import { createPluginLimits } from "./limits/plugin-limits";
import { CORE_SECRETS_OWNER } from "./permissions/collect-permissions";
import { createPluginAudit } from "./plugin-audit-provider";
import { getPluginAuthApi, getPluginAuthApiFor } from "./plugin-auth-provider";
import { createPluginCache } from "./plugin-cache";
import { pluginConfigView } from "./plugin-config-view";
import {
  bootNameOf,
  NO_PLUGIN_GRANTS,
  privateHostsFor,
  type PluginGrants,
} from "./plugin-consent";
import { currentDependencies } from "./plugin-dependencies";
import { createPluginFetchFor } from "./plugin-fetch-provider";
import { createPluginFiles, declaresFiles } from "./plugin-files";
import { mediaForPlugin } from "./plugin-media";
import { pluginNoticesOf } from "./plugin-notices";
import { pluginNotifyOf } from "./plugin-notify";
import { pluginPublicAddresses } from "./plugin-public-addresses";
import { createPluginSettings } from "./plugin-settings-provider";
import { toPluginSingleRecord, wrapSinglesForPlugin } from "./plugin-singles";
import { isInPluginNamespace } from "./plugin-slug";
import { usersForPlugin } from "./plugin-users";
import { pluginVersionReads, pluginVersionWrites } from "./plugin-versions";
import { pluginWorkflowsService } from "./plugin-workflows";
import { createPluginPrincipals } from "./principals/api";
import {
  createKeyedDigests,
  type DigestKeyAdapter,
  type DigestKeyStore,
} from "./security/keyed-digest";
import {
  createOneTimeSecrets,
  type SecretsAdapter,
} from "./security/one-time-secrets";
import { createOpaqueSecrets } from "./security/opaque-secrets";
import { createPasswordHelper } from "./security/password-helper";
import {
  createPluginReceivedWebhooks,
  type ReceivedWebhooksAdapter,
} from "./security/received-webhooks";
import {
  createPluginlessSealedValues,
  createPluginSealedValues,
} from "./security/sealed-values";
import type { PluginSelf } from "./self";
import { resolvePluginSelf } from "./self";
import { methodFacade } from "./service-facade";
import {
  resolveServiceOpts,
  runAsResolved,
  ownCollectionReads,
  withWriteTransactionToken,
  wrapCollectionsForPlugin,
  type PluginCollectionTransaction,
  type ServiceOpts,
} from "./service-opts";
import { buildPluginServicesNamespace } from "./services/plugin-services-registry";
import { recordPluginSubscription } from "./subscription-tracker";
import {
  type PluginTransactionMethod,
  type TransactionScope,
  transactionScope,
} from "./transaction-scope";

export type {
  PluginHookRegistry,
  InTransactionContext,
  InTransactionHandler,
  PluginFilterRegistry,
  PluginActionRegistry,
} from "./context/hooks";

export { PLUGIN_SERVICE_NAMES } from "./context/services";

export type {
  PluginEmailService,
  QueuedEmailChangeHandler,
  PluginVersionsService,
  PluginServiceName,
} from "./context/services";

export type {
  PluginEmitOptions,
  PluginEvents,
  PluginDurableEvents,
} from "./context/events";

export type { PluginSecurityApi, PluginAuditApi } from "./context/security";

export type { PluginSettingsApi } from "./context/settings";

export type { PluginAdminAppearance, PluginAdminConfig } from "./context/admin";

export type {
  AdapterTransactions,
  PluginRawDatabase,
} from "./context/database";

export type { PluginContext } from "./context/surface";

export type {
  PluginDefinition,
  PluginAllowedPart,
  PluginAllowedPartContributions,
  PluginAllowedParts,
  PluginCapabilities,
} from "./context/definition";

// The typed surface `ctx.db` is, under the names the package exports.
export type {
  PluginDatabase,
  PluginInsert,
  PluginTransaction,
  PluginTransactionBounds,
} from "./database/plugin-database";

/** @experimental `ctx.services.users`: the plugin view of the user service. */
export type { PluginUserService } from "./plugin-users";

/** @experimental `ctx.services.media`. */
export type { PluginMediaService } from "./plugin-media";

// `ctx.files` and what its calls take and answer, under the names the
// package exports.
export type {
  PluginFilesApi,
  PrivateFileStorageInfo,
  StoredFileContent,
  StoredFileInfo,
  StoreFileInput,
} from "./plugin-files";

/**
 * Controlled vocabulary for the admin plugins list's category filter.
 *
 * Defined in `./plugin-categories`, which has no imports so the admin can take
 * it from `nextly/config` without the plugin runtime. Re-exported here because
 * this is the module a plugin author already imports to declare one.
 */
export {
  PLUGIN_CATEGORIES,
  isPluginCategory,
  type PluginCategory,
} from "./plugin-categories";

// ============================================================
// Helper Functions
// ============================================================

export type {
  PluginConfig,
  PluginEmailSettings,
  PluginSummary,
} from "./plugin-config-view";

// `definePlugin` lives in a module of its own, so that a file defining a plugin
// does not load this one; re-exported here for every import that names it here.
export { definePlugin } from "./define-plugin";

/**
 * The plugin path to a subject's events: the one read REST and the Direct API
 * use, with the caller translated from {@link ServiceOpts} by the rule every
 * plugin service uses. A plugin-defined person resolves to no user here, so
 * reads nothing: events have no rule a principal can be judged by yet.
 */
async function readEventsForPlugin(
  subject: ContentEventSubject,
  query: SubjectEventsQuery = {},
  opts: ServiceOpts = {}
): ReturnType<typeof readSubjectEvents> {
  // Pinned as `services.collections` pins its calls: the person the call names,
  // or none, and the scope it resolved, so the document's hooks judge this
  // caller rather than whichever frame the plugin was running in.
  return runAsPrincipal(opts.principal ?? null, async () => {
    const caller = await resolveServiceOpts(opts);
    return runAsResolved(caller, () => readEventsAs(subject, query, caller));
  });
}

/** The read itself, as the caller resolved from the plugin's options. */
function readEventsAs(
  subject: ContentEventSubject,
  query: SubjectEventsQuery,
  caller: Awaited<ReturnType<typeof resolveServiceOpts>>
): ReturnType<typeof readSubjectEvents> {
  return readSubjectEvents(subject, query, {
    overrideAccess: caller.overrideAccess,
    ...(caller.user === undefined ? {} : { user: caller.user }),
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
    // What the plugin handed its hooks, so a hook that narrows reads by them
    // answers here as it would through `services.collections`.
    ...(caller.request === undefined ? {} : { request: caller.request }),
    ...(caller.context === undefined ? {} : { context: caller.context }),
  });
}

/** The app's own surface depends on no plugin: it owns what the app owns. */
const NO_DEPENDENCIES: ReadonlySet<string> = new Set();

/**
 * Every column contributed to a table its contributor does not own, by
 * table SQL name, with the contributor each carries: the hidden columns on
 * entity and extendable core tables, and those on extension tables.
 */
function contributedColumnsByTable(
  schema: ReturnType<typeof getActiveExtensionSchema>
): Map<string, ContributedColumn[]> {
  const byTable = new Map<string, ContributedColumn[]>();
  const add = (table: string, column: ExtensionColumn): void => {
    const list = byTable.get(table) ?? [];
    list.push({
      name: column.name,
      key: column.key,
      contributedBy: column.contributedBy,
      spec: column,
    });
    byTable.set(table, list);
  };
  for (const [table, columns] of schema?.entityColumns ?? []) {
    for (const column of columns) add(table, column);
  }
  const extensionColumns = (schema?.tables ?? []).flatMap(table =>
    table.columns
      .filter(column => column.contributedBy !== undefined)
      .map(column => ({ table: table.name, column }))
  );
  for (const { table, column } of extensionColumns) add(table, column);
  return byTable;
}

/**
 * Compose the plugin database surface for one plugin.
 *
 * Everything the surface needs about the schema is read through a closure
 * rather than captured, for the reason on the call site: a reload replaces the
 * active schema and a captured one describes tables that may no longer exist.
 */
function buildPluginDatabase(
  rawDb: PluginRawDatabase,
  relations: () => AnyRelations,
  adapter: () => AdapterTransactions,
  dialect: () => SupportedDialect,
  plugin: PluginDefinition | undefined
): {
  db: PluginDatabase & { raw: PluginRawDatabase };
  /**
   * Run `work` with this plugin's surface bound to a transaction core opened,
   * as the in-transaction phase hands it to a handler.
   */
  bindTo: <T>(
    tx: TransactionContext,
    work: (db: PluginTransaction) => Promise<T>
  ) => Promise<T>;
} {
  const owner: SchemaOwner = plugin
    ? { kind: "plugin", id: bootNameOf(plugin) }
    : { kind: "app" };

  // The schema compiled for the dialect this process runs, asked for by name.
  // Taking the first dialect that had one returned whichever was compiled
  // first — a process that had held another dialect's schema served its
  // tables and its owner rules, refusing this plugin's own tables.
  const active = () => getActiveExtensionSchema(dialect());

  // The handles one transaction's connection offers the surface. One builder
  // for the transaction `ctx.db.transaction` opens and for the write's
  // transaction the in-transaction phase binds, so a handler's `db` is the one
  // a plugin gets from its own transaction.
  //
  // Both handles come from the TRANSACTION's context, not the pool: the
  // adapter's own `getDrizzle()` wraps the pool and would use a different
  // connection, so the plugin's writes would commit on their own and a later
  // throw would roll back an empty transaction while leaving them in place.
  //
  // The relational handle is `tx.drizzleWithRelations(relations)`: the same
  // leased client, with the relations config that populates `query` — the
  // bare instance's `query` namespace is empty. A getter, so the relations are
  // resolved per access as they are outside the transaction, and a
  // transaction that never touches `query` never builds the instance.
  const handlesOf = (
    tx: AdapterTransactionHandles
  ): PluginTransactionHandles => ({
    db: tx.getDrizzle(),
    get relationalDb() {
      return tx.drizzleWithRelations(relations());
    },
    adapterTx: asTransactionContext(tx),
    // Registered from inside the transaction's work, so the adapter holds it
    // for the transaction this call runs in, or joined.
    afterCommit: effect => {
      void holdUntilCommit(adapter(), effect);
    },
  });

  const deps: PluginDatabaseDeps = {
    // Read when an operation runs, not now: the context can be built before
    // the database is connected.
    get dialect() {
      return dialect();
    },
    owner,
    // Read when an operation runs, like the schema below: the context
    // outlives a config reload, and the dependencies a plugin may reach
    // through are the ones the config in force declares.
    get dependsOn() {
      return plugin ? currentDependencies(plugin) : NO_DEPENDENCIES;
    },
    owners: () => active()?.owners ?? new Map(),
    tables: () => ({
      ...(active()?.drizzle ?? {}),
      // Adopted tables are readable through the same owner check as any
      // other: app-owned, so the app's own `ctx.db` surface reaches them and a
      // plugin's check does not.
      ...(active()?.adopted ?? {}),
    }),
    // What `ctx.db.contributed` may reach: every column contributed to a
    // table its contributor does not own, with the contributor each carries —
    // the hidden columns on entity and extendable core tables, and those on
    // extension tables (an app's on a plugin's table, a plugin's on a
    // dependency's). The access rule decides which of them a caller may use.
    contributions: () => contributedColumnsByTable(active()),
    // The runtime table an entity or core table queries through, found in
    // the relations config the registry assembles from every registered
    // table — keyed differently for core and dynamic tables, so matched by
    // the table's SQL name rather than by key.
    entityTable: tableName =>
      Object.values(relations()).find(
        entry => getTableName(entry.table as Table) === tableName
      )?.table,
    // Whose cached reads a `contributed` write changed: the collection, Single
    // or field group the compiled schema seeded that table from, read per call
    // like the rest of the schema.
    contentEntity: tableName => active()?.entityOwners.get(tableName),
    // Loaded on the first expiry rather than with the context: the context is
    // built at every boot, and most never see a contributed write.
    expireContent: async target => {
      const { expireContentTarget } = await import(
        "./database/expire-content-target"
      );
      await expireContentTarget(target);
    },
    tableList: () => [
      ...(active()?.tables ?? []).map(table => ({
        name: table.name,
        authored: table.authored,
        owner: table.owner,
      })),
      ...Object.keys(active()?.adopted ?? {}).map(name => ({
        name,
        authored: name,
        owner: { kind: "app" as const },
      })),
    ],
    db: () => rawDb,
    // The relations-enabled handle behind `ctx.db.query`, rebuilt from the
    // CURRENT relations on every access. The registry replaces its relations
    // object when a table is re-registered, and a handle resolved once at
    // context construction would keep querying through edges that close over
    // dropped table objects. The adapter memoizes per relations object, so an
    // unchanged schema resolves to the same instance each time.
    relationalDb: () => adapter().getDrizzle(relations()),
    // The ADAPTER's transaction, not a bare call of the callback.
    //
    // `fn(rawDb)` opened no transaction at all: a plugin that wrote twice and
    // then threw kept the first write, which is the opposite of what
    // `ctx.db.transaction` promises. Core-owned stores already route through
    // the adapter for the reason that decides it here too — Drizzle's
    // better-sqlite3 transaction refuses an async callback, so SQLite needs
    // the adapter's manual `BEGIN IMMEDIATE` path, and a plugin surface that
    // works on two dialects out of three is not portable.
    //
    // Its handles come from `handlesOf`, above.
    //
    // The work runs through `runAdapterTransaction`, so what it throws reaches
    // the plugin as thrown rather than as the adapter's classification of it.
    // On SQLite it also runs marked as a plugin transaction, as `raw`'s does:
    // a service called inside nests as a savepoint, defers what follows its
    // write until the commit, and refuses what a rollback could not undo.
    // The same scope as `withTransactionBounds` from `nextly`: the bounds
    // are kept for the calling flow and read as each transaction opens, so
    // the transactions the core services open inside `work` take them too,
    // even before the services are registered (the start-up passes), and a
    // route's or the Direct API's defaults opened inside fill only what the
    // plugin left out.
    withTransactionBounds: (bounds, work) =>
      withTransactionBounds(bounds, work),
    transaction: (fn, options) => {
      // The core services the work calls read on the transaction too
      // (`runReadsInTransaction`), as plain reads that take no row lock, as
      // they take none made outside one. On PostgreSQL and MySQL a read from
      // the pool runs on another connection: blind to what the transaction
      // wrote, and on a pool of one connection waiting for the connection
      // the transaction holds until the pool gives up. A check a write makes
      // under its row lock reads on its transaction already, with the lock.
      const run = (tx: AdapterTransactionHandles) => {
        const context = asTransactionContext(tx);
        const work = () => fn(handlesOf(tx));
        return context === undefined
          ? work()
          : runReadsInTransaction(context, work, "none");
      };
      const transactions = adapter();
      // A snapshot: REPEATABLE READ and read-only on PostgreSQL and MySQL,
      // named on the call, so it holds whatever level the adapter opens its
      // other transactions at (READ COMMITTED on MySQL unless the site keeps
      // REPEATABLE READ) and whatever the server is configured for. SQLite's
      // transactions are serial, so one is a snapshot already, and nothing is
      // asked of its adapter.
      const adapterOptions: TransactionOptions | undefined =
        options?.isolation === "snapshot" && dialect() !== "sqlite"
          ? { isolationLevel: "repeatable read", readOnly: true }
          : undefined;
      return runAdapterTransaction(
        adapterOptions === undefined
          ? transactions.transaction.bind(transactions)
          : <R>(work: (tx: AdapterTransactionHandles) => Promise<R>) =>
              transactions.transaction(work, adapterOptions),
        (tx: AdapterTransactionHandles) =>
          dialect() === "sqlite"
            ? runInPluginTransaction(() => run(tx))
            : run(tx)
      );
    },
  };
  const surface = createPluginDatabase(deps);

  return {
    db: Object.assign(surface, { raw: rawDb }),
    bindTo: (tx, work) =>
      bindPluginDatabase(deps, handlesOf(tx), work, {
        method: "ctx.hooks.onInTransaction",
      }),
  };
}

/**
 * The transaction's full adapter context when the adapter handed one, which
 * every adapter core ships does; undefined for one that supplies only the two
 * Drizzle handles this resolver's contract asks for. Core code a plugin passes
 * its transaction to writes through it (`plugin-transaction-link`), and with
 * none it refuses rather than writes outside the transaction.
 */
function asTransactionContext(
  tx: AdapterTransactionHandles
): TransactionContext | undefined {
  const candidate = tx as Partial<TransactionContext>;
  return typeof candidate.insert === "function" &&
    typeof candidate.select === "function" &&
    typeof candidate.updateCount === "function" &&
    typeof candidate.delete === "function"
    ? (tx as TransactionContext)
    : undefined;
}

/** Whether `value` has every method the one-purpose secrets helper calls. */
function isSecretsAdapter(value: unknown): value is SecretsAdapter {
  if (typeof value !== "object" || value === null) return false;
  const methods: readonly (keyof SecretsAdapter)[] = [
    "transaction",
    "select",
    "transactionOpenInFlow",
  ];
  return methods.every(
    name => typeof (value as Record<string, unknown>)[name] === "function"
  );
}

/**
 * The adapter as the one-purpose secrets helper uses it. The resolver's
 * contract names only the transaction methods, and every adapter core ships
 * has the rest; one that does not is refused with a clear error, rather than
 * failing on a missing method partway through a secret's write.
 */
function asSecretsAdapter(adapter: AdapterTransactions): SecretsAdapter {
  if (isSecretsAdapter(adapter)) return adapter;
  throw new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: "An unexpected error occurred.",
    logMessage:
      "The adapter this plugin context resolves has no select or transactionOpenInFlow, which one-purpose secrets need.",
    logContext: { reason: "secrets-adapter-incomplete" },
  });
}

/**
 * The adapter as keyed digests use it: a session of its own for the first
 * use, and whether the calling flow is in a transaction. Every adapter core
 * ships has both; one that does not is refused with a clear error.
 */
function isDigestKeyAdapter(value: unknown): value is DigestKeyAdapter {
  if (typeof value !== "object" || value === null) return false;
  const methods: readonly (keyof DigestKeyAdapter)[] = [
    "withSession",
    "transactionOpenInFlow",
  ];
  const record = value as Record<string, unknown>;
  return (
    typeof record.dialect === "string" &&
    methods.every(name => typeof record[name] === "function")
  );
}

function asDigestKeyAdapter(adapter: AdapterTransactions): DigestKeyAdapter {
  if (isDigestKeyAdapter(adapter)) return adapter;
  throw new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: "An unexpected error occurred.",
    logMessage:
      "The adapter this plugin context resolves has no dialect, withSession or transactionOpenInFlow, which keyed digests need.",
    logContext: { reason: "digest-adapter-incomplete" },
  });
}

/**
 * The resolved adapter as received-webhook claims need it, or a named failure
 * when a stand-in lacks a part of it, rather than a TypeError mid-claim.
 */
/**
 * The adapter this context resolves, as a plugin's durable events record
 * through it: checked for the two methods they use rather than cast, so a
 * context built over something less refuses plainly instead of failing on
 * the first event.
 */
function asDurableEventsAdapter(
  adapter: AdapterTransactions
): DurableEventsAdapter {
  const value: unknown = adapter;
  if (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).transaction === "function" &&
    typeof (value as Record<string, unknown>).afterCommit === "function"
  ) {
    return value as DurableEventsAdapter;
  }
  throw new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: "An unexpected error occurred.",
    logMessage:
      "The adapter this plugin context resolves has no transaction or afterCommit, which durable events need.",
    logContext: { reason: "durable-events-adapter-incomplete" },
  });
}

function asReceivedWebhooksAdapter(
  adapter: AdapterTransactions
): ReceivedWebhooksAdapter {
  const value: unknown = adapter;
  if (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).transaction === "function" &&
    typeof (value as Record<string, unknown>).transactionOpenInFlow ===
      "function" &&
    typeof (value as Record<string, unknown>).dialect === "string"
  ) {
    return value as ReceivedWebhooksAdapter;
  }
  throw new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: "An unexpected error occurred.",
    logMessage:
      "The adapter this plugin context resolves has no transaction, transactionOpenInFlow or dialect, which received-webhook claims need.",
    logContext: { reason: "received-webhooks-adapter-incomplete" },
  });
}

/** The four fluent methods of a Drizzle handle, and nothing else. */
function fluentOnly(handle: DatabaseInstance): DatabaseInstance {
  return {
    update: table => handle.update(table),
    delete: table => handle.delete(table),
    insert: table => handle.insert(table),
    select: columns => handle.select(columns),
  };
}

/**
 * `handle` for as long as `scope` is open, refusing every property read
 * after, and every call of a method read from it while it was open.
 *
 * The handle `ctx.db.raw.transaction` passes its work is bound to the
 * transaction's connection: on PostgreSQL and MySQL a client the pool leased
 * to it, on SQLite the database's only connection, where the transaction is
 * the adapter's `BEGIN IMMEDIATE`. A plugin that keeps it past the callback
 * and starts a statement through it would write on a client already back in
 * the pool, or on SQLite outside any transaction. Every statement starts with
 * a property read on the handle (`insert`, `select`, `execute`, `query`, ...),
 * so refusing the read refuses the statement before Drizzle builds anything.
 * A method read while the transaction was open and kept (`const insert =
 * tx.insert`) needs no read to start a statement later, so each method is
 * handed out wrapped: it checks again when it is called.
 *
 * `then` stays readable: resolving a promise with a value reads its `then`,
 * and a callback that returns its handle must not have its transaction fail
 * on that read. Symbols stay readable too: they are how a value is inspected
 * or converted, and no statement starts with one.
 *
 * What it cannot refuse is a builder made inside the callback and run after
 * it. Drizzle's builders hold the session they were made from, not this
 * handle, and run when first awaited, so a kept
 * `tx.insert(t).values(v)` awaited after the transaction still runs. An
 * object read off a full Drizzle handle (`tx.query`, for a plugin the app
 * granted raw SQL) is the same case: it is Drizzle's, and handing it out wrapped would
 * break the identity Drizzle looks its tables up by. The typed
 * `ctx.db.transaction` covers those cases; this escape hatch does not.
 */
function scopedHandle<H extends object>(handle: H, scope: TransactionScope): H {
  return new Proxy(handle, {
    get(target, property, receiver) {
      if (typeof property !== "string" || property === "then") {
        return Reflect.get(target, property, receiver) as unknown;
      }
      scope.assertOpen();
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      const method = value as (...args: unknown[]) => unknown;
      // Called as the method was called before it was wrapped, with the same
      // receiver, so a Drizzle method reads its own instance as it always has.
      return function scopedMethod(this: unknown, ...args: unknown[]) {
        scope.assertOpen();
        return Reflect.apply(method, this, args);
      };
    },
  });
}

/**
 * Runs `work` with `handle` behind a fresh scope, so the handle refuses once
 * the work has settled (see `scopedHandle`), whichever way it settles.
 */
function inRawTransactionScope<T>(
  handle: DatabaseInstance,
  work: (tx: DatabaseInstance) => Promise<T>
): Promise<T> {
  const scope = transactionScope("ctx.db.raw.transaction");
  return scope.run(() => work(scopedHandle(handle, scope)));
}

/**
 * The database surface a plugin actually receives.
 *
 * A NEW object exposing the fluent methods and a transaction, rather than the
 * live instance with its extras hidden by a type, so `execute` and `run` are
 * absent at runtime as well as in the type. This makes what a plugin declared
 * legible; it is not a sandbox, because plugins are trusted code and one can
 * still build raw SQL with its own `sql`. `rawSql` hands back the instance
 * itself, which is what declaring the capability means.
 *
 * The transaction is kept because without it a plugin has no way to make
 * several writes atomic. Its handle is restricted the same way. On SQLite it
 * runs through the adapter's `BEGIN IMMEDIATE` runner, since Drizzle's
 * better-sqlite3 transaction refuses an async callback, and the builder shares
 * the connection that runner opened. What the work throws reaches the plugin
 * as thrown, as Drizzle's transaction hands it back on PostgreSQL and MySQL,
 * rather than as the adapter's classification of it. The work runs marked as
 * a plugin transaction (`runInPluginTransaction`), so a service it calls can
 * refuse what a rollback of the plugin's transaction could not undo.
 */
function restrictDatabase(
  raw: DatabaseInstance,
  rawSqlAllowed: boolean,
  dialect: () => SupportedDialect,
  adapterTransaction: () => AdapterTransactions["transaction"]
): PluginRawDatabase {
  if (rawSqlAllowed) {
    // The live instance, with one exception: on SQLite its own `transaction`
    // is better-sqlite3's synchronous one, which refuses the async callback
    // `PluginRawDatabase` documents — so declaring raw SQL took away the
    // transaction every other plugin has. Everything else reaches the
    // instance unchanged. The work's handle is this same proxy, so its
    // `transaction` nests as a savepoint, as a Drizzle transaction's does on
    // PostgreSQL and MySQL, instead of reaching the synchronous one.
    //
    // On every dialect the handle the work receives refuses once the work
    // has settled (`inRawTransactionScope`), as the restricted handle below
    // does: holding raw SQL makes a kept handle more dangerous, not less. On
    // SQLite that handle is this proxy behind the scope, so a kept `tx`
    // refuses while `ctx.db.raw` itself stays usable.
    const live: PluginRawDatabase = new Proxy(raw as PluginRawDatabase, {
      get(target, property, receiver) {
        if (property !== "transaction") {
          return Reflect.get(target, property, receiver) as unknown;
        }
        if (dialect() === "sqlite") {
          return <T>(work: (tx: DatabaseInstance) => Promise<T>) =>
            runAdapterTransaction(adapterTransaction(), () =>
              runInPluginTransaction(() => inRawTransactionScope(live, work))
            );
        }
        const native = Reflect.get(target, property, target) as (
          work: (tx: DatabaseInstance) => Promise<unknown>,
          ...rest: unknown[]
        ) => Promise<unknown>;
        // Drizzle's own transaction, with any config it was given passed
        // through; only the handle its callback receives is scoped.
        return <T>(
          work: (tx: DatabaseInstance) => Promise<T>,
          ...rest: unknown[]
        ) =>
          native.call(
            target,
            tx => inRawTransactionScope(tx, work),
            ...rest
          ) as Promise<T>;
      },
    });
    return live;
  }
  const native = raw as DatabaseInstance & {
    transaction: <T>(work: (tx: DatabaseInstance) => Promise<T>) => Promise<T>;
  };
  // The work's handle refuses once the work has settled
  // (`inRawTransactionScope`): kept past the callback it would otherwise
  // write on a client already back in the pool, or on SQLite on the shared
  // connection outside any transaction.
  return {
    ...fluentOnly(raw),
    transaction: work =>
      dialect() === "sqlite"
        ? runAdapterTransaction(adapterTransaction(), () =>
            runInPluginTransaction(() =>
              inRawTransactionScope(fluentOnly(raw), work)
            )
          )
        : native.transaction(tx => inRawTransactionScope(fluentOnly(tx), work)),
  };
}

/**
 * Each registry row's fields, by the row's slug, as the one-row read reduces
 * a row: for a host-types walk that reads every row in one statement.
 */
function fieldsBySlug<R extends { slug: string }, F>(
  records: readonly R[],
  fieldsOf: (record: R) => F
): ReadonlyMap<string, F> {
  return new Map(records.map(record => [record.slug, fieldsOf(record)]));
}

/** The owner core's own declarations are kept under, in a context with no plugin. */
const CORE_SENDS_OWNER = "nextly";

/** The longest name a kind of held send or side effect may have. */
const MAX_HELD_KIND = 64;

/** `words`, checked: what a held kind is called, one and many, each with text in it. */
function heldWordsOf(words: unknown, what: string): void {
  const ok =
    typeof words === "object" &&
    words !== null &&
    ["one", "other"].every(key => {
      const value = (words as Record<string, unknown>)[key];
      return typeof value === "string" && value.trim() !== "";
    });
  if (!ok) {
    throw NextlyError.invalidInput({
      message: `${what} needs \`words\`: what one is called and what many are, such as { one: "newsletter", other: "newsletters" }.`,
    });
  }
}

/** `kind`, checked: a name with text in it, of at most 64 characters. */
function heldKindOf(kind: unknown, what: string): string {
  if (
    typeof kind !== "string" ||
    kind.trim() === "" ||
    kind.length > MAX_HELD_KIND
  ) {
    throw NextlyError.invalidInput({
      message: `${what} needs a kind: a name of 1 to ${MAX_HELD_KIND} characters.`,
    });
  }
  return kind.trim();
}

/**
 * The context's `site` view: the environment service's answer, narrowed to
 * what a plugin reads and frozen, so a plugin can neither set the environment
 * nor change
 * the answer another reader gets. The service is loaded on the first read,
 * so a context that never asks does not load it. The production addresses
 * are the deploy's, read from the process at each ask, as the plugins read
 * them before core held them: they need no database, and a test that names
 * them after the start is answered with them.
 *
 * What the plugin declares about the sends it holds is kept under its name
 * (`owner`), and taken back before the plugin starts again, as its hooks are.
 */
function pluginSiteView(
  pluginName: string | undefined,
  /**
   * The registration's own `nextly_meta`, where held sends are kept: an older
   * registration's callback, run after a reload, keeps to its own database.
   */
  heldSendStore: () => DeclaringMeta
): PluginSiteView {
  const owner = pluginName ?? CORE_SENDS_OWNER;
  /** Take a registration back when the plugin starts again. */
  const tracked = (undo: () => void): void => {
    if (pluginName !== undefined) recordPluginSubscription(pluginName, undo);
  };
  return Object.freeze({
    async read(): Promise<PluginSiteReading> {
      const { currentSiteEnvironment } = await import(
        "../domains/environments/current"
      );
      const state = await currentSiteEnvironment();
      return Object.freeze({
        environment: state.environment,
        held: state.held,
      });
    },
    bulkSends: Object.freeze({
      handle(kind: string, handlers: BulkSendHandlers): void {
        const name = heldKindOf(kind, "ctx.site.bulkSends.handle");
        heldWordsOf(handlers?.words, "ctx.site.bulkSends.handle");
        // Checked by kind, not called: a plugin written without types can
        // hand anything here.
        if (
          typeof handlers.release !== "function" ||
          !["function", "undefined"].includes(typeof handlers.discard)
        ) {
          throw NextlyError.invalidInput({
            message:
              "ctx.site.bulkSends.handle needs `release`, a function that sends one now, and an optional `discard`.",
          });
        }
        tracked(registerBulkSendKind(owner, name, handlers));
      },
      async declare(send: BulkSendDeclaration): Promise<BulkSendDecision> {
        // Loaded on the first declaration, as the environment service is.
        const { declareBulkSend, siteSendsNow } = await import(
          "../domains/environments/bulk-sends/declare"
        );
        return declareBulkSend(
          {
            meta: heldSendStore(),
            // Whether the site sends now, as `read()` answers its environment.
            sendsNow: siteSendsNow,
            now: () => new Date(),
          },
          owner,
          send
        );
      },
    }),
    declareHeld(kind: string, held: HeldKindDeclaration): void {
      const name = heldKindOf(kind, "ctx.site.declareHeld");
      heldWordsOf(held?.words, "ctx.site.declareHeld");
      if (typeof held.count !== "function") {
        throw NextlyError.invalidInput({
          message:
            "ctx.site.declareHeld needs `count`, a function answering how many wait now.",
        });
      }
      tracked(registerHeldKind(owner, name, held));
    },
    get productionAddresses(): readonly string[] {
      return deployProductionAddresses();
    },
  });
}

export function createPluginContext(
  getServiceFn: <T extends PluginServiceName>(
    name: T
  ) => T extends "collectionService"
    ? CollectionService
    : T extends "userService"
      ? UserService
      : T extends "mediaService"
        ? MediaService
        : T extends "emailService"
          ? EmailService
          : T extends "versionsService"
            ? VersionsService
            : T extends "singleRegistryService"
              ? SingleRegistryService
              : T extends "singleEntryService"
                ? SingleEntryService
                : T extends "collectionRegistryService"
                  ? CollectionRegistryService
                  : T extends "fieldGroupRegistryService"
                    ? FieldGroupRegistryService
                    : T extends "db"
                      ? DatabaseInstance
                      : T extends "relations"
                        ? AnyRelations
                        : T extends "dialect"
                          ? SupportedDialect
                          : T extends "logger"
                            ? Logger
                            : T extends "config"
                              ? NextlyServiceConfig
                              : T extends "adapter"
                                ? AdapterTransactions
                                : T extends "jobRegistry"
                                  ? JobRegistry
                                  : T extends "jobsDatabase"
                                    ? JobsPassDatabase
                                    : T extends "webhookFastDrainScheduler"
                                      ? WebhookFastDrainScheduler | null
                                      : T extends "metaService"
                                        ? DigestKeyStore
                                        : never,
  hookRegistry: {
    register: (
      hookType: HookContextPhase,
      collection: string,
      handler: HookHandler,
      owner?: HookOwner
    ) => void;
    unregister: (
      hookType: HookContextPhase,
      collection: string,
      handler: HookHandler,
      owner?: HookOwner
    ) => void;
    registerBeforeOperation: (
      collection: string,
      handler: BeforeOperationHandler,
      owner?: HookOwner
    ) => void;
    unregisterBeforeOperation: (
      collection: string,
      handler: BeforeOperationHandler,
      owner?: HookOwner
    ) => void;
    /**
     * Optional, so a registry written before the in-transaction phase still
     * builds a context; `ctx.hooks.onInTransaction` then refuses rather than
     * dropping the handler.
     */
    registerInTransaction?: (
      collection: string,
      runner: InTransactionRunner,
      owner?: HookOwner
    ) => void;
    unregisterInTransaction?: (
      collection: string,
      runner: InTransactionRunner,
      owner?: HookOwner
    ) => void;
    /**
     * Optional for the same reason: a registry without them refuses
     * `ctx.hooks.onCollectionDelete` rather than dropping the handlers.
     */
    registerCollectionDelete?: (
      runner: CollectionDeleteRunner,
      owner?: HookOwner
    ) => void;
    unregisterCollectionDelete?: (
      runner: CollectionDeleteRunner,
      owner?: HookOwner
    ) => void;
    /**
     * Optional likewise: a registry without them refuses
     * `ctx.hooks.onSingleCreate`, `onSingleDelete` and `onSingleRename`.
     */
    registerSingleChange?: (
      runner: SingleChangeRunner,
      owner?: HookOwner
    ) => void;
    unregisterSingleChange?: (
      runner: SingleChangeRunner,
      owner?: HookOwner
    ) => void;
  },
  /**
   * The plugin this context is built for — used to resolve `ctx.self`.
   * Optional so the factory stays usable without a plugin (empty `self`).
   */
  plugin?: PluginDefinition,
  /**
   * What the boot granted, decided once when it resolved the plugin list
   * (`decidePluginGrants`). The context reads this and never the plugin's
   * manifest, so a manifest changed after resolution, or one whose accessor
   * answers differently when read here, grants nothing. Absent, nothing is
   * granted.
   */
  grants: PluginGrants = NO_PLUGIN_GRANTS
): PluginContext {
  // Subscriptions made through this context are tracked under the plugin's name
  // so the runtime can clear them before the plugin re-initializes on HMR (B2).
  // The boot-time name, not the live one: `init` may rename its own
  // definition, and the identity this context attributes — hooks, events,
  // `ctx.self`, the auth grant — is the one the boot resolved.
  const pluginName = plugin === undefined ? undefined : bootNameOf(plugin);

  // Everything registered through this context is attributed to the plugin, so
  // a config reload can rebuild the config's own handlers without deleting a
  // plugin's -- the form builder registers its `afterRead` straight into the
  // `forms` namespace, and nothing would put that back. A context built without
  // a plugin has no identity to attribute to and keeps the registry's default.
  const hookOwner: HookOwner | undefined = pluginName
    ? `plugin:${pluginName}`
    : undefined;

  // One runner per handler, made on its first registration and reused, so
  // `offInTransaction` finds by identity the very runner `onInTransaction`
  // registered for that handler. The runner hands the handler this plugin's
  // database bound to the write's transaction, through the binder
  // `ctx.db.transaction` uses (resolved when a write runs it, by which time
  // the surface below exists).
  const inTransactionRunners = new WeakMap<
    InTransactionHandler,
    InTransactionRunner
  >();
  const inTransactionRunner = (
    handler: InTransactionHandler
  ): InTransactionRunner => {
    const known = inTransactionRunners.get(handler);
    if (known) return known;
    const runner: InTransactionRunner = (tx, write) =>
      bindToTransaction(tx, bound =>
        withWriteTransactionToken(tx, async (transaction, transactionKey) => {
          const read = storedReadOn(tx, write.collection);
          try {
            await handler({
              ...write,
              db: bound,
              transaction,
              transactionKey,
              readStored: read.readStored,
              readStoredOf: read.readStoredOf,
              fieldPaths: read.fieldPaths,
            });
          } catch (error) {
            // The handler's own failure is the write's; reads it left running
            // are waited for, so none outlives the transaction.
            await read.settle();
            throw error;
          }
          const unawaited = await read.settle();
          if (unawaited === undefined) return;
          throw unawaited instanceof Error
            ? unawaited
            : NextlyError.internal({
                logContext: {
                  reason: "in-transaction-read-failed-after-handler",
                  plugin: pluginName,
                },
              });
        })
      );
    inTransactionRunners.set(handler, runner);
    return runner;
  };

  // How the phase names a Single's write: `single:<slug>`.
  const SINGLE_TARGET_PREFIX = singleHookNamespace("");
  // The stored reads an in-transaction handler is handed: on the write's own
  // transaction, scoped to the field types this plugin contributes, as a
  // validator's is scoped to its own, and sharing one registry lookup per
  // collection for the whole handler. Refused once the handler settles, so a
  // read kept past it cannot reach a transaction that has moved on.
  const storedReadOn = (tx: TransactionContext, written: string) => {
    let settled = false;
    let reads: StoredReads | undefined;
    const refuseUnless = (fieldType: string, ownType: boolean) => {
      if (!settled && ownType) return;
      throw NextlyError.internal({
        logContext: {
          reason: settled
            ? "in-transaction-read-after-settle"
            : "in-transaction-read-of-another-field-type",
          plugin: pluginName,
          fieldType,
        },
      });
    };
    // Loaded on first use, as the phase is, and checked again once loaded: a
    // read started as the handler returned must not reach the transaction.
    const open = async (fieldType: string) => {
      const own = plugin?.contributes?.fieldTypes ?? [];
      refuseUnless(
        fieldType,
        own.some(entry => entry.type === fieldType)
      );
      const { storedReadsOn } = await import(
        "../domains/collections/services/stored-field-read"
      );
      refuseUnless(fieldType, true);
      reads ??= storedReadsOn({
        db: tx,
        executor: tx.getDrizzle(),
        defaultLocale:
          getServiceFn("config").localization?.defaultLocale ?? null,
      });
      return reads;
    };
    // Every read accepted before the handler settled, until it settles, so
    // the transaction ends only once they have finished, as the bound
    // database waits for statements the handler started and did not await.
    const inFlight = new Set<Promise<unknown>>();
    const tracked = <T>(work: Promise<T>): Promise<T> => {
      inFlight.add(work);
      const forget = () => inFlight.delete(work);
      void work.then(forget, forget);
      return work;
    };
    return {
      /**
       * Refuse further reads, wait for the ones still running, and answer
       * the first failure among them: one the handler never awaited, which
       * fails the write as an unawaited statement does.
       */
      settle: async (): Promise<unknown> => {
        settled = true;
        const outcomes = await Promise.allSettled([...inFlight]);
        const failed = outcomes.find(
          (outcome): outcome is PromiseRejectedResult =>
            outcome.status === "rejected"
        );
        return failed?.reason;
      },
      readStored: (
        fieldType: string,
        target: PluginStoredValueTarget
      ): Promise<PluginStoredValue> =>
        tracked(open(fieldType).then(reads => reads.read(fieldType, target))),
      readStoredOf: (
        fieldType: string,
        target: PluginStoredValuesTarget
      ): Promise<ReadonlyMap<string, PluginStoredValue>> =>
        tracked(open(fieldType).then(reads => reads.readOf(fieldType, target))),
      fieldPaths: (fieldType: string): Promise<readonly string[]> =>
        tracked(
          open(fieldType).then(reads =>
            reads.fieldPaths(
              written.startsWith(SINGLE_TARGET_PREFIX)
                ? { single: written.slice(SINGLE_TARGET_PREFIX.length) }
                : { collection: written },
              fieldType
            )
          )
        ),
    };
  };

  // Bound here, as both are optional on the registry this context is given.
  const registerInTransaction =
    hookRegistry.registerInTransaction?.bind(hookRegistry);
  const unregisterInTransaction =
    hookRegistry.unregisterInTransaction?.bind(hookRegistry);
  const registerCollectionDelete =
    hookRegistry.registerCollectionDelete?.bind(hookRegistry);
  const unregisterCollectionDelete =
    hookRegistry.unregisterCollectionDelete?.bind(hookRegistry);
  const registerSingleChange =
    hookRegistry.registerSingleChange?.bind(hookRegistry);
  const unregisterSingleChange =
    hookRegistry.unregisterSingleChange?.bind(hookRegistry);

  // The one registration behind `onSingleCreate`, `onSingleDelete` and
  // `onSingleRename`. The change's transaction reaches the plugin as a token of
  // its own, open while the handler runs and refused once it settles, as a
  // collection-delete handler's is, and the handler is let go with the plugin.
  const onSingleChange = (
    kind: SingleChange["kind"],
    method: PluginTransactionMethod,
    handle:
      | ((
          change: SingleChange,
          transaction: PluginCollectionTransaction
        ) => Promise<void>)
      | undefined
  ): void => {
    if (!registerSingleChange || !unregisterSingleChange) {
      throw NextlyError.internal({
        logContext: {
          reason: "hook-registry-without-single-change",
          plugin: pluginName,
        },
      });
    }
    if (handle === undefined) return;
    const runner: SingleChangeRunner = {
      kind,
      inTransaction: (change, tx) =>
        withWriteTransactionToken(
          tx,
          transaction => handle(change, transaction),
          method
        ),
    };
    registerSingleChange(runner, hookOwner);
    if (pluginName) {
      recordPluginSubscription(pluginName, () =>
        unregisterSingleChange(runner, hookOwner)
      );
    }
  };

  // Create simplified hook registry for plugins
  const pluginHooks: PluginHookRegistry = {
    on: (hookType, collection, handler) => {
      hookRegistry.register(
        hookType,
        collection,
        handler as HookHandler,
        hookOwner
      );
      if (pluginName) {
        recordPluginSubscription(pluginName, () =>
          hookRegistry.unregister(
            hookType,
            collection,
            handler as HookHandler,
            hookOwner
          )
        );
      }
    },
    off: (hookType, collection, handler) => {
      hookRegistry.unregister(
        hookType,
        collection,
        handler as HookHandler,
        hookOwner
      );
    },
    onBeforeOperation: (collection, handler) => {
      hookRegistry.registerBeforeOperation(collection, handler, hookOwner);
      if (pluginName) {
        recordPluginSubscription(pluginName, () =>
          hookRegistry.unregisterBeforeOperation(collection, handler, hookOwner)
        );
      }
    },
    offBeforeOperation: (collection, handler) => {
      hookRegistry.unregisterBeforeOperation(collection, handler, hookOwner);
    },
    onInTransaction: (collection, handler) => {
      // Refused, not dropped: a handler that silently never ran would leave
      // the plugin's rows out of step with every entry written after it.
      if (!registerInTransaction || !unregisterInTransaction) {
        throw NextlyError.internal({
          logContext: {
            reason: "hook-registry-without-in-transaction-phase",
            plugin: pluginName,
          },
        });
      }
      const runner = inTransactionRunner(handler as InTransactionHandler);
      registerInTransaction(collection, runner, hookOwner);
      if (pluginName) {
        recordPluginSubscription(pluginName, () =>
          unregisterInTransaction(collection, runner, hookOwner)
        );
      }
    },
    offInTransaction: (collection, handler) => {
      // A registry without the phase holds none of its handlers.
      unregisterInTransaction?.(
        collection,
        inTransactionRunner(handler as InTransactionHandler),
        hookOwner
      );
    },
    onCollectionDelete: handlers => {
      if (!registerCollectionDelete || !unregisterCollectionDelete) {
        throw NextlyError.internal({
          logContext: {
            reason: "hook-registry-without-collection-delete",
            plugin: pluginName,
          },
        });
      }
      const { impact, inTransaction } = handlers;
      const runner: CollectionDeleteRunner = {
        ...(impact === undefined ? {} : { impact }),
        // The delete's transaction reaches the plugin as a token of its own,
        // open while the handler runs and refused once it settles, as an
        // in-transaction handler's is; a statement it started and did not
        // await finishes before the delete goes on.
        ...(inTransaction === undefined
          ? {}
          : {
              inTransaction: (slug: string, tx: TransactionContext) =>
                withWriteTransactionToken(
                  tx,
                  transaction => inTransaction({ slug, transaction }),
                  "ctx.hooks.onCollectionDelete"
                ),
            }),
      };
      registerCollectionDelete(runner, hookOwner);
      if (pluginName) {
        recordPluginSubscription(pluginName, () =>
          unregisterCollectionDelete(runner, hookOwner)
        );
      }
    },
    // Each hands the plugin its own view of the change. The registry runs a
    // runner only for changes of its kind, so the other branch never runs.
    onSingleCreate: ({ inTransaction }) =>
      onSingleChange(
        "created",
        "ctx.hooks.onSingleCreate",
        inTransaction &&
          ((change, transaction) =>
            change.kind === "created"
              ? inTransaction({ slug: change.slug, transaction })
              : Promise.resolve())
      ),
    onSingleDelete: ({ inTransaction }) =>
      onSingleChange(
        "deleted",
        "ctx.hooks.onSingleDelete",
        inTransaction &&
          ((change, transaction) =>
            change.kind === "deleted"
              ? inTransaction({ slug: change.slug, transaction })
              : Promise.resolve())
      ),
    onSingleRename: ({ inTransaction }) =>
      onSingleChange(
        "renamed",
        "ctx.hooks.onSingleRename",
        inTransaction &&
          ((change, transaction) =>
            change.kind === "renamed"
              ? inTransaction({
                  slug: { ...change.slug },
                  label: { ...change.label },
                  transaction,
                })
              : Promise.resolve())
      ),
  };

  // Retrieve services from container
  const collectionService = getServiceFn("collectionService");
  const userService = getServiceFn("userService");
  const mediaService = getServiceFn("mediaService");
  const emailService = getServiceFn("emailService");
  // The raw handle is restricted unless the boot GRANTED this plugin raw SQL:
  // it declared the capability before setup and the app lists it.
  // `DatabaseInstance` already describes only the fluent surface, but the
  // object handed over was the live Drizzle instance, which carries `execute`,
  // `run` and its own client, so the ordinary way to run raw SQL needed no
  // declaration at all. Removing them makes the manifest the place raw SQL is
  // declared; it does not sandbox a plugin, which is trusted code. The typed
  // surface below exposes this handle as `raw`.
  const rawDb = restrictDatabase(
    getServiceFn("db"),
    plugin !== undefined && grants.rawSql.includes(bootNameOf(plugin)),
    // Both resolved when a transaction starts, not now: the context can be
    // built before the database is connected. A closure, so the adapter
    // keeps its receiver.
    () => getServiceFn("dialect"),
    () => {
      const adapter = getServiceFn("adapter");
      return work => adapter.transaction(work);
    }
  );

  /**
   * `ctx.db` — the typed, owner-checked surface over the restricted raw
   * handle.
   *
   * Built lazily so it reads the ACTIVE extension schema at call time rather
   * than at context construction. A context outlives a reload; capturing the
   * schema here would hand a plugin a view of tables the config no longer
   * declares, and the failure would be a query against a dropped table.
   *
   * `raw` preserves the documented escape hatch this used to BE. Removing a
   * surface plugins already depend on, in the same change that adds its
   * replacement, would break every one of them at once.
   */
  // The relations config is asked for on every relational access rather than
  // once here: the registry replaces it when a table is re-registered, and a
  // context outlives that.
  const { db, bindTo: bindToTransaction } = buildPluginDatabase(
    rawDb,
    () => getServiceFn("relations"),
    // Resolved on use, like `raw`'s transaction: the context can be built
    // before the database is connected.
    () => getServiceFn("adapter"),
    () => getServiceFn("dialect"),
    plugin
  );
  const logger = getServiceFn("logger");
  const config = getServiceFn("config");

  // Route isolated event-handler diagnostics through the resolved logger.
  const rawBus = getEventBus();
  rawBus.setLogger(logger);
  // Per-plugin event bus: `on()` also records an unsubscribe thunk so the
  // runtime can clear this plugin's subscriptions before it re-initializes on
  // HMR (B2), and `emit()` refuses every name outside the plugin's own
  // namespace, core's included. Every other method
  // delegates to the shared bus unchanged.
  const bus: EventBus = pluginName
    ? new Proxy(rawBus, {
        get(target, prop) {
          if (prop === "on") {
            return (name: EventName, handler: EventHandler) => {
              target.on(name, handler);
              recordPluginSubscription(pluginName, () =>
                target.off(name, handler)
              );
            };
          }
          if (prop === "emit") {
            return (
              name: EventName,
              payload: unknown,
              options?: PluginEmitOptions
            ) => {
              // Thrown at the plugin author rather than dropped: emitting a
              // core event is a programming error, and a silent no-op would
              // leave them debugging a listener that never fires.
              if (isReservedEventName(name)) {
                throw NextlyError.forbidden({
                  logContext: {
                    reason: "plugin-emit-reserved-event",
                    plugin: pluginName,
                    event: name,
                  },
                });
              }
              // Nor for another plugin: a listener on that plugin's event
              // would act on something its owner never did.
              if (!isInPluginNamespace(pluginName, name)) {
                throw NextlyError.forbidden({
                  logContext: {
                    reason: "plugin-emit-outside-namespace",
                    plugin: pluginName,
                    event: name,
                  },
                });
              }
              emitAfterCommit(
                () => target.emit(name, payload),
                options?.tx,
                () => getServiceFn("adapter"),
                logger
              );
            };
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      })
    : rawBus;
  // The durable half, beside the bus: what a plugin records with its work
  // and delivers until each subscriber has it.
  const durable = pluginDurableEvents(plugin, () =>
    asDurableEventsAdapter(getServiceFn("adapter"))
  );
  const emitDurable = durable.emitDurable.bind(durable);
  const onDurable = durable.onDurable.bind(durable);
  const events = new Proxy(bus as unknown as PluginContext["events"], {
    get(target, prop) {
      if (prop === "emitDurable") return emitDurable;
      if (prop === "onDurable") return onDurable;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  // Built once per context rather than per call: it closes over the
  // allowlist, and nothing about it changes between requests. The owner's
  // private hosts come from the consent read before any `setup` ran, under
  // the name the boot resolved, never from `config.security`, which a
  // transformer may have rewritten.
  const pluginFetch = plugin
    ? createPluginFetchFor(
        plugin,
        privateHostsFor(config.pluginConsent, bootNameOf(plugin))
      )
    : undefined;
  const pluginPrincipals = plugin ? createPluginPrincipals(plugin) : undefined;
  const pluginLimits = plugin ? createPluginLimits(plugin) : undefined;
  // Whose secrets and webhook types this context reaches: the plugin's, or
  // core's for a context built without one. The boot-time name, not the
  // mutable one: a plugin renaming itself in `init` onto a listed name must
  // not reach that name's secrets or webhook types.
  const owner = plugin === undefined ? CORE_SECRETS_OWNER : bootNameOf(plugin);

  const filterRegistry = getFilterRegistry();
  filterRegistry.setLogger(logger);
  // Consults what the plugins DECLARED, which was collected and thrown away —
  // so a declared payload schema checked nothing. The payload half runs in
  // development only, and warns once per point; the kind half runs always.
  // See the checker.
  const checkPayload = createPayloadChecker(
    getDeclaredHookPoints(),
    message => logger.warn(message),
    { payloads: env.NODE_ENV !== "production" }
  );
  const pluginFilters: PluginFilterRegistry = {
    add: (name, fn) => filterRegistry.addFilter(name, fn),
    remove: (name, fn) => filterRegistry.removeFilter(name, fn),
    apply: (name, value, context) => {
      // The value handed to a filter IS the payload at this seam. The kind
      // names THIS registry API, so a point declared otherwise is reported —
      // a decision run through here loses its fail-closed veto.
      checkPayload(name, value, "filter");
      return filterRegistry.applyFilters(name, value, context);
    },
    decide: (name, initial, context) => {
      // The CONTEXT is the payload of a decision point — the subject being
      // decided — not the verdict, which has one shape for every point.
      checkPayload(name, context, "decision");
      return filterRegistry.applyDecision(name, initial, context);
    },
  };
  const pluginActions: PluginActionRegistry = {
    add: (name, fn) => filterRegistry.addAction(name, fn),
    remove: (name, fn) => filterRegistry.removeAction(name, fn),
    run: (name, payload, context) => {
      checkPayload(name, payload, "action");
      return filterRegistry.runActions(name, payload, context);
    },
  };

  // Resolved once: `ctx.self` names the collections, and the own-collection
  // grant is issued for exactly those, so the two cannot disagree.
  const self: PluginSelf = plugin
    ? resolvePluginSelf(plugin)
    : { name: "", collections: {}, singles: {} };

  // Under this plugin's own key, kept in `nextly_meta` sealed in its name.
  // The store and the install's secrets are read per call, as above. One
  // helper for `ctx.security.digests` and for the recipient digests its
  // queued email carries, so the two are one key and agree.
  const digests = createKeyedDigests({
    owner,
    store: () => getServiceFn("metaService"),
    adapter: () => asDigestKeyAdapter(getServiceFn("adapter")),
    // The keyed generations only: a key is sealed and opened with one.
    secrets: () =>
      secretGenerations(env.NEXTLY_SECRET, env.NEXTLY_SECRET_PREVIOUS).filter(
        (generation): generation is string => typeof generation === "string"
      ),
  });
  const emailScope = pluginKeyScope(pluginName);
  if (pluginName) {
    // The digests its queued emails' recipients carry and its exclusions are
    // compared by, withdrawn at teardown with its other subscriptions.
    recordPluginSubscription(
      pluginName,
      useRecipientDigester(emailScope, mailbox =>
        digests.digest(RECIPIENT_DIGEST_PURPOSE, mailbox)
      )
    );
  }

  return {
    services: {
      // Bound to this plugin's boot name, so what its services record names
      // it, whatever the plugin itself says. A rewrite of a Single goes to
      // the Singles service, resolved on its first use.
      collections: wrapCollectionsForPlugin(
        collectionService,
        undefined,
        pluginName,
        () => getServiceFn("singleEntryService")
      ),
      // The Singles service is resolved on the first own-Single read, for
      // the same reason `versions` and `singles` below are resolved on
      // access: a context built by a caller that never reads one asks
      // nothing of it.
      ownCollections: ownCollectionReads(
        collectionService,
        Object.values(self.collections),
        {
          owned: Object.values(self.singles),
          service: () => getServiceFn("singleEntryService"),
        },
        // What a host read is judged against: this plugin's field types, and
        // each schema as the registries hold it when the read is made, so a
        // collection created or changed at runtime is judged as it is now.
        // The registries are asked inside the read's transaction scope, so
        // they read on its connection.
        {
          fieldTypes: (plugin?.contributes?.fieldTypes ?? []).map(
            fieldType => fieldType.type
          ),
          fieldsOf: async (kind, slug) => {
            if (kind === "Single") {
              const record = await getServiceFn(
                "singleRegistryService"
              ).getSingleBySlug(slug);
              return record?.fields ?? null;
            }
            const record = await getServiceFn(
              "collectionRegistryService"
            ).getCollectionBySlug(slug);
            return record === null ? null : collectionFields(record);
          },
          componentFields: async slug =>
            (
              await getServiceFn(
                "fieldGroupRegistryService"
              ).getComponentBySlug(slug)
            )?.fields ?? null,
          // The listings a plugin reads through `services.collections` and
          // `services.singles`, so the host-types walk describes each entry
          // as those do, each beside the fields `fieldsOf` would take from
          // it, from the same statement. The collection listing ignores its
          // request context; its record carries the registry's fields, with
          // the title and slug inputs every collection has, which are of no
          // plugin's type (a registered type cannot take a built-in name).
          listCollections: async limit =>
            (
              await collectionService.listCollections(
                { page: 1, limit, sortBy: "slug", sortOrder: "asc" },
                {}
              )
            ).data.map(record => ({
              record,
              fields: collectionFields(record),
            })),
          // The rows `services.singles.list` lists, in its order, described
          // by its own mapping; the row's declared fields come beside it,
          // since the description drops the component a field names.
          listSingles: async () =>
            (await getServiceFn("singleRegistryService").getAllSingles()).map(
              row => ({
                record: toPluginSingleRecord(row),
                fields: row.fields,
              })
            ),
          // Every row at once, each reduced to its fields exactly as
          // `componentFields` reduces the one row it reads.
          allComponentFields: async () =>
            fieldsBySlug(
              await getServiceFn(
                "fieldGroupRegistryService"
              ).getAllComponents(),
              record => record.fields
            ),
        }
      ),
      // The plugin view, refusing the writes that decide who administers the
      // site; core's own callers keep the unrestricted instance. Resolved on
      // access like `versions` below, so a context built by a caller that
      // never manages users asks nothing of the service it was handed.
      get users() {
        return usersForPlugin(userService.forPlugins());
      },
      media: mediaForPlugin(mediaService),
      // A plugin's keys are its own: scoped to its name, so two plugins, or a
      // plugin and the site, never name one send with the same key.
      email: Object.freeze({
        // Its sends attach private files from its own collections only, the
        // ones `ctx.files` reaches: `self` names both, so they agree.
        ...methodFacade(
          scopedSender(
            emailService,
            emailScope,
            Object.values(self.collections)
          ),
          PLUGIN_EMAIL_METHODS
        ),
        // Its own queued emails only, and its own digests, by its scope.
        readQueued: (ids: readonly string[]) =>
          scopedSender(emailService, emailScope).readQueued(ids),
        recipientDigest: (address: string) =>
          scopedSender(emailService, emailScope).recipientDigest(address),
        // Each change of its own queued emails, in the change's transaction,
        // with this plugin's database and collection token bound to it.
        onQueuedEmailChange: (handler: QueuedEmailChangeHandler) => {
          const undo = onQueuedEmailChange(emailScope, (change, tx) =>
            bindToTransaction(tx, db =>
              withWriteTransactionToken(
                tx,
                async transaction => {
                  await handler(change, { db, transaction });
                },
                "ctx.services.email.onQueuedEmailChange"
              )
            )
          );
          if (pluginName) recordPluginSubscription(pluginName, undo);
          return undo;
        },
        // Its own sends only, by the same scope its keys are claimed in.
        forgetSends: (
          input: ForgetSendsInput,
          options?: { tx?: PluginTransaction }
        ) =>
          forgetPluginSends(pluginKeyScope(pluginName), input, {
            tx: options?.tx,
            // The context's own adapter, as its other services use.
            adapter: getServiceFn("adapter"),
            secrets: pluginSettingsSecrets(env),
          }),
      }),
      // Resolved on access, not at construction: `createPluginContext` is
      // exported, and a resolver written before this service existed would
      // otherwise throw while building the context for callers that never
      // touch version history.
      get versions() {
        const versions = getServiceFn("versionsService");
        return Object.freeze({
          ...pluginVersionReads(() => versions),
          ...pluginVersionWrites(() => versions, pluginName),
          listEvents: readEventsForPlugin,
        });
      },
      // Built per access like `users` above; it holds nothing of its own and
      // loads the workflow operations only when a method is first called.
      get workflows() {
        return pluginWorkflowsService();
      },
      // Lazy for the same reason as `versions` directly above: this module is
      // exported, so a context built by a caller that never asks about Singles
      // must not require the registry to have been resolved first.
      get singles() {
        return wrapSinglesForPlugin(getServiceFn("singleRegistryService"));
      },
      // Queueing work for later. Lazy like its neighbours above and for the same
      // reason: this module is exported, so a context built by a caller that
      // never queues a job must not require the runner to be resolved first.
      //
      // Reached through `ctx.services` rather than by re-exporting the Direct
      // API from the SDK. A plugin that declares a job type with `defineJob`
      // needs somewhere to ASK for one; without this the only route was
      // importing the core `nextly` entry directly, crossing the boundary the
      // SDK exists to draw.
      //
      // Built for THIS plugin, so running a sweep now is limited to the sweeps
      // it contributes; see `plugin-jobs`.
      get jobs() {
        return pluginJobsNamespace(
          plugin?.name,
          contextSweepHost({
            registry: () => getServiceFn("jobRegistry"),
            database: () => getServiceFn("jobsDatabase"),
          })
        );
      },
      plugins: buildPluginServicesNamespace(),
    },
    db,
    // Resolved on access: the context can be built before the database is
    // connected.
    get dialect() {
      return getServiceFn("dialect");
    },
    logger,
    events,
    nextlyVersion: getCoreVersion(),
    startMode: registrationMode(),
    startPurpose: startPurpose(),
    self,
    config: pluginConfigView(config),
    hooks: pluginHooks,
    publicAddresses: pluginPublicAddresses({
      bindTo: bindToTransaction,
      owner: hookOwner ?? "app",
      dialect: () => getServiceFn("dialect"),
      // Withdrawn at teardown with the plugin's other subscriptions.
      onTeardown: undo => {
        if (pluginName) recordPluginSubscription(pluginName, undo);
      },
      config,
    }),
    filters: pluginFilters,
    actions: pluginActions,
    // A plain property rather than a getter: `runPluginRoute` spreads the base
    // context on every request, which would evaluate a top-level getter each
    // time. The instance itself resolves its dependencies lazily instead.
    // Bound to the plugin and to the boot's verdict, so `completeLogin`
    // answers to the grant decided at resolution; a context built for no
    // plugin is core's own and gets the shared one.
    auth: plugin ? getPluginAuthApiFor(plugin, grants) : getPluginAuthApi(),
    // Built once here and kept as a plain property, like `auth`: it holds no
    // per-request state, so the copy every route spreads is the same helper.
    security: {
      passwords: createPasswordHelper({
        breachedPasswords: config.security?.breachedPasswords,
        logger,
      }),
      opaque: createOpaqueSecrets(),
      // Verifying holds no state: the secrets come with each call, from
      // wherever the plugin keeps them. Claims are kept within this plugin's
      // name, on the adapter read per call through this context's own
      // resolver, as the secrets helper's is.
      webhooks: createPluginReceivedWebhooks({
        owner,
        adapter: () => asReceivedWebhooksAdapter(getServiceFn("adapter")),
      }),
      // Kept within this plugin's name. The adapter is read per call, as the
      // context can be built before the database connects, and through this
      // context's own resolver rather than the global container: a context
      // outlives a container being cleared, as on a reload while old plugins
      // finish tearing down. The install's secrets are read per call so a
      // rotation applies at once.
      // Under this plugin's own key, kept in `nextly_meta` sealed in its name.
      // The store and the install's secrets are read per call, as above.
      digests,
      secrets: createOneTimeSecrets({
        owner,
        adapter: () => asSecretsAdapter(getServiceFn("adapter")),
        // Every generation, the unkeyed one included: a secret minted before
        // NEXTLY_SECRET was set stays readable while '[null]' keeps it.
        // The current generation first, the unkeyed one when no NEXTLY_SECRET is set, as the
        // helper writes with the head of this list.
        secrets: () =>
          generationsCurrentFirst(
            env.NEXTLY_SECRET,
            env.NEXTLY_SECRET_PREVIOUS
          ),
      }),
      // Bound to this plugin's boot name, so it opens only what this plugin
      // sealed. The secrets are read per call, as its settings read them, so
      // a rotation applies at once. A context built without a plugin (the
      // auth strategies', an app hook's) gets one that refuses: those share
      // one owner, and a package's auth strategy is handed one, so it could
      // otherwise open what another of them sealed.
      sealed: plugin
        ? createPluginSealedValues({
            owner,
            current: () => env.NEXTLY_SECRET,
            secrets: () => pluginSettingsSecrets(env),
          })
        : createPluginlessSealedValues(),
    },
    // Kept within this plugin's name, which decides the types it may record.
    // The adapter is read per call and through this context's own resolver,
    // as the secrets helper's is.
    // Under the same name as its webhooks: a plugin expires its own tags.
    cache: createPluginCache(owner),
    // The site's environment and held state, read-only. A plain frozen object,
    // as it holds no per-request state; the environment service keeps the one
    // answer.
    site: pluginSiteView(pluginName, () => getServiceFn("metaService")),
    webhooks: createPluginWebhooks(
      owner,
      () => asSecretsAdapter(getServiceFn("adapter")),
      () => getServiceFn("webhookFastDrainScheduler")
    ),
    // Present only when the plugin declared a settings schema: without one
    // there is nothing to validate a write against, and an untyped bag is
    // exactly what this store exists to replace.
    // The UNRESTRICTED handle, deliberately. `restrictDatabase` bounds what the
    // PLUGIN may issue; this store is core code writing core-owned rows into a
    // core-owned table, and it needs a transaction to apply a multi-key patch
    // as one thing. The plugin never receives this handle — only `get` and
    // `set`, which take a validated patch.
    ...(plugin?.contributes?.settings
      ? {
          settings: createPluginSettings(
            plugin,
            getServiceFn("db"),
            getServiceFn("dialect"),
            // The adapter, reachable LAZILY like the handle: SQLite writes
            // need its manual BEGIN IMMEDIATE runner, the change is announced
            // through its `afterCommit`, and the context can be built before
            // the database is connected.
            () => getServiceFn("adapter")
          ),
        }
      : {}),
    ...(pluginFetch ? { fetch: pluginFetch } : {}),
    ...(plugin?.contributes?.audit ? { audit: createPluginAudit(plugin) } : {}),
    // Only for a plugin that declares Inbox kinds, bound to them: it records
    // and fixes its own, never core's or another plugin's.
    // Bound to the plugin's boot-time name (`owner`), which its kinds were
    // published under, not the mutable one: a plugin renaming itself in
    // `init` neither loses its own kinds nor takes another plugin's.
    ...pluginNoticesOf(plugin, owner),
    // Only for a plugin that declares emails to the site's owners, bound to
    // its boot-time name for the same reason: its events and its limits are
    // its own, whatever it renames itself to.
    ...pluginNotifyOf(plugin, owner),
    // Only for a plugin with a collection of files, bound to the collections
    // `self` names, so `ctx.files` reaches exactly the plugin's own.
    ...(declaresFiles(plugin) ? { files: createPluginFiles(self, owner) } : {}),
    // Only for a plugin that registers kinds: a context with nothing of its
    // own to recognise has no use for it, as one with no settings has none
    // for `settings`.
    ...(pluginPrincipals ? { principals: pluginPrincipals } : {}),
    ...(pluginLimits ? { limits: pluginLimits } : {}),
  };
}

/**
 * Deliver a plugin's event once the work that emitted it commits, by the one
 * rule every emit follows: with the plugin's own transaction handle, when
 * that transaction commits; inside a transaction the calling flow holds,
 * when its outermost transaction commits (a savepoint that rolls back drops
 * its own, and a retried attempt's are discarded); outside any transaction,
 * at once. Never for work that rolled back. Called once the name has passed
 * every refusal, so a refused event is never held.
 */
function emitAfterCommit(
  deliver: () => void,
  tx: PluginTransaction | undefined,
  adapter: () => Pick<DrizzleAdapter, "afterCommit">,
  logger: Pick<Logger, "error">
): void {
  if (tx !== undefined) {
    try {
      linkedTransaction(tx, "events.emit").afterCommit(deliver);
    } catch (error) {
      // A handle whose transaction has ended, committed or rolled back, is
      // refused, as every use of it is; the message says what to do instead.
      if (
        NextlyError.is(error) &&
        error.logContext?.reason === "plugin-transaction-finished"
      ) {
        throw NextlyError.validation({
          errors: [
            {
              path: "tx",
              code: "INVALID",
              message:
                "This transaction has already finished: emit without `tx` once the transaction has returned, or emit inside its callback.",
            },
          ],
          logContext: { reason: "plugin-transaction-finished" },
        });
      }
      throw error;
    }
    return;
  }
  // Held while the calling flow is inside a transaction, run now (before
  // this returns) when it is not: the adapter's own rule for what runs after
  // a commit, so a plugin's event and core's after-commit work agree,
  // delivered outside an in-transaction handler that emitted it, as that work
  // is.
  void adapterAfterCommit(adapter(), deliver, error => {
    logger.error("A plugin's event could not be delivered after commit", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * A plugin's `emitDurable` and `onDurable`: its durable events, recorded by
 * the one rule its `emit` follows, and offered for prompt dispatch once
 * they commit; its subscribers, keyed by its boot-time name and the name it
 * gives each, and retired when the plugin is torn down. A context built
 * without a plugin has no events of its own to record, and refuses both.
 */
function pluginDurableEvents(
  plugin: PluginDefinition | undefined,
  adapter: () => DurableEventsAdapter
): PluginDurableEvents {
  if (plugin === undefined) {
    const refusal = (): NextlyError =>
      NextlyError.forbidden({
        logContext: { reason: "durable-events-without-plugin" },
      });
    const refuse = (): never => {
      throw refusal();
    };
    return {
      // Rejects rather than throws, as an emit that is refused for any
      // other reason does.
      emitDurable: () => Promise.reject(refusal()),
      onDurable: refuse,
    };
  }
  const owner = bootNameOf(plugin);
  const recorder = createDurableEventRecorder({
    owner,
    durable: durableEventNames(plugin.contributes?.events),
    adapter,
    kick: getDurableEventsKick,
  });
  return {
    emitDurable: (name, payload, options) =>
      recorder.record(name, payload, options),
    onDurable(name, subscriber, handler) {
      getDurableSubscribers().register(owner, name, subscriber, handler);
      // Torn down with the plugin, as its other subscriptions are: retired,
      // so a re-initialised plugin registers the same names again, and an
      // event dispatched before it has is still owed to them.
      recordPluginSubscription(owner, () =>
        getDurableSubscribers().retireOwner(owner)
      );
    },
  };
}
