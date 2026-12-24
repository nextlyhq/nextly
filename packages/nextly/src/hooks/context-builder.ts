/**
 * Database Lifecycle Hooks System - Context Builder
 *
 * Utility functions for building HookContext objects from request data.
 * Provides a clean API for creating contexts with all necessary metadata.
 *
 * @module hooks/context-builder
 * @since 1.0.0
 */

import type { Nextly } from "../direct-api/nextly";

import type { HookContext, HookHttpFacts } from "./types";

/**
 * Options for building a hook context
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic default requires `any` for type-erased hook registry
export interface BuildContextOptions<T = any> {
  /**
   * Collection name (e.g., "posts", "users")
   */
  collection: string;

  /**
   * Operation type
   */
  operation: "create" | "read" | "update" | "delete";

  /**
   * Data being operated on
   */
  data?: T;

  /**
   * Original data before changes (for update operations)
   */
  originalData?: T;

  /** See {@link HookContext.storedStatus}. */
  storedStatus?: string | null;

  /** See {@link HookContext.copiedFrom}: the core's own, never a caller's. */
  copiedFrom?: HookContext["copiedFrom"];

  /**
   * User ID performing the operation (if authenticated)
   */
  userId?: string;

  /**
   * Additional user data
   */
  user?: {
    id: string;
    email?: string;
    [key: string]: unknown;
  };

  /**
   * Shared context for passing data between hooks
   * If not provided, an empty object is created
   */
  context?: Record<string, unknown>;

  /**
   * Request metadata and API access (headers, query params, nextly instance)
   */
  req?: {
    headers?: Record<string, string>;
    query?: Record<string, unknown>;
    nextly?: Nextly;
    /**
     * What the core resolved about the HTTP request behind this operation, or
     * absent when none produced it. See {@link HookContext.req}.
     */
    http?: HookHttpFacts;
  };

  /**
   * Transaction-bound Drizzle executor forwarded onto the context, so hooks that
   * read the database run on the caller's transaction connection instead of the
   * pool (see {@link HookContext.executor}). Omitted outside a transaction.
   */
  executor?: unknown;

  /** Holds an effect until the write is durable; see {@link HookContext.afterCommit}. */
  afterCommit?: (effect: () => unknown) => Promise<void>;
}

/**
 * Build a HookContext object from options
 *
 * Creates a standardized context object for hook execution.
 * Handles user extraction and context initialization.
 *
 * @template T - Type of the data being operated on
 * @param options - Context building options
 * @returns Complete HookContext object
 *
 * @example
 * ```typescript
 * // Simple context for create operation
 * const context = buildContext({
 *   collection: 'posts',
 *   operation: 'create',
 *   data: { title: 'My Post', content: '...' }
 * });
 *
 * // Context with user authentication
 * const context = buildContext({
 *   collection: 'posts',
 *   operation: 'update',
 *   data: updatedPost,
 *   originalData: existingPost,
 *   userId: 'user-123'
 * });
 *
 * // Context with full user object
 * const context = buildContext({
 *   collection: 'users',
 *   operation: 'create',
 *   data: newUser,
 *   user: { id: 'admin-1', email: 'admin@example.com', role: 'admin' }
 * });
 *
 * // Context with shared data
 * const sharedContext = { requestId: 'req-123', startTime: Date.now() };
 * const context = buildContext({
 *   collection: 'posts',
 *   operation: 'create',
 *   data: newPost,
 *   context: sharedContext
 * });
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic default requires `any` for type-erased hook registry
export function buildContext<T = any>(
  options: BuildContextOptions<T>
): HookContext<T> {
  // Build user object from userId or provided user
  let user: HookContext["user"] | undefined;

  if (options.user) {
    user = options.user;
  } else if (options.userId) {
    user = { id: options.userId };
  }

  // Ensure context object exists (for sharing data between hooks)
  const context = options.context ?? {};

  return {
    collection: options.collection,
    operation: options.operation,
    data: options.data,
    originalData: options.originalData,
    ...(options.storedStatus === undefined
      ? {}
      : { storedStatus: options.storedStatus }),
    // Only where a create copies a stored entry, so every other context reads
    // exactly as before.
    ...(options.copiedFrom === undefined
      ? {}
      : { copiedFrom: options.copiedFrom }),
    user,
    context,
    req: options.req,
    executor: options.executor,
    afterCommit: options.afterCommit,
  };
}

/**
 * Merge additional data into an existing context
 *
 * Creates a new context with updated data while preserving
 * all other properties (user, context, req).
 *
 * Useful when passing modified data from one hook to another.
 *
 * @template T - Type of the data
 * @param baseContext - Existing context to merge into
 * @param newData - New data to merge
 * @returns New context with merged data
 *
 * @example
 * ```typescript
 * const originalContext = buildContext({
 *   collection: 'posts',
 *   operation: 'create',
 *   data: { title: 'My Post' }
 * });
 *
 * // Hook adds slug field
 * const modifiedData = { ...originalContext.data, slug: 'my-post' };
 * const newContext = mergeContext(originalContext, modifiedData);
 *
 * // newContext.data === { title: 'My Post', slug: 'my-post' }
 * // All other fields (user, context, req) are preserved
 * ```
 */
export function mergeContext<T>(
  baseContext: HookContext<T>,
  newData: T
): HookContext<T> {
  return {
    ...baseContext,
    data: newData,
  };
}

/**
 * Clone a context object
 *
 * Creates a deep copy of the context to prevent mutations
 * from affecting the original.
 *
 * @template T - Type of the data
 * @param context - Context to clone
 * @returns Cloned context
 *
 * @example
 * ```typescript
 * const original = buildContext({ ... });
 * const copy = cloneContext(original);
 *
 * // Modifications to copy don't affect original
 * copy.context.modified = true;
 * console.log(original.context.modified); // undefined
 * ```
 */
export function cloneContext<T>(context: HookContext<T>): HookContext<T> {
  return {
    collection: context.collection,
    operation: context.operation,
    data: context.data,
    originalData: context.originalData,
    ...(context.storedStatus === undefined
      ? {}
      : { storedStatus: context.storedStatus }),
    // Frozen where the core set it, so shared rather than copied.
    ...(context.copiedFrom === undefined
      ? {}
      : { copiedFrom: context.copiedFrom }),
    user: context.user ? { ...context.user } : undefined,
    context: { ...context.context },
    req: context.req
      ? {
          headers: context.req.headers ? { ...context.req.headers } : undefined,
          query: context.req.query ? { ...context.req.query } : undefined,
          nextly: context.req.nextly, // Preserve singleton reference (not cloned)
          // Shared rather than cloned, because the resolver freezes it: every
          // hook reads one immutable answer, so no hook can rewrite the client
          // address a later hook is judged against.
          http: context.req.http,
        }
      : undefined,
    // Shared, not rebuilt: it holds an effect for the write this context
    // belongs to, and a clone handed on without it would leave its receiver
    // no way to wait for that write, so it would act at once.
    afterCommit: context.afterCommit,
  };
}
