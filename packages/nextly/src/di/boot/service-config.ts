/**
 * The configuration `registerServices()` takes, the map of services it
 * registers, and its options.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { PoolConfig } from "@nextlyhq/adapter-drizzle/types";

import type { PresetRoleSlug } from "../../auth/role-presets";
import type { CollectionConfig } from "../../collections/config/define-collection";
import type {
  SanitizedApiKeysConfig,
  SecurityConfig,
} from "../../collections/config/define-config";
import type { ResolvedAuditRetentionConfig } from "../../domains/audit/retention-config";
import type { ApiKeyService } from "../../domains/auth/services/api-key-service";
import type { AuthService } from "../../domains/auth/services/auth-service";
import type { IdentityService } from "../../domains/auth/services/identity-service";
import type { PermissionSeedService } from "../../domains/auth/services/permission-seed-service";
import type { RBACAccessControlService } from "../../domains/auth/services/rbac-access-control-service";
import type { DataRuns } from "../../domains/data/runs/data-runs";
import type { RunKindRegistry } from "../../domains/data/runs/run-kinds";
import type { ResolvedEmailRetentionConfig } from "../../domains/email/retention-config";
import type { EmailDeliveryService } from "../../domains/email/services/email-delivery-service";
import type { FieldGroupMetadataService } from "../../domains/field-groups/services/field-group-metadata-service";
import type {
  LanguageAddressRule,
  SanitizedLocalizationConfig,
} from "../../domains/i18n/config/types";
import type { LanguageRegistry } from "../../domains/i18n/language-registry";
import type { LanguageSettingsService } from "../../domains/i18n/services/language-settings-service";
import type { AnyJobDefinition } from "../../domains/jobs/job-registry";
import type { LimitStore } from "../../domains/limits/limit-store";
import type { MetaService } from "../../domains/meta";
import type { NoticesService } from "../../domains/notices/notices-service";
import type { PreviewConfig } from "../../domains/preview/route-config";
import type { ReleasesService } from "../../domains/releases/services/releases-service";
import type { SingleEntryService } from "../../domains/singles/services/single-entry-service";
import type { SingleMetadataService } from "../../domains/singles/services/single-metadata-service";
import type { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import type { VersionsService } from "../../domains/versions/versions-service";
import type { ResolvedWebhookRetentionConfig } from "../../domains/webhooks/retention-config";
import type { WebhookDeliveryQueryService } from "../../domains/webhooks/services/webhook-delivery-query-service";
import type { WebhookEndpointService } from "../../domains/webhooks/services/webhook-endpoint-service";
import type { Workflow } from "../../domains/workflows/types";
import type { FieldGroupConfig } from "../../field-groups/config/types";
import type { HookRegistry } from "../../hooks/hook-registry";
import type { RateLimitStore } from "../../middleware/rate-limit";
import type { PluginPermission, PluginRole } from "../../plugins/contributions";
import type { PluginConsent } from "../../plugins/plugin-consent";
import type { PluginDefinition } from "../../plugins/plugin-context";
import type { SanitizedCacheConfig } from "../../runtime/cache/cache-config";
import type { CollectionRegistryService } from "../../services/collections/collection-registry-service";
import type { CollectionRelationshipService } from "../../services/collections/collection-relationship-service";
import type { CollectionService } from "../../services/collections/collection-service";
import type { CollectionsHandler } from "../../services/collections-handler";
import type { ActivityLogService } from "../../services/dashboard/activity-log-service";
import type { DashboardService } from "../../services/dashboard/dashboard-service";
import type { EmailProviderService } from "../../services/email/email-provider-service";
import type { EmailService } from "../../services/email/email-service";
import type { EmailTemplateService } from "../../services/email/email-template-service";
import type { EmailConfig } from "../../services/email/types";
import type {
  FieldGroupRegistryService,
  FieldGroupDataService,
  FieldGroupSchemaService,
} from "../../services/field-groups";
import type { GeneralSettingsService } from "../../services/general-settings/general-settings-service";
import type { MediaService as UnifiedMediaService } from "../../services/media/media-service";
import type { Logger } from "../../services/shared";
import type { UserExtSchemaService } from "../../services/users/user-ext-schema-service";
import type { UserFieldDefinitionService } from "../../services/users/user-field-definition-service";
import type {
  PasswordHasher,
  UserService,
} from "../../services/users/user-service";
import type {
  AdminConfig,
  AuthConfig,
  NextlyConfig,
  SanitizedAgentsConfig,
  SanitizedRateLimitingConfig,
} from "../../shared/types/config";
import type { SingleConfig } from "../../singles/config/types";
import type { ImageProcessor } from "../../storage/image-processor";
import type { MediaStorage } from "../../storage/storage";
import type { StoragePlugin } from "../../storage/types";
import type { UserConfig } from "../../users/config/types";
import type { RegistrationMode } from "../registration-mode";

// ============================================================
// Configuration Interface
// ============================================================

/**
 * Configuration for service registration.
 *
 * **Database Configuration:** if `adapter` is provided, it is used
 * directly. Otherwise, one is created from environment variables using
 * `DB_DIALECT` and `DATABASE_URL`.
 */
