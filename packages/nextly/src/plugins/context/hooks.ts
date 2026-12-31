/**
 * What a plugin registers through `ctx.hooks`, `ctx.filters` and
 * `ctx.actions`, and what an in-transaction handler is given.
 */

import type { Action, Decision, Filter } from "../../filters";
import type {
  BeforeOperationHandler,
  CollectionDeleteImpactItem,
  HookContextPhase,
  HookHandler,
  InTransactionWrite,
} from "../../hooks/types";
import type {
  PluginStoredValue,
  PluginStoredValuesTarget,
  PluginStoredValueTarget,
} from "../contributions";
import type { PluginTransaction } from "../database/plugin-database";
import type {
  HookPointContext,
  HookPointNameOf,
  HookPointPayload,
  HookPointValue,
} from "../hook-point-payloads";
import type { PluginCollectionTransaction } from "../service-opts";

// ============================================================
// Plugin Hook Registry Interface
// ============================================================

/**
 * Simplified hook registry interface for plugins.
 *
 * Provides only the methods plugins should use (register/unregister hooks).
 * Internal methods like `execute()` and `clear()` are not exposed.
 *
 * @example
 * ```typescript
 * export const myPlugin = definePlugin({
 *   name: 'my-plugin',
 *
 *   async init(nextly) {
 *     // Register a beforeCreate hook
 *     nextly.hooks.on('beforeCreate', 'posts', async (context) => {
 *       context.data.slug = slugify(context.data.title);
 *       return context.data;
 *     });
 *
 *     // Register a global hook (all collections)
 *     nextly.hooks.on('afterCreate', '*', async (context) => {
 *       nextly.logger.info(`Created ${context.collection}:${context.data?.id}`);
 *     });
 *   }
 * });
 * ```
 */
export interface PluginHookRegistry {
  /**
   * Register a hook for a specific collection and hook type.
   *
   * @param hookType - Type of hook (beforeCreate, afterCreate, etc.)
   * @param collection - Collection name or '*' for global hooks
   * @param handler - Hook function to execute
   *
   * @example
   * ```typescript
   * // Collection-specific hook
   * nextly.hooks.on('beforeCreate', 'users', async (context) => {
   *   context.data.password = await bcrypt.hash(context.data.password, 10);
   *   return context.data;
   * });
   *
   * // Global hook (runs for all collections)
   * nextly.hooks.on('afterDelete', '*', async (context) => {
   *   console.log(`Deleted from ${context.collection}`);
   * });
   * ```
   *
   * @typeParam T - The document shape. Pass it to get a typed `context.data`
   *   instead of casting — prefer this over `as unknown as`:
   * ```typescript
   * interface Post { id: string; title: string; status: string }
   * nextly.hooks.on<Post>('beforeCreate', 'posts', (context) => {
   *   // context.data is typed Post — no cast needed
   *   if (context.data?.status === 'published') { ... }
   *   return context.data;
   * });
   * ```
   */
  on<T = unknown>(
    hookType: HookContextPhase,
    collection: string,
    handler: HookHandler<T>
  ): void;

  /**
   * Unregister a previously registered hook.
   *
   * @param hookType - Type of hook
   * @param collection - Collection name or '*'
   * @param handler - The exact handler function to remove
   *
   * @example
   * ```typescript
   * const myHook = async (context) => { ... };
   *
   * // Register
   * nextly.hooks.on('beforeCreate', 'posts', myHook);
   *
   * // Later, unregister
   * nextly.hooks.off('beforeCreate', 'posts', myHook);
   * ```
   */
  off<T = unknown>(
    hookType: HookContextPhase,
    collection: string,
    handler: HookHandler<T>
  ): void;

  /**
   * Register a `beforeOperation` hook.
   *
   * Separate from {@link on} because the handler is shaped differently: it
   * receives the operation's `args` -- the data, id or where clause about to be
   * used -- rather than a document, and returning a modified set replaces them.
   *
   * @param collection - Collection name or '*' for all collections
   * @param handler - Hook function to execute
   *
   * @example
   * ```typescript
   * nextly.hooks.onBeforeOperation('posts', (context) => {
   *   if (context.operation === 'read') {
   *     return { ...context.args, where: { ...context.args.where, archived: false } };
   *   }
   * });
   * ```
   */
  onBeforeOperation<T = unknown>(
    collection: string,
    handler: BeforeOperationHandler<T>
  ): void;

  /**
   * Unregister a `beforeOperation` hook, the counterpart to
   * {@link onBeforeOperation}.
   *
   * @param collection - Collection name or '*'
   * @param handler - The exact handler function to remove
   */
  offBeforeOperation<T = unknown>(
    collection: string,
    handler: BeforeOperationHandler<T>
  ): void;

