/**
 * `PluginContext`: everything a plugin's `ctx` holds.
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { PluginAuthApi } from "../../auth/plugin-auth-api";
import type {
  RegistrationMode,
  StartPurpose,
} from "../../di/registration-mode";
import type { PluginNotifyApi } from "../../domains/email/plugin-super-admin-email";
import type { PluginLimiter } from "../../domains/limits/plugin-limiter";
import type { PluginWebhooksApi } from "../../domains/webhooks/plugin-record";
import type { Logger } from "../../services/shared";
import type { PluginDatabase } from "../database/plugin-database";
import type { PluginJobsNamespace } from "../jobs/plugin-jobs";
import type { PluginCacheApi } from "../plugin-cache";
import type { PluginConfig } from "../plugin-config-view";
import type { PluginFilesApi } from "../plugin-files";
import type { PluginMediaService } from "../plugin-media";
import type { PluginNoticesApi } from "../plugin-notices";
import type { PluginPublicAddresses } from "../plugin-public-addresses";
import type { PluginSinglesService } from "../plugin-singles";
import type { PluginUserService } from "../plugin-users";
import type { PluginWorkflowsService } from "../plugin-workflows";
import type { PluginPrincipalsApi } from "../principals/types";
import type { PluginPublicDocuments } from "../runtime/public-document";
import type { PluginSelf } from "../self";
import type {
  PluginCollectionService,
  PluginOwnCollectionReads,
} from "../service-opts";

import type { PluginRawDatabase } from "./database";
import type { PluginDurableEvents, PluginEvents } from "./events";
import type {
  PluginActionRegistry,
  PluginFilterRegistry,
  PluginHookRegistry,
} from "./hooks";
import type { PluginAuditApi, PluginSecurityApi } from "./security";
import type { PluginEmailService, PluginVersionsService } from "./services";
import type { PluginSettingsApi } from "./settings";
import type { PluginSiteView } from "./site-view";

// ============================================================
// Plugin Context Interface
// ============================================================

export interface PluginContext {
  /**
   * @public Core services with full TypeScript autocomplete — the managed,
   * secure-by-default data path. Prefer this over `ctx.db`.
   *
   * Provides access to the unified service layer for:
   * - Collections: CRUD operations on dynamic collections
   * - Users: User management and authentication
   * - Media: File upload and management
   */
  services: {
    /**
     * Collection service for CRUD on dynamic collections. Access methods accept
     * `ServiceOpts` (`as`/`user`): checked by default, as the user named or a
     * visitor when none is; `as: "system"` runs as the system.
     */
    collections: PluginCollectionService;
    /**
     * @experimental Reads of the collections THIS plugin declared, shaped by no
     * configured read hook or list-query filter, as the system. Never return
     * the result to a person: a site's read hooks may be what keeps one
     * tenant's rows from another.
     *
     * The `*InTransaction` reads run on a transaction the plugin holds (the
     * token `collections.withTransaction` hands its work, or an
     * in-transaction handler's `transaction`), and `getSingleInTransaction`
     * reads a Single this plugin declared the same way.
     */
    ownCollections: PluginOwnCollectionReads;
    /**
     * User service for user management.
     *
     * A plugin may create and update accounts, but not decide who administers
     * the site: a create on an install with no account yet, and a create or
     * update giving a role that reaches `super-admin` (directly or by
     * inheritance), and an update to the password, email, activation,
     * verification or roles of an account that reaches it, or its deletion,
     * are refused with `NextlyError` code `FORBIDDEN`. So is an update that
     * would leave an account active, verified and without a password, or move
     * such an account to another address: core makes that account for an
     * externally verified identity, only when an app's login plugin hands it
     * a sign-in. A create cannot make one, since it requires a password and,
     * once an account exists, refuses its absence with `VALIDATION_ERROR`. An
     * address a plugin vouches for is recorded as verified by `"plugin"`.
     */
    users: PluginUserService;
    /** Media service for file operations */
    media: PluginMediaService;
    /** Email service for sending emails via templates and providers */
    email: PluginEmailService;
    /**
     * Read-only content version history (list/get), and a
     * subject's content events (`listEvents`). Restore and diff arrive in
     * later stages.
     */
    versions: PluginVersionsService;
    /**
     * @experimental Review state for the person or API key the plugin acts
     * for: a document's review state, what waits for them and a workflow's
     * definition, and a submit for review, judged as the REST routes judge
     * that caller. Never as the plugin itself, and no step but a submit.
     */
    workflows: PluginWorkflowsService;
    /**
     * @experimental Read-only registry access to the app's Singles: which are
     * declared, and what fields they have.
     *
     * The counterpart to `collections` for the other kind of content. Without
     * it a plugin can enumerate collections and is simply blind to Singles, so
     * anything that sweeps the app's documents silently covers half of it —
     * which is how a usage index reports a class as unreferenced while a
     * homepage still renders it.
     *
     * Addressed by SLUG, because a Single's row may not exist until something
     * writes to it. Listing creates nothing; see `plugin-singles`.
     */
    singles: PluginSinglesService;
    /**
     * @experimental Queue background work — `ctx.services.jobs.queue({...})` —
     * and run one of the plugin's own sweeps now, `runSweepNow(slug)`.
     *
     * Declaring a job type is `defineJob` in `contributes.jobs`; this is how a
     * plugin asks for one of them to happen.
     */
    jobs: PluginJobsNamespace;
    /**
     * @experimental Services contributed by plugins, keyed by plugin name
     * then service name. Lazily resolved (instantiated on first access). Runtime
     * type is `unknown` — cast to your service's type, or export it from the
     * providing plugin.
     */
    plugins: Record<string, Record<string, unknown>>;
  };

  /**
   * @experimental Typed, owner-checked access to the tables this plugin
   * declared (`contributes.schema`), its dependencies' tables, and the columns
   * it contributed to other tables (`db.contributed`). The same on every
   * dialect; `db.transaction` makes several writes atomic.
   *
   * `db.raw` is the handle this property used to be: Drizzle's fluent builder
   * (`select`, `insert`, `update`, `delete`) and a `transaction`, with no
   * ownership check and no portability guarantee. Unmanaged either way: both
   * bypass validation, hooks, access control and events, so prefer
   * `services` for content. `db.raw` has no `execute` or `run` unless the
   * plugin declares `capabilities.db.rawSql` AND the app lists it in
   * `db.rawSqlPlugins`; then it is the live Drizzle instance. That is a
   * reviewed grant, not a sandbox: plugins run as trusted code.
   */
  db: PluginDatabase & { raw: PluginRawDatabase };

  /**
   * @experimental Which database this installation runs on.
   *
   * Exposed because a plugin cannot always be dialect-blind and had no way to
   * ask. `isUniqueViolation(dialect, error)` is the case that forced it: the
   * classification falls back to matching driver MESSAGES for MySQL and
   * SQLite, so it needs to be told which dialect produced the error, and a
   * helper guessing across all three would read a MySQL phrase in a
   * PostgreSQL message as a duplicate key.
   */
  dialect: SupportedDialect;

  /** @experimental Logger for plugin diagnostics. */
  logger: Logger;

  /**
   * @experimental The site this plugin runs in: its environment, whether it is
   * held and its production addresses, to read and never to set. A plugin
   * with outgoing side effects of its own (search pings, a newsletter) holds
   * them outside `production` and while the site is held; email sent through
   * core's email service follows core's rules without the plugin asking.
   */
  site: PluginSiteView;

  /**
   * @public Post-commit, observe-only, best-effort event bus.
   * Use a hook to modify/abort; use an event to react/notify.
   *
   * `emit` delivers once the work that emitted it commits: with `{ tx }`,
   * when that plugin transaction commits; inside a transaction the calling
   * flow holds, when its outermost transaction commits; outside any
   * transaction, at once. Never for work that rolled back, nor for an
   * attempt that was retried.
   */
  events: PluginEvents & PluginDurableEvents;

  /**
   * @experimental Running Nextly core version, for feature-detection.
   * e.g. "0.0.2-alpha.21".
   */
  nextlyVersion: string;

  /**
   * @experimental How this start began (`RegistrationMode`): `plan-only` for a dry run, which
   * must change nothing, so a plugin's `init` can skip writes of its own; `full` otherwise. Read
   * only. Left out by a context made outside a start.
   */
  readonly startMode?: RegistrationMode;

  /**
   * @experimental What this start began for (`StartPurpose`): `serve` to answer requests,
   * `build` inside `next build`, `plugin-hooks` inside a command that boots the site only to run
   * plugin hooks and tears it down once they return. A plugin leaves out background work only a
   * serving start can finish. Read only. Taken as the context is made: one made outside a
   * start reads the purpose the last start published, `serve` before any has.
   */
  readonly startPurpose?: StartPurpose;

  /**
   * @experimental Resolved names for this plugin's own entities. Read
   * `ctx.self.collections[...]` instead of hardcoding slugs so the P2 remap can
   * rename them transparently. Identity-resolved.
   */
  self: PluginSelf;

  /**
   * @experimental Read-only application configuration: the plain values in
   * the service configuration, and none of its live handles. See
   * `PluginConfig` for what is included. Frozen.
   */
  config: PluginConfig;

  /**
   * @experimental Hook registration for lifecycle events. Allows plugins to
   * register hooks that run before/after database operations on collections.
   * No first-party plugin registers via `ctx.hooks` yet (see STABILITY.md).
   */
  hooks: PluginHookRegistry;
  /**
   * @experimental Take part in keeping every public address to one page:
   * answer from this plugin's record who holds an address, and be told what
   * each document holds after a save.
   */
  publicAddresses: PluginPublicAddresses;

  /** @experimental Typed filter registry. Transform values at named seams. */
  filters: PluginFilterRegistry;

  /** @experimental Typed action registry. Ordered side-effects at named seams. */
  actions: PluginActionRegistry;

  /**
   * @experimental Finishing a login the plugin authenticated elsewhere, and
   * reading who is signed in.
   *
   * The only supported way for a plugin to turn a verified external identity
   * into a session: it applies the same account-state rules, hooks and audit
   * trail as the password path, so a plugin cannot accidentally grant a
   * session core would have refused.
   */
  auth: PluginAuthApi;

  /**
   * @experimental Core's security helpers, lent to the plugin for the people
   * it signs in itself: `passwords` hashes, verifies and checks passwords.
   *
   * Independent of the staff path's hashing and of an app's
   * `passwordHasher`: a plugin's people never share a format with staff.
   */
  security: PluginSecurityApi;

  /**
   * @experimental Recording this plugin's own webhook events, of the types it
   * declares in `contributes.webhookEvents`, for delivery to the endpoints
   * subscribed to them. Present on every context: a plugin that declares no
   * types has every type refused by name.
   *
   * Required, like the context's other members: `createPluginContext` and
   * `createTestNextly` provide it, and a context built by hand, such as a
   * test double typed as `PluginContext`, adds a `webhooks` of its own.
   */
  webhooks: PluginWebhooksApi;

  /**
   * @experimental The cache tags of this plugin's own data, and their expiry.
   * A read built from the plugin's data carries `cache.tag(part)`; when that
   * data changes, `cache.expire(part)` clears every cached page carrying it,
   * on every instance. Only this plugin's own tags: never content's or another
   * plugin's.
   */
  cache: PluginCacheApi;

  /**
   * @experimental This plugin's stored configuration.
   *
   * Present only when the plugin declares `contributes.settings`. Values are
   * parsed with that schema, and the keys named in `capabilities.secrets` are
   * encrypted at rest and never returned to the admin.
   */
  settings?: PluginSettingsApi;

  /**
   * @experimental Outbound HTTP, limited to the hosts this plugin declared in
   * `capabilities.net.outbound`.
   *
   * Undefined for a plugin that declared none, so reaching the network is
   * something a plugin has to have asked for where a reviewer sees it. Names
   * are resolved here and every answer vetted, and the request is sent to the
   * address that was vetted — so a name that resolves differently the second
   * time cannot redirect it inward.
   */
  fetch?: (
    input: string | URL | Request,
    init?: RequestInit
  ) => Promise<Response>;

  /**
   * @experimental Fetching one public document, such as the JSON file a
   * service publishes about itself, from an address the plugin is handed
   * rather than one its manifest names: a GET over https to port 443, with
   * `Accept` as the only header the plugin sets, no redirect followed, every
   * address the name resolves to judged public and the request sent to one
   * of them, and a size and a time limit the plugin may lower and never
   * raise. Every outcome is an answer, never a throw.
   *
   * Present only when the plugin declares `capabilities.publicDocuments` AND
   * the app lists it in `security.publicDocumentPlugins`.
   */
  publicDocuments?: PluginPublicDocuments;

  /**
   * @experimental Writing to the audit trail.
   *
   * Present only when the plugin declares `contributes.audit`. Never throws,
   * like the core writer: an audit write is a side effect of whatever the
   * plugin was really doing, and failing that because a row could not be
   * stored would be the worse outcome.
   */
  audit?: PluginAuditApi;

  /**
   * @experimental Recording and fixing this plugin's own Inbox items.
   *
   * Present only when the plugin declares `contributes.notices`.
   */
  notices?: PluginNoticesApi;

  /**
   * @experimental Emailing the site's owners (its super admins) about an
   * event this plugin declares in `contributes.superAdminEmails`, through
   * core: production only, owners only, limited per event and per plugin,
   * plain text prefixed with the plugin's label, and one Activity log row per
   * email. Never throws: every outcome is a result.
   *
   * Present only when the plugin declares `contributes.superAdminEmails`.
   */
  notify?: PluginNotifyApi;

  /**
   * @experimental Storing, reading and deleting files in this plugin's own
   * collections of private files, as trusted server code: `store` judges the
   * bytes by the collection's `accept` and `maxSize` and keeps them as a
   * ready file, `read` answers a ready file's bytes, `delete` removes the
   * entry and its bytes. Any collection but the plugin's own is refused.
   *
   * Present only when the plugin declares a collection with `files`.
   */
  files?: PluginFilesApi;

  /**
   * @experimental Recognising a person of this plugin's own kinds of
   * signed-in person on a request.
   *
   * Present only when the plugin registers a kind in
   * `contributes.principals`. Shares the request's answer with every other
   * entry point asking for the same kind, so the kind's resolver runs at most
   * once per request. A write from another site gets nobody, as
   * `auth.currentUser` gives it no user.
   */
  principals?: PluginPrincipalsApi;

  /**
   * @experimental This plugin's limiter: reserve an attempt on keys the
   * plugin chooses, before the work it guards runs, under the rules it
   * declared in `contributes.limits`.
   *
   * Present only when the plugin declares a rule. Reserve before opening a
   * transaction: `reserve`, `release` and `reset` throw inside one, since a
   * count must never roll back with the work it guarded.
   */
  limits?: PluginLimiter;
}