export interface NextlyServiceConfig {
  /**
   * The directory of the app nextly runs in, whose installed Next.js, React
   * and React DOM the start check judges. A relative path is resolved against
   * `process.cwd()`. Defaults to the process's own directory, which is the
   * app's for a server; the CLI passes the project it was pointed at with
   * `--cwd`.
   */
  appRoot?: string;

  /**
   * Database adapter for multi-database support.
   * If not provided, created automatically from environment variables.
   */
  adapter?: DrizzleAdapter;

  /**
   * The pool the adapter created from the environment takes, each setting
   * given here winning over the `DB_POOL_*` variables. For a start whose
   * process serves one narrow purpose, as the site's Proxy does in a
   * serverless function of its own, so it holds fewer connections than the
   * app's functions do. Ignored where `adapter` is given.
   */
  databasePool?: PoolConfig;

  /** Storage plugins for cloud storage providers (S3, Vercel Blob, etc.). */
  storagePlugins?: StoragePlugin[];

  /** Image processor for media operations. */
  imageProcessor: ImageProcessor;

  /** Optional logger instance. Defaults to `consoleLogger`. */
  logger?: Logger;

  /** Optional hook registry. When absent, hooks are disabled. */
  hookRegistry?: HookRegistry;

  /**
   * Optional password hasher for user authentication. The full digester
   * contract: an app supplying its own must declare its reach (`reach` or
   * `validate`) — the boot refuses one that does not, since a digester's
   * reach decides what passwords the policy may accept for it.
   */
  passwordHasher?: PasswordHasher;

  /** Optional base path for collection file operations. */
  basePath?: string;

  /**
   * The resolved database block.
   *
   * Forwarded because `registerServices` now runs pending migrations before
   * plugins initialise, and `runProdMigrationsIfEnabled` reads this whole
   * block — including `runMigrationsOnBoot`, the one place the decision to
   * run is read from. The nested config is destructured away in
   * `buildServiceConfig`, so anything not named again never reaches the
   * container.
   */
  db?: {
    runMigrationsOnBoot?: boolean;
    migrationsDir: string;
    migrateLockTtlSeconds?: number;
    uiSchemaFile: string;
    /**
     * Forwarded because the adapter is built HERE and is the thing that
     * applies it, and because the value comes from `nextly.config.ts` rather
     * than from any environment variable.
     */
    postgres?: { schema?: string };
    /**
     * Forwarded for the same reason as `postgres`: the MySQL adapter is built
     * here and applies `transactionIsolation`, which comes from
     * `nextly.config.ts` (`database/mysql-transaction-isolation`).
     */
    mysql?: { transactionIsolation?: "read committed" | "repeatable read" };
    /**
     * Forwarded with the whole block: what every transaction opened through
     * REST, the admin, plugin routes and the Direct API is held to
     * (`database/transaction-bounds`).
     */
    transactionBounds?: { idleMs?: number; lockWaitMs?: number };
  };