  /**
   * @experimental Register a handler that runs inside a write's own
   * transaction: last, after the entry, its version and its outbox event are
   * written, and before the commit.
   *
   * What the handler writes through `context.db` commits or rolls back with
   * the entry, so a plugin can keep a row of its own exactly in step with the
   * entry it describes. Throwing aborts the write, with the error's own status
   * (a `NextlyError`'s; anything else answers 500), and nothing of it is kept.
   *
   * The transaction may be retried after a version conflict, and the handler
   * then runs again on the new attempt: only the attempt that commits keeps its
   * writes. So do nothing here a rollback cannot undo — no network call, no
   * email, no write through the pooled `ctx.db` — and keep it short, since the
   * entry's row stays locked while it runs. Work that should happen once,
   * after the commit, belongs in an `after*` hook.
   *
   * Runs for create, update and delete on collections, the bulk operations
   * included (once per entry), for publishing or withdrawing every language,
   * and for a Single's update and publish (as an `update`, registered under
   * `single:<slug>`); whether or not a write skips its hooks. In a batch
   * sharing one transaction, a handler that throws aborts the whole batch,
   * whatever `stopOnError` says.
   *
   * A write takes its set of handlers once, so one registered while a write is
   * under way first runs on the next write. The shared hook `context` it is
   * handed is a deeply frozen copy of plain data only (see
   * `InTransactionWrite.context`).
   *
   * In development, a handler that makes an outbound HTTP call is warned
   * about once: the call is not undone with a discarded attempt.
   *
   * @param collection - Collection slug, `single:<slug>`, or '*' for every one
   * @param handler - Called with the write and a database bound to its
   *   transaction
   *
   * @example
   * ```typescript
   * ctx.hooks.onInTransaction('orders', async ({ operation, id, db }) => {
   *   if (operation === 'create') await db.insert(orderLedger, { orderId: id });
   * });
   * ```
   */
  onInTransaction<T = Record<string, unknown>>(
    collection: string,
    handler: InTransactionHandler<T>
  ): void;

  /**
   * @experimental Unregister an in-transaction handler, the counterpart to
   * {@link onInTransaction}.
   *
   * @param collection - Collection slug or '*'
   * @param handler - The exact handler function to remove
   */
  offInTransaction<T = Record<string, unknown>>(
    collection: string,
    handler: InTransactionHandler<T>
  ): void;

  /**
   * @experimental Take part in deleting a collection: say what the delete
   * takes with it, and remove that in the delete's own transaction, so
   * nothing the plugin keeps is left naming a collection that no longer
   * exists.
   *
   * `impact` is asked for each collection the admin's delete dialog is about
   * to delete, before the confirm, and what it answers is listed under the
   * plugin's name. It must only read. `inTransaction` runs for each
   * collection deleted, inside the delete's transaction, before the
   * collection's field-group values, translations, table and registry row
   * are removed. Its `transaction` is a token for the `*InTransaction`
   * methods of `ctx.services.collections` and `ctx.services.ownCollections`,
   * refused once the handler settles. A handler that throws rolls the delete
   * back on every dialect: it runs before the delete's first table drop,
   * which on MySQL commits what ran before it.
   *
   * Asked of every collection deleted, the plugin's own among them: a handler
   * decides for itself which it holds anything for.
   *
   * @example
   * ```typescript
   * ctx.hooks.onCollectionDelete({
   *   impact: async slug => (await designsOf(slug)).map(design => ({
   *     label: design.title, kind: 'design',
   *   })),
   *   inTransaction: async ({ slug, transaction }) => {
   *     for (const design of await designsOf(slug, transaction)) {
   *       await ctx.services.collections.deleteEntryInTransaction(
   *         transaction, 'designs', design.id, {}
   *       );
   *     }
   *   },
   * });
   * ```
   */
  onCollectionDelete(handlers: CollectionDeleteHandlers): void;

  /**
   * @experimental Hear a Single being created: in the Schema Builder, by code
   * (`defineSingle`, synced in development or by `db:sync`), or by a migration
   * applied where plugins are set up. `inTransaction` runs once per Single created, inside the
   * transaction that writes its registration, with `transaction` as a token for
   * the `*InTransaction` methods of `ctx.services.collections`, refused once the
   * handler settles; a handler that throws rolls the change back. A Single a
   * migration file's own SQL registers does not call it, since no plugin code
   * runs inside a migration's statements: `single.created` tells of it. Core also
   * emits `single.created` after the commit.
   *
   * Told only in the process that makes the change, to the plugins set up
   * there. `nextly migrate` does not set plugins up, and a production boot
   * applies its migrations before it does, so a Single a migration creates
   * there reaches no plugin's hook or event; in development, migrations applied
   * at boot run after plugins' `setup` (though before their `onReady`).
   *
   * @example
   * ```typescript
   * ctx.hooks.onSingleCreate({
   *   inTransaction: async ({ slug, transaction }) => {
   *     await ctx.services.collections.createEntryInTransaction(
   *       transaction, 'single-notes', { single: slug }, {}
   *     );
   *   },
   * });
   * ```
   */
  onSingleCreate(handlers: SingleCreateHandlers): void;

