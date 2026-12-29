/**
 * CollectionHookService — Hook context building for collection entry operations.
 *
 * Extracted from CollectionEntryService (6,490-line god file) as a leaf dependency
 * with no deps on other new split services.
 *
 * Responsibilities:
 * - Build HookContext for code-registered hooks
 * - Build PrebuiltHookContext for UI-configured stored hooks
 * - Resolve Nextly Direct API instance for hook contexts
 * - Extract stored hook configurations from collection metadata
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  buildContext,
  type BuildContextOptions,
} from "@nextly/hooks/context-builder";
import type { HookRegistry } from "@nextly/hooks/hook-registry";
import type { PrebuiltHookContext } from "@nextly/hooks/prebuilt";
import type { ResolvedRequestFacts } from "@nextly/hooks/request-facts";
import { StoredHookExecutor } from "@nextly/hooks/stored-hook-executor";
import type { HookContext } from "@nextly/hooks/types";
import type { StoredHookConfig } from "@nextly/schemas/dynamic-collections/types";

import { container } from "../../../di/container";
import type { Nextly as NextlyDirectAPI } from "../../../direct-api/nextly";
import { afterCommit } from "../../../shared/lib/run-adapter-transaction";

import type { UserContext } from "./collection-types";

/**
 * Parameters for querying field uniqueness in the database.
 * Used by stored hooks to validate field uniqueness constraints.
 */
export interface QueryDatabaseParams {
  collection: string;
  field: string;
  value: unknown;
  caseInsensitive?: boolean;
  excludeId?: string;
  // Transaction-bound executor so a stored hook's uniqueness read (the built-in
  // unique-validation hook) runs on the caller's transaction connection instead
  // of the pool when the write is inside a transaction; defaults to the pool.
  executor?: unknown;
  /**
   * The language the write stores, which a value kept per language is unique
   * within; `null` where the write names none (it stores the default). Set by
   * the context the hook is handed, never by the hook.
   */
  locale: string | null;
}

/**
 * Fold a `beforeChange` handler's return value into the document being written.
 *
 * A handler that returns nothing has mutated `data` in place and there is
 * nothing to fold. One that returns its own object owns what is in it, so keys
 * it left out are removed rather than merged back -- otherwise a handler could
 * never drop a field, which is the contract the pre-validation phase already
 * has. `undefined` values are treated the same way as an absent key by the
 * write paths, so they are carried through as given.
 */
function applyBeforeChangeResult(
  data: Record<string, unknown>,
  returned: unknown
): void {
  if (!returned || typeof returned !== "object" || returned === data) return;
  const replacement = returned as Record<string, unknown>;
  for (const key of Object.keys(data)) {
    if (!(key in replacement)) delete data[key];
  }
  Object.assign(data, replacement);
}

export class CollectionHookService {
  readonly storedHookExecutor: StoredHookExecutor;

  constructor(readonly hookRegistry: HookRegistry) {
    this.storedHookExecutor = new StoredHookExecutor();
  }