  /**
   * Draft-preview wiring.
   *
   * Carried here so the minting endpoint can read where this application
   * mounted its preview route, which is the half of a shareable link the admin
   * cannot see from the browser.
   */
  preview?: PreviewConfig;

  /** Optional directory for dynamic collection schemas. */
  schemasDir?: string;
  /**
   * @deprecated Ignored. Whether a boot migrates is read from
   * `db.runMigrationsOnBoot` alone, by the migration phase itself, which also
   * opens and settles the boot-migrations gate. Kept so a caller that still
   * passes it type-checks; remove it from the call.
   */
  runMigrationsOnBoot?: boolean;

  /** Optional directory for dynamic collection migrations. */
  migrationsDir?: string;

  /** Plugins to initialize with Nextly. */
  plugins?: PluginDefinition[];

  /**
   * @experimental What the app lists plugins for, beyond their own manifests
   * (`db.rawSqlPlugins`). Filled by `buildServiceConfig` from the app's
   * config. Absent, nothing is listed: a plugin that declares such a
   * capability refuses the boot.
   */
  pluginConsent?: PluginConsent;

  /**
   * @experimental Fail fast (throw) when a plugin `extend`/relation targets an
   * entity that is NEITHER a code/plugin entity NOR a Builder collection/single/
   * component. Default `false`: such a target is warned-and-skipped so a typo or
   * a removed Builder entity can't take the whole app down (P8). Also enabled by
   * `NEXTLY_STRICT_PLUGIN_TARGETS=1` (recommended for CI/production).
   */
  strictPluginTargets?: boolean;

  /** @experimental App-declared custom permissions, seeded like plugin permissions (D36). */
  permissions?: PluginPermission[];

  /**
   * @experimental The collections the app opens to the preset roles, by
   * slug, read when the preset roles' grants are set.
   */
  presetGrants?: Readonly<Record<string, readonly PresetRoleSlug[]>>;

  /** @experimental App-declared role bundles, seeded like plugin roles (D67). */
  roles?: PluginRole[];
  /**
   * Background job types this application declares itself, alongside any a
   * plugin contributes. Registered at boot; see `plugins/jobs/collect-jobs`.
   */
  jobs?: AnyJobDefinition[];

  /**
   * Review workflows the site defines for the Schema Builder to offer, beside those attached in
   * code (`NextlyConfig.workflows`).
   */
  workflows?: readonly Workflow[];

  /** Collection configurations. */
  collections?: CollectionConfig[];

  /** Single (global document) configurations. */
  singles?: SingleConfig[];

  /** Field Group (reusable field structure) configurations. */
  fieldGroups?: FieldGroupConfig[];

  /** User model extension configuration. */
  users?: UserConfig;

  /** Email system configuration. */
  email?: EmailConfig;

  /** API key authentication configuration with defaults applied. */
  apiKeys?: SanitizedApiKeysConfig;

  /** Security configuration (headers, CORS, uploads, sanitization). */
  security?: SecurityConfig;

  /**
   * How the command line and agents may reach this site, with defaults
   * applied: read by the command line's sign-in routes.
   *
   * @experimental
   */
  agents?: SanitizedAgentsConfig;

  /**
   * Rate limiting, with defaults applied.
   *
   * Carried through for the same reason `admin` and `auth` are: a handler that
   * reads the DI "config" service can otherwise see no rate-limit block at all.
   * It matters here specifically because `store` lives on it, and the auth
   * limiter has no other way to reach a shared store — leaving it out means the
   * credential paths silently stay per-process however the app is configured.
   */
  rateLimit?: SanitizedRateLimitingConfig;