  /**
   * @experimental Hear a Single being deleted, whichever way it goes: the
   * Schema Builder, the schema API, `db:sync` removing one no longer in code,
   * or a migration applied where plugins are set up. `inTransaction` runs once per Single
   * deleted, inside the transaction that removes its registration, as
   * {@link onSingleCreate}'s does. Core also emits `single.deleted` after the
   * commit. Not told by `nextly migrate`, as for {@link onSingleCreate}.
   */
  onSingleDelete(handlers: SingleDeleteHandlers): void;

  /**
   * @experimental Hear a Single being renamed: its label, its slug, or both,
   * each handed as `{ from, to }` (an unchanged one with `from` equal to `to`).
   * `inTransaction` runs once per rename, inside the transaction that writes
   * it, as {@link onSingleCreate}'s does. A label a migration file's own SQL
   * changes is told by `single.renamed` alone. Core also emits `single.renamed` after
   * the commit. Not told by `nextly migrate`, as for {@link onSingleCreate}.
   */
  onSingleRename(handlers: SingleRenameHandlers): void;

  /**
   * @experimental Hear the first time someone saves a Single's document: a
   * save, kept as a draft or not, or a publish or unpublish of its languages.
   * `inTransaction` runs inside the save's transaction, as
   * {@link onSingleCreate}'s does; a save tried again after a conflict runs it
   * again, and only the attempt that commits stays. Core also emits
   * `single.firstSaved`, once, after the commit.
   *
   * Reading a Single stores its defaults, and is not a save: it tells nothing,
   * and the first save after it is still told. A Single whose document an
   * earlier release stored, or a script wrote straight into the database, is
   * not told of, since nothing says whether it was saved before. Restoring a
   * backup tells nothing.
   */
  onSingleFirstSave(handlers: SingleFirstSaveHandlers): void;
}

/** @experimental What `ctx.hooks.onSingleCreate` takes. */
interface SingleCreateHandlers {
  /** Act on the new Single, in the transaction that registers it. */
  inTransaction?: (context: {
    slug: string;
    transaction: PluginCollectionTransaction;
  }) => Promise<void>;
}

/** @experimental What `ctx.hooks.onSingleDelete` takes. */
interface SingleDeleteHandlers {
  /** Act on the removed Single, in the transaction that removes it. */
  inTransaction?: (context: {
    slug: string;
    transaction: PluginCollectionTransaction;
  }) => Promise<void>;
}

/** @experimental What `ctx.hooks.onSingleFirstSave` takes. */
interface SingleFirstSaveHandlers {
  /** Act on the first save, in the transaction that makes it. */
  inTransaction?: (context: {
    slug: string;
    /** The document's id. */
    id: string;
    transaction: PluginCollectionTransaction;
  }) => Promise<void>;
}

/** @experimental What `ctx.hooks.onSingleRename` takes. */
interface SingleRenameHandlers {
  /** Act on the rename, in the transaction that writes it. */
  inTransaction?: (context: {
    slug: { from: string; to: string };
    label: { from: string; to: string };
    transaction: PluginCollectionTransaction;
  }) => Promise<void>;
}

/**
 * @experimental What `ctx.hooks.onCollectionDelete` takes: either part may be
 * left out.
 */
interface CollectionDeleteHandlers {
  /** What deleting `slug` takes with it, for the delete dialog. Reads only. */
  impact?: (slug: string) => Promise<readonly CollectionDeleteImpactItem[]>;
  /** Remove it, in the delete's transaction, before the collection goes. */
  inTransaction?: (context: {
    slug: string;
    transaction: PluginCollectionTransaction;
  }) => Promise<void>;
}

/**
 * @experimental What an in-transaction handler is handed: the write, and the
 * plugin's own database bound to the write's transaction.
 */
