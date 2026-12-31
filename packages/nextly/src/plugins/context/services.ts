/**
 * The core services a plugin context offers, by name, and the plugin's
 * views of the email and versions services.
 */

import type {
  readSubjectEvents,
  SubjectEventsQuery,
} from "../../api/subject-events";
import type { ContentEventSubject } from "../../domains/content-events/record";
import type { ForgetSendsInput } from "../../domains/email/plugin-send-forgetting";
import type { QueuedEmailChange } from "../../domains/email/queued-send-changes";
import type { EmailService } from "../../services/email/email-service";
import type { PluginTransaction } from "../database/plugin-database";
import type {
  PluginVersionReads,
  PluginVersionWrites,
} from "../plugin-versions";
import type { PluginCollectionTransaction, ServiceOpts } from "../service-opts";

/**
 * PluginContext - Type-safe context for plugin service access.
 *
 * Plugins receive this context during initialization, providing
 * access to all Nextly services and infrastructure.
 *
 * The context provides:
 * - `services`: Core business logic services (collections, users, media, email)
 * - `db`: Typed, owner-checked access to the plugin's tables, with Drizzle's
 *   fluent builder as the `db.raw` escape hatch
 * - `logger`: Diagnostics logger
 * - `events`: Post-commit, observe-only event bus
 * - `self` / `nextlyVersion`: Resolved own-entity names + core version
 * - `config`: Read-only configuration
 * - `hooks`: Hook registration for lifecycle events
 *
 * @example
 * ```typescript
 * import { definePlugin, NextlyError } from '@nextlyhq/plugin-sdk';
 *
 * export const myPlugin = definePlugin({
 *   name: 'my-plugin',
 *   version: '1.0.0',
 *
 *   async init(nextly) {
 *     // Access services with full TypeScript autocomplete
 *     const { collections, users, media } = nextly.services;
 *
 *     // Register hooks
 *     nextly.hooks.on('beforeCreate', 'posts', async (context) => {
 *       // Validate that author exists, read as the plugin itself: a call
 *       // naming nobody is a signed-out visitor's, and is refused.
 *       const author = await users.findById(context.data.authorId, {
 *         as: 'system',
 *       });
 *       if (!author) {
 *         // A NextlyError, not a plain one: a plain Error reads as a crash and
 *         // its message is replaced before the caller sees it.
 *         throw NextlyError.validation({
 *           errors: [
 *             { path: 'authorId', code: 'NOT_FOUND', message: 'Author not found.' },
 *           ],
 *         });
 *       }
 *       return context.data;
 *     });
 *
 *     // Use infrastructure
 *     nextly.logger.info('MyPlugin initialized');
 *   }
 * });
 * ```
 */
/**
 * The methods of each core service a plugin receives at `ctx.services`. A
 * service instance carries the adapter and Drizzle handle its methods run on,
 * so a plugin is handed a facade of these methods (`methodFacade`) and
 * nothing else.
 */
export const PLUGIN_EMAIL_METHODS = [
  "send",
  "sendWithTemplate",
  "queue",
  "queueWithTemplate",
  "sendPasswordResetEmail",
  "sendEmailVerificationEmail",
  "sendWelcomeEmail",
  "isConfigured",
  "canSendTemplate",
] as const satisfies readonly (keyof EmailService)[];

/** @experimental `ctx.services.email`. */
export type PluginEmailService = Pick<
  EmailService,
  (typeof PLUGIN_EMAIL_METHODS)[number] | "readQueued" | "recipientDigest"
> & {
  /**
   * @experimental Forget email this plugin sent about something it has
   * deleted: cancel the queued emails among `queuedIds` that are still
   * waiting or could be retried, clear the message and recipients of every
   * one of them, and erase the delivery records of the sends that carried
   * `idempotencyKeys`. Only this plugin's own: another caller's ids and keys
   * name nothing. Pass `tx`, the handle a `ctx.db.transaction` callback or an
   * in-transaction handler received, to commit with your own deletion;
   * without one it runs in a transaction of its own, and is refused inside
   * an open one.
   */
  forgetSends(
    input: ForgetSendsInput,
    options?: { tx?: PluginTransaction }
  ): Promise<void>;
  /**
   * @experimental Be told of each change of this plugin's own queued emails,
   * inside the transaction that makes it: an attempt starting (`sending`), a
   * failure a retry can help (`retrying`), `sent`, `failed`, or `cancelled`
   * with why. Each lists every final recipient after `email.beforeSend`
   * filters, with its line, what became of it, a masked hint and this
   * plugin's `recipientDigest` of it; no address. What the handler writes
   * through `db` or the collection services' in-transaction methods with
   * `transaction` commits or rolls back with the change, and a handler that
   * throws undoes it, so the attempt is tried again: write as an upsert.
   * Not told of an erasure, which a plugin reads with `readQueued`.
   * Returns the undo; teardown also withdraws it.
   */
  onQueuedEmailChange(handler: QueuedEmailChangeHandler): () => void;
};