  /**
   * The `use cache` handler's settings, with defaults applied: published to
   * the handler when the services register, as the tag ledger is.
   */
  cache?: SanitizedCacheConfig;

  /**
   * Admin panel configuration (branding, plugin overrides, devAutoLogin).
   * Carried through from `nextly.config.ts` so handlers that read from the
   * DI's "config" service can see admin-level toggles. Without this the
   * admin object gets dropped during buildServiceConfig.
   */
  admin?: AdminConfig;

  /**
   * Authentication configuration (revealRegistrationConflict and friends).
   * Same rationale as admin: carried through so handlers can read it.
   */
  auth?: AuthConfig;

  /**
   * Content-localization configuration (i18n), normalized. Carried through so the
   * collection read path can resolve a requested locale to its fallback chain when
   * populating localized fields from the companion `_locales` table.
   */
  localization?: SanitizedLocalizationConfig;

  /**
   * How each language's public address is formed, as the app declares it.
   * Carried through so the address of a page in a language is answered from
   * the running configuration.
   */
  languageAddresses?: LanguageAddressRule;

  /**
   * Resolved webhook retention policy, carried through so services can offer a
   * retention pass without re-deriving it. Null when the user switched
   * retention off; absent when this container was built without app config.
   */
  webhookRetention?: ResolvedWebhookRetentionConfig | null;
  /**
   * Resolved audit-trail retention windows.
   *
   * Always a policy once the sanitizer has run, since the windows have
   * defaults; `undefined` means it was never carried through initialization, in
   * which case no audit pass is registered and neither trail is pruned.
   */
  auditRetention?: ResolvedAuditRetentionConfig;

  /**
   * Resolved delivery-log retention.
   *
   * Read by the email registration to decide whether to offer a sweep from the
   * send path. `undefined` means it was never carried through initialization,
   * in which case nothing prunes `email_deliveries` and the table grows with
   * every send — which is the state this exists to end, so absence is a real
   * outcome rather than a neutral default.
   */
  emailRetention?: ResolvedEmailRetentionConfig;

  /**
   * Whether the audit seam forces outbox recording regardless of endpoints.
   * Carried from the sanitized config; absent when built without app config.
   */
  webhookAuditEnabled?: boolean;

  /**
   * What the configuration wrote of the deprecated `experimental.perLanguageStorage`, which
   * chooses no layout: read only so the start warns a site that still writes it. Absent where it
   * writes nothing.
   */
  perLanguageStorage?: boolean;

  /**
   * The config's AI setting, carried so the boot records whether AI is locked
   * off. Not in the view a plugin's `setup` receives, so no plugin clears it.
   *
   * @experimental
   */
  ai?: NextlyConfig["ai"];
}

// ============================================================
// Service Map Interface
// ============================================================

/**
 * Type-safe service map returned by `getService()`.
 */