export interface InTransactionContext<T = Record<string, unknown>>
  extends InTransactionWrite<T> {
  /**
   * The plugin's `ctx.db`, every statement of which runs inside the write's
   * transaction and sees its uncommitted writes. It refuses once the handler
   * has settled, and has no `transaction` of its own: it is one already.
   */
  db: PluginTransaction;
  /**
   * The write's transaction as `ctx.services.collections`' in-transaction
   * methods take it (`createEntryInTransaction` and the rest): their writes
   * join the write's own. It refuses once the handler has settled.
   *
   * @experimental
   */
  transaction: PluginCollectionTransaction;
  /**
   * The same object for every handler call on one transaction, each entry of
   * a batch included, so state a plugin keeps by it (what it wrote, not yet
   * committed) carries from one call to the next. It reaches nothing itself.
   *
   * @experimental
   */
  transactionKey: object;
  /**
   * Read one stored value of a field type this plugin contributes, on the
   * write's transaction: what the write stored is seen, and every other
   * document as last committed.
   *
   * The read a field type's validator is handed (`PluginFieldWrite.readStored`),
   * with the same scope, for the same reason: a field type judging a value
   * against other stored values can judge it again here, on the value finally
   * stored. A type this plugin does not contribute is refused. Like `db`, it
   * refuses once the handler has settled.
   *
   * Collection writes that run in-transaction handlers read committed on every
   * dialect, so a handler that serializes its writes with a row lock reads what
   * committed before it took the lock. A Single's write, and a write inside a
   * transaction its caller opened, read at that transaction's isolation.
   */
  readStored(
    fieldType: string,
    target: PluginStoredValueTarget
  ): Promise<PluginStoredValue>;
  /**
   * Read one stored field of several entries of one collection, on the
   * write's transaction, by the rules of {@link readStored}: what it answers
   * for each id, keyed by id, in one query for the rows and one for their
   * working drafts. An id that names no stored entry is absent from the map.
   *
   * @experimental
   */
  readStoredOf(
    fieldType: string,
    target: PluginStoredValuesTarget
  ): Promise<ReadonlyMap<string, PluginStoredValue>>;
  /**
   * The paths of the written document's fields of a type this plugin
   * contributes, as its schema stands in this transaction: at the top level
   * and through named groups, as `readStored` names them (`hero.body`). A
   * repeater's rows and a field-group instance are not walked. A target that
   * names no language reads the app's default language: the write's own
   * language is not part of what this phase is handed.
   */
  fieldPaths(fieldType: string): Promise<readonly string[]>;
}

/**
 * @experimental A handler for `ctx.hooks.onInTransaction`. What it returns is
 * ignored; throwing aborts the write.
 */
export type InTransactionHandler<T = Record<string, unknown>> = (
  context: InTransactionContext<T>
) => void | Promise<void>;

/**
 * @experimental Typed filter registry exposed to plugins.
 * Register transforms on named seams, or define + apply your own seams.
 *
 * A point listed in `HookPointPayloads` is typed by its entry; any other
 * name by the type arguments, or by inference from the call. `N` comes last
 * so explicit `<V, C>` arguments mean what they did before it existed.
 */
export interface PluginFilterRegistry {
  /** Add a handler to a filter point, or to a decision point's chain. */
  add<V = unknown, C = unknown, N extends string = string>(
    name: HookPointNameOf<N, "filter" | "decision">,
    fn: Filter<HookPointValue<N, V>, HookPointContext<N, C>>
  ): void;
  remove<V = unknown, C = unknown, N extends string = string>(
    name: HookPointNameOf<N, "filter" | "decision">,
    fn: Filter<HookPointValue<N, V>, HookPointContext<N, C>>
  ): void;
  apply<V = unknown, C = unknown, N extends string = string>(
    name: HookPointNameOf<N, "filter">,
    value: HookPointValue<N, V>,
    context: HookPointContext<N, C>
  ): Promise<HookPointValue<N, V>>;
  /**
   * Run a VETO point, which fails closed.
   *
   * Filters are error-isolated, so a handler that vetoed by throwing would be
   * skipped and the chain would answer allow. A decision is a value instead: a
   * throwing handler denies, and a handler may only keep or downgrade the
   * verdict, so load order cannot decide access.
   */
  decide<C = unknown, N extends string = string>(
    name: HookPointNameOf<N, "decision">,
    initial: Decision,
    context?: HookPointContext<N, C>
  ): Promise<Decision>;
}

/**
 * @experimental Typed action registry exposed to plugins.
 * Register ordered, error-isolated side-effects on named seams, or run your own.
 *
 * Typed by `HookPointPayloads` as {@link PluginFilterRegistry} is.
 */
export interface PluginActionRegistry {
  add<P = unknown, C = unknown, N extends string = string>(
    name: HookPointNameOf<N, "action">,
    fn: Action<HookPointPayload<N, P>, HookPointContext<N, C>>
  ): void;
  remove<P = unknown, C = unknown, N extends string = string>(
    name: HookPointNameOf<N, "action">,
    fn: Action<HookPointPayload<N, P>, HookPointContext<N, C>>
  ): void;
  run<P = unknown, C = unknown, N extends string = string>(
    name: HookPointNameOf<N, "action">,
    payload: HookPointPayload<N, P>,
    context: HookPointContext<N, C>
  ): Promise<void>;
}