/**
 * @experimental What `ctx.services.email.onQueuedEmailChange` hands its
 * handler: the change, and this plugin's database and collection token
 * bound to the change's transaction.
 */
export type QueuedEmailChangeHandler = (
  change: QueuedEmailChange,
  context: { db: PluginTransaction; transaction: PluginCollectionTransaction }
) => void | Promise<void>;

/** `ctx.services.versions`. */
export type PluginVersionsService = PluginVersionReads &
  PluginVersionWrites & {
    /**
     * A subject's content events (a document's or a release's),
     * filtered by kind and part, newest first, as `{ items, meta }`; the next
     * page passes the last item's id as `before`. Checked: as the user `opts`
     * names (`as: "user"`), judged as REST judges them, or as a visitor when it
     * names nobody; `as: "system"` runs as the system.
     */
    listEvents(
      subject: ContentEventSubject,
      query?: SubjectEventsQuery,
      opts?: ServiceOpts
    ): ReturnType<typeof readSubjectEvents>;
  };

/**
 * Create a PluginContext from the DI container.
 *
 * This factory function creates a PluginContext by retrieving
 * services from the container. It should be called after
 * `registerServices()` has been invoked.
 *
 * The config is frozen to prevent accidental modification.
 *
 * @param getServiceFn - Function to get services from container
 * @param hookRegistry - Hook registry for plugin hook registration
 * @returns Fully initialized PluginContext
 *
 * @example
 * ```typescript
 * import { getService, getHookRegistry } from 'nextly';
 *
 * // Create context for plugin initialization
 * const context = createPluginContext(getService, getHookRegistry());
 *
 * // Initialize plugins
 * for (const plugin of plugins) {
 *   await plugin.init?.(context);
 * }
 * ```
 *
 * @internal Core wiring, not an entry point for plugin authors. The DI
 * container and the auth deps bridge build a context; a plugin receives one.
 * It is absent from `@nextlyhq/plugin-sdk` and from that package's
 * STABILITY.md for that reason.
 *
 * `getServiceFn` is typed from {@link PLUGIN_SERVICE_NAMES}, so a resolver must
 * answer every name in that list.
 */
/**
 * Every service name `createPluginContext` may ask its resolver for.
 *
 * Declared once and consumed by both the context and its resolver, so the two
 * cannot disagree about what may be asked for. A resolver missing a name here
 * fails to compile; without the shared list it would instead throw
 * `Unknown service` at runtime, and nothing earlier would catch it — the
 * resolver reaches `createPluginContext` through a cast, so the compiler cannot
 * check it, and `ctx.services` members are getters, so enumerating the object
 * reports a name without ever invoking it.
 */
export const PLUGIN_SERVICE_NAMES = [
  "collectionService",
  "userService",
  "mediaService",
  "emailService",
  "versionsService",
  "singleRegistryService",
  // The Singles read a plugin's own-Single read goes through
  // (`ownCollections.getSingleInTransaction`), resolved on first use.
  "singleEntryService",
  // The registries a host read judges a collection's, a Single's and a
  // component's fields from (`ownCollections.*Host*InTransaction`).
  "collectionRegistryService",
  "fieldGroupRegistryService",
  "db",
  "relations",
  "dialect",
  "logger",
  "config",
  "adapter",
  // The registration's job registry and the database its runner uses, so a
  // plugin's `runSweepNow` runs against the instance that built its context,
  // never whichever one the process container holds at the time.
  "jobRegistry",
  "jobsDatabase",
  // The registration's run record, so a plugin's `ctx.services.runs` starts,
  // reads and steers runs on the instance that built its context.
  "dataRuns",
  // And its run kinds, the record of which plugin declared each kind.
  "dataRunKinds",
  // The registration's fast webhook drain, or `null` where webhooks are not
  // registered, so a plugin's committed event is offered to the drain of the
  // instance that recorded it.
  "webhookFastDrainScheduler",
  // `nextly_meta`, where each plugin's sealed digest key is kept
  // (`ctx.security.digests`).
  "metaService",
] as const;

/** One of the names a plugin-context resolver must answer. */
export type PluginServiceName = (typeof PLUGIN_SERVICE_NAMES)[number];