export interface ServiceMap {
  adapter: DrizzleAdapter;
  logger: Logger;
  config: NextlyServiceConfig;
  mediaStorage: MediaStorage;
  collectionService: CollectionService;
  collectionRegistryService: CollectionRegistryService;
  userService: UserService;
  mediaService: UnifiedMediaService;
  singleRegistryService: SingleRegistryService;
  singleEntryService: SingleEntryService;
  /** Owns a Single's table change together with the registry write that records it. */
  singleMetadataService: SingleMetadataService;
  fieldGroupMetadataService: FieldGroupMetadataService;
  fieldGroupRegistryService: FieldGroupRegistryService;
  fieldGroupSchemaService: FieldGroupSchemaService;
  fieldGroupDataService: FieldGroupDataService;
  relationshipService: CollectionRelationshipService;
  userExtSchemaService: UserExtSchemaService;
  emailProviderService: EmailProviderService;
  emailTemplateService: EmailTemplateService;
  emailDeliveryService: EmailDeliveryService;
  emailService: EmailService;
  userFieldDefinitionService: UserFieldDefinitionService;
  permissionSeedService: PermissionSeedService;
  rbacAccessControlService: RBACAccessControlService;
  /** Content releases: the authorization boundary the Direct API namespace reaches. */
  releasesService: ReleasesService;
  /** Each admin user's notices, recorded by other areas through `record`. */
  noticesService: NoticesService;
  apiKeyService: ApiKeyService;
  /** Core's own external identities, listed and unlinked for one account. */
  identityService: IdentityService;
  /** Webhook endpoint management, resolved by the webhooks REST handlers. */
  webhookEndpointService: WebhookEndpointService;
  /** Read-only webhook delivery log, resolved by the webhooks REST handlers. */
  webhookDeliveryQueryService: WebhookDeliveryQueryService;
  authService: AuthService;
  generalSettingsService: GeneralSettingsService;
  activityLogService: ActivityLogService;
  dashboardService: DashboardService;
  metaService: MetaService;
  versionsService: VersionsService;
  /** The site's content languages, configured or stored in Settings. */
  languageRegistry: LanguageRegistry;
  /** Settings' view of the languages, and the one path that changes them. */
  languageSettingsService: LanguageSettingsService;
  // Registered by registerCollectionServices but previously untyped here, so
  // consumers had to reach past getService() to use it.
  collectionsHandler: CollectionsHandler;
  /**
   * Where limits on the limit store contract count, as `rateLimit.store`
   * selects it. @experimental
   */
  limitStore: LimitStore;
  /**
   * Where core's own limits count (sign-in, plugin routes, the REST API, API
   * keys): an app's store of the older contract when it configured one, and
   * otherwise the selected limit store, its keys stored as keyed hashes.
   */
  coreRateLimitStore: RateLimitStore;
  /**
   * The run kinds this site can run: one registry, read by the pass job that
   * takes a run's steps and by every door that starts or steers a run.
   */
  dataRunKinds: RunKindRegistry;
  /**
   * The site's long-run record: starting, reading, cancelling and resuming
   * runs, with the site's own held side effects, so a cancel from any door
   * releases what the run held back the same way.
   */
  dataRuns: DataRuns;
}

/** How a caller registers the services. */
export interface RegisterServicesOptions {
  /**
   * Whether this registration is a start: `getNextly()`'s, whichever entry
   * point began it, or the request path's own. A production start reads the
   * registry and writes none of it (`isProductionStart`). A command and the
   * test harness register without it, and keep the code-first sync whatever
   * `NODE_ENV` says.
   */
  start?: boolean;
  /**
   * How the start goes (`RegistrationMode`): `full` unless given; `plan-only` for a dry run, which
   * serves the schema as stored and makes no schema or review-state write of its own.
   *
   * @experimental
   */
  mode?: RegistrationMode;
  /**
   * Started only to run plugin hooks (`StartPurpose`), by a command that tears the site down
   * as soon as they return. Left out, the start is for serving, or for `next build` inside one.
   *
   * @experimental
   */
  forPluginHooks?: boolean;
  /**
   * `false` starts no plugin: their entities and fields are the configuration's
   * as ever, and no `init` runs. For a command that reads the site's content
   * and calls nothing of a plugin's, so it needs nothing a plugin opens at its
   * start, such as a key sealed under the site's secret.
   *
   * @experimental
   */
  startPlugins?: boolean;
  /**
   * Whether the plugins' `onReady` waits for the development start's schema
   * apply (`runBootTimeApplyIfDev`), which the caller runs right after this
   * returns. A start passes `bootApplyEnabled()`: in development the apply
   * adds a column a field gained since the last start, and an `onReady` that
   * reads that field before it is added fails the start, every start, since
   * the start that would add it never gets there. Everything else in the
   * registration runs as without it; the apply then runs the held `onReady`
   * pass (`readyPluginsAfterBootApply`). Production never passes it, so its
   * plugins are ready before this returns, as they always were.
   *
   * @internal
   */
  readyAfterBootApply?: boolean;
}