  /**
   * Resolve the Nextly Direct API instance for hook contexts.
   *
   * Returns the Nextly instance from the DI container if available,
   * or undefined if not yet initialized.
   */
  resolveNextlyForHooks(): unknown {
    if (container.has("nextlyDirectAPI")) {
      try {
        return container.get("nextlyDirectAPI");
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * Build a HookContext with the Nextly Direct API instance attached to `req.nextly`.
   *
   * Wrapper around `buildContext()` that automatically injects the Nextly
   * instance into the `req` property of the hook context.
   *
   * `req` is required, not optional, and that is the whole mechanism. Every
   * write and read path builds its contexts here, so a path that has a request
   * and forgets to say so cannot compile, and a path that genuinely has none
   * says that once, deliberately. The alternative -- optional, populated at the
   * sites someone remembered -- is a hook told there was no visitor because the
   * operation it ran under was never taught to mention one.
   */
  buildHookContext<T>(
    options: BuildContextOptions<T> & { req: ResolvedRequestFacts }
  ): HookContext<T> {
    return buildContext({
      ...options,
      afterCommit: effect => this.afterWriteCommits(effect),
      req: {
        ...options.req,
        nextly: this.resolveNextlyForHooks() as NextlyDirectAPI | undefined,
      },
    });
  }

  /**
   * Hold `effect` until the write a hook belongs to is durable, through the
   * adapter's own `afterCommit`: held until the outermost transaction the
   * calling flow is inside commits, dropped on its rollback, and run at once
   * outside any transaction. The adapter answers from the flow's transaction
   * frame, so an after-hook run inline inside a caller's transaction waits
   * for that transaction, and one run after a write's own commit runs now.
   *
   * Without an adapter registered (a hook test with no database) there is no
   * transaction to wait for, so `effect` runs at once.
   */
  private afterWriteCommits(effect: () => unknown): Promise<void> {
    const adapter = container.has("adapter")
      ? container.get<DrizzleAdapter>("adapter")
      : undefined;
    if (!adapter)
      return Promise.resolve()
        .then(effect)
        .then(() => undefined);
    return afterCommit(adapter, effect);
  }

  /**
   * Build a PrebuiltHookContext from HookContext components.
   *
   * PrebuiltHookContext extends HookContext with explicit operation type
   * and database query function for uniqueness validation.
   *
   * @param queryDatabase - Function to check field uniqueness (injected by caller)
   */
  buildPrebuiltHookContext(options: {
    collection: string;
    operation: "create" | "read" | "update" | "delete";
    data: unknown;
    queryDatabase: (params: QueryDatabaseParams) => Promise<boolean>;
    /** See {@link CollectionHookService.buildHookContext} for why this is required. */
    req: ResolvedRequestFacts;
    user?: UserContext;
    sharedContext?: Record<string, unknown>;
    /**
     * Transaction-bound executor forwarded onto the context when the hook runs
     * inside a caller-owned transaction, so DB-reading hooks stay on the
     * transaction's connection (see HookContext.executor). Omitted otherwise.
     */
    executor?: unknown;
    /**
     * The language the write stores, `null` where it names none: a stored
     * uniqueness hook judges a value kept per language there. Required, so no
     * write path can leave its uniqueness checks in the wrong language.
     */
    locale: string | null;
    /**
     * The entry the write changes, `null` for a create: a stored uniqueness
     * hook leaves it out, so an update keeping its own value is not its own
     * duplicate. Required for the same reason as `locale`.
     */
    entryId: string | null;
  }): PrebuiltHookContext {
    const { collection, operation, data, queryDatabase, user, executor } =
      options;
    const sharedContext = options.sharedContext ?? {};
    return {
      collection,
      operation,
      data,
      user: user ? { id: user.id, email: user.email } : undefined,
      context: sharedContext,
      executor,
      afterCommit: effect => this.afterWriteCommits(effect),
      req: {
        ...options.req,
        nextly: this.resolveNextlyForHooks() as NextlyDirectAPI | undefined,
      },
      queryDatabase: async params => {
        return queryDatabase({
          collection: params.collection,
          field: params.field,
          value: params.value,
          caseInsensitive: params.caseInsensitive || false,
          // The hook's own exclusion, else the entry this write changes.
          excludeId: params.excludeId ?? options.entryId ?? undefined,
          // Forward the context's transaction executor so the uniqueness read
          // stays on the caller's transaction connection inside a transaction.
          executor,
          // In the language the write stores, never one the hook names.
          locale: options.locale,
        });
      },
    };
  }

  /**
   * Run the `beforeChange` phase over the data a write is about to persist.
   *
   * Called from every write path immediately before that path's field-level
   * `beforeChange` hooks, which is the point the validation gate has just been
   * passed. Collection-level handlers run first, then stored ones -- the same
   * order the pre-validation phase uses, so the two read alike.
   *
   * The result is applied ONTO `data` rather than returned. A handler returning
   * its own object still replaces the document -- keys it dropped are dropped --
   * but the object identity is preserved, because every caller has already
   * handed this object to slug generation, write access and validation, and
   * some hold it in a closure. Reassigning at six call sites is where that goes
   * wrong quietly.
   */
  async runBeforeChange(options: {
    collection: string;
    operation: "create" | "update";
    data: Record<string, unknown>;
    storedHooks: StoredHookConfig[];
    queryDatabase: (params: QueryDatabaseParams) => Promise<boolean>;
    user?: UserContext;
    sharedContext?: Record<string, unknown>;
    /**
     * What the core resolved about the request behind this write, handed to
     * both the code and the stored context. This phase is the seam a
     * request-scoped rule attaches to, so it is the one that most needs to be
     * able to say whether there was a request.
     */
    req: ResolvedRequestFacts;
    /**
     * The stored row an update is changing. Carried because a handler comparing
     * old against new is the ordinary use of the phase, and the context this
     * builds is the only place it can come from.
     */
    originalData?: Record<string, unknown>;
    /** `HookContext.storedStatus`, given to the code hooks. */
    storedStatus?: string | null;
    /** The language the write stores, `null` where it names none; see `buildPrebuiltHookContext`. */
    locale: string | null;
    /** The entry the write changes, `null` for a create; see `buildPrebuiltHookContext`. */
    entryId: string | null;
    /** `HookContext.copiedFrom`, given to the code hooks of a create that copies. */
    copiedFrom?: HookContext["copiedFrom"];
    executor?: unknown;
  }): Promise<void> {
    const { collection, operation, data, storedHooks } = options;
    const sharedContext = options.sharedContext ?? {};

    const fromCode = await this.hookRegistry.execute(
      "beforeChange",
      this.buildHookContext({
        collection,
        operation,
        data,
        originalData: options.originalData,
        ...(options.storedStatus === undefined
          ? {}
          : { storedStatus: options.storedStatus }),
        ...(options.copiedFrom === undefined
          ? {}
          : { copiedFrom: options.copiedFrom }),
        user: options.user,
        context: sharedContext,
        req: options.req,
        // Forwarded to the code-hook context as well as the stored one below:
        // a handler doing the documented transaction-bound read through
        // `context.executor` would otherwise fall back to the pool while the
        // caller's transaction still holds its connection.
        executor: options.executor,
      })
    );
    applyBeforeChangeResult(data, fromCode);

    const fromStored = await this.storedHookExecutor.execute(
      "beforeChange",
      storedHooks,
      this.buildPrebuiltHookContext({
        collection,
        operation,
        data,
        queryDatabase: options.queryDatabase,
        user: options.user,
        sharedContext,
        executor: options.executor,
        req: options.req,
        locale: options.locale,
        entryId: options.entryId,
      })
    );
    applyBeforeChangeResult(data, fromStored.data);
  }

  /**
   * Extract stored hooks from a collection record.
   *
   * Stored hooks are configured via the Admin UI and stored in the
   * `hooks` JSONB column. Returns empty array if no hooks are configured.
   */
  getStoredHooks(collection: Record<string, unknown>): StoredHookConfig[] {
    // Try direct property first (new format from unified schema)
    if (Array.isArray(collection.hooks)) {
      return collection.hooks as StoredHookConfig[];
    }

    // Fall back to schemaDefinition (legacy format)
    const schemaDef = collection.schemaDefinition as
      | Record<string, unknown>
      | undefined;
    if (Array.isArray(schemaDef?.hooks)) {
      return schemaDef.hooks as StoredHookConfig[];
    }

    return [];
  }
}
