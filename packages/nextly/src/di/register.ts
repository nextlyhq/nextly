/**
 * Service Registration for DI Container
 *
 * Provides the async entrypoint `registerServices()` that bootstraps the
 * database adapter, media storage, and every Nextly domain service. The
 * individual domain registrations live in `./registrations/` — this file
 * is the orchestrator that stitches them together.
 *
 * **IMPORTANT:** `registerServices()` is async and must be awaited.
 * The database adapter is created and connected during registration for
 * fail-fast error handling and predictable initialization.
 *
 * @example
 * ```typescript
 * import { registerServices, getService } from 'nextly';
 *
 * await registerServices({
 *   imageProcessor: getImageProcessor(),
 *   logger: customLogger, // optional
 * });
 *
 * const userService = getService('userService');
 * const user = await userService.findById(userId, context);
 * ```
 */

import { join, resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";
import type {
  PoolConfig,
  SupportedDialect,
} from "@nextlyhq/adapter-drizzle/types";
import { dequal } from "dequal";
import type { AnyRelations } from "drizzle-orm";

import {
  declareClosedToSuperAdmin,
  useStoredClosedMarks,
} from "../auth/access/closed-to-super-admin";
import { authUiProblems } from "../auth/handlers/auth-ui";
import {
  buildAuthRouterDeps,
  challengeBudgetWarning,
  readAuthRateLimit,
} from "../auth/handlers/deps-bridge";
import {
  edgeProxyWarning,
  unkeyedStrategyWarnings,
} from "../auth/handlers/proxy-posture";
import { resetPasswordPolicy } from "../auth/password/policy";
import type { PresetRoleSlug } from "../auth/role-presets";
import { issueSetupTokenAtBoot } from "../auth/setup-token/setup-gate";
import type { CollectionConfig } from "../collections/config/define-collection";
import type {
  SanitizedApiKeysConfig,
  SecurityConfig,
} from "../collections/config/define-config";
import { assertOpensIn } from "../collections/config/opens-in";
import type { FieldConfig } from "../collections/fields/types";
import { loadDialectTables } from "../database/dialect-tables";
import { createAdapterFromEnv, validateDatabaseEnv } from "../database/factory";
import { resolveRelations } from "../database/resolve-relations";
import type { SchemaRegistry } from "../database/schema-registry";
import { requireNextly } from "../direct-api/nextly";
import {
  aiLockSnapshot,
  aiPluginsForStart,
  aiQuietNotice,
  aiQuietPlugins,
  recordAIQuietPlugins,
  type AILockSources,
  type AIQuiet,
} from "../domains/ai/ai-switch";
import { resealPrincipalDigestKeyAtBoot } from "../domains/audit/erase-principal";
import type { ResolvedAuditRetentionConfig } from "../domains/audit/retention-config";
import type { ApiKeyService } from "../domains/auth/services/api-key-service";
import type { AuthService } from "../domains/auth/services/auth-service";
import type { IdentityService } from "../domains/auth/services/identity-service";
import {
  type PermissionSeedService,
  SYSTEM_PERMISSIONS,
} from "../domains/auth/services/permission-seed-service";
import type { RBACAccessControlService } from "../domains/auth/services/rbac-access-control-service";
import { publishCollectionDbOptions } from "../domains/collections/services/collection-id";
import { toCodeFirstCollectionConfig } from "../domains/collections/services/collection-sync-service";
import { publishDeclaredCollectionFields } from "../domains/collections/services/declared-collection-fields";
import type { DataRuns } from "../domains/data/runs/data-runs";
import type { RunKindRegistry } from "../domains/data/runs/run-kinds";
import { publishDeclaredEntities } from "../domains/dynamic-collections/services/removed-from-code-writes";
import { resealQueuedMessagesAtBoot } from "../domains/email/queued-send";
import type { ResolvedEmailRetentionConfig } from "../domains/email/retention-config";
import { emailRetentionAfterTransform } from "../domains/email/retention-config";
import type { EmailDeliveryService } from "../domains/email/services/email-delivery-service";
import {
  getEmailProviderRegistry,
  resetEmailProviderRegistry,
} from "../domains/email/services/email-provider-registry";
import { judgeFieldGroupCyclesAtStart } from "../domains/field-groups/field-group-cycles";
import type { FieldGroupMetadataService } from "../domains/field-groups/services/field-group-metadata-service";
import {
  resolveFieldGroupRegistryName,
  resolveKnownTableColumns,
  resolveTableColumns,
} from "../domains/field-groups/storage/resolve-storage-names";
import { registerStoredFileDeletion } from "../domains/files/delete-stored-file";
import { stopGrantsExpiryRetry } from "../domains/flush-content-change";
import type {
  LanguageAddressRule,
  SanitizedLocalizationConfig,
} from "../domains/i18n/config/types";
import type { LanguageRegistry } from "../domains/i18n/language-registry";
import {
  mainTableFields,
  publishesPerLanguage,
  perLanguageStorageEnabled,
  warnPerLanguageStorageSetting,
  storesPerLanguage,
} from "../domains/i18n/per-language-storage";
import { LanguageSettingsService } from "../domains/i18n/services/language-settings-service";
import type {
  AnyJobDefinition,
  JobRegistry,
} from "../domains/jobs/job-registry";
import type { JobsPassDatabase } from "../domains/jobs/jobs-runner";
import { coreRateLimitStoreFor } from "../domains/limits/core-limit-store";
import type { LimitStore } from "../domains/limits/limit-store";
import { limitsInMemoryWarning } from "../domains/limits/limits-in-memory-warning";
import { selectLimitStore } from "../domains/limits/select-limit-store";
import { stopDeleteWindowTimers } from "../domains/media/delete-window-timers";
import { publishJsonMediaReferences } from "../domains/media/usage/json-media-references";
import type { MetaService } from "../domains/meta";
import { readStoredClosedMarks } from "../domains/meta/closed-to-super-admin-marks";
import type { NoticesService } from "../domains/notices/notices-service";
import { pluginSettingsSecrets } from "../domains/plugins/settings-service";
import type { PreviewConfig } from "../domains/preview/route-config";
import { resolvePreviewRoute } from "../domains/preview/route-config";
import { startAddressPhase } from "../domains/public-addresses/address-phase";
import { assertConfiguredPublicAddresses } from "../domains/public-addresses/distinct-public-addresses";
import { clearParticipants } from "../domains/public-addresses/participants";
import { clearSiteRoot } from "../domains/public-addresses/site-root";
import type { ReleasesService } from "../domains/releases/services/releases-service";
import { publishRetentionPolicies } from "../domains/retention/published-policies";
import type { ExtensionSchema } from "../domains/schema/extension/build-extension-schema";
import {
  compileAndPublishExtensionSchema,
  declaresExtensionSchema,
} from "../domains/schema/extension/publish";
import { registerExtensionTables } from "../domains/schema/extension/register-tables";
import {
  clearFieldTypes,
  registerFieldType,
  withoutDisabledBehavior,
} from "../domains/schema/field-types/field-type-registry";
import {
  collectionOwner,
  pluginEntitySources,
} from "../domains/schema/migrate/plugin/plugin-collection-sources";
import { splitSqlStatements } from "../domains/schema/migrate/split-sql";
import type { ConsentRefusal } from "../domains/schema/ownership/schema-version-check";
import {
  listTablesAtStart,
  tableExistsAtStart,
} from "../domains/schema/pipeline/diff/start-catalog-scope";
import {
  holdRecordedAtStart,
  registryRows,
} from "../domains/schema/pipeline/recorded-fields";
import { configTheCodeOwns } from "../domains/schema/pipeline/registered-collections";
import type {
  DesiredCollection,
  DesiredSchema,
} from "../domains/schema/pipeline/types";
import type { ColumnOrigin } from "../domains/schema/services/field-column-descriptor";
import {
  activePostgresSchema,
  assertAdapterPostgresSchema,
  assertInstallationInConfiguredSchema,
  resolvePostgresSchema,
  setActivePostgresSchema,
} from "../domains/schema/services/postgres-schema";
import { assertConfiguredSiblingFields } from "../domains/schema/sibling-fields";
import type { SingleEntryService } from "../domains/singles/services/single-entry-service";
import type { SingleMetadataService } from "../domains/singles/services/single-metadata-service";
import type {
  SingleRegistryService,
  CodeFirstSingleConfig,
} from "../domains/singles/services/single-registry-service";
import type { VersionsService } from "../domains/versions/versions-service";
import type { WebhookFastDrainScheduler } from "../domains/webhooks/after-drain";
import { resetWebhookActivation } from "../domains/webhooks/recording-activation";
import {
  resetWebhookRecordingPolicy,
  setStoredRecordingRefresher,
  setWebhookRecording,
} from "../domains/webhooks/recording-policy";
import { collectPluginContributedSlugs } from "../domains/webhooks/recording-provenance";
import { resolveWebhookRecording } from "../domains/webhooks/resolve-recording-config";
import type { ResolvedWebhookRetentionConfig } from "../domains/webhooks/retention-config";
import type { WebhookDeliveryQueryService } from "../domains/webhooks/services/webhook-delivery-query-service";
import type { WebhookEndpointService } from "../domains/webhooks/services/webhook-endpoint-service";
import { publishStoredWebhookRecordingPolicies } from "../domains/webhooks/stored-recording-policy";
import type { DeferrableEntityKind } from "../domains/widgets/deferred-entities";
import { followRegisteredWorkflows } from "../domains/workflows/follow-registered";
import {
  judgeWorkflowAttachments,
  publishWorkflowJudgement,
  publishWorkflows,
  workflowFallbackWarning,
  type BuilderWorkflowTarget,
  type WorkflowJudgement,
} from "../domains/workflows/registry";
import { recheckReleasesInWorkflowScopes } from "../domains/workflows/release-recheck-signal";
import type { Workflow } from "../domains/workflows/types";
import { describeError } from "../errors/describe-error";
import { NextlyError } from "../errors/nextly-error";
import { getEventBus } from "../events/event-bus";
import type { FieldGroupConfig } from "../field-groups/config/types";
import type { HookRegistry } from "../hooks/hook-registry";
import {
  getActiveHookRegistry,
  getHookRegistry,
  setActiveHookRegistry,
} from "../hooks/hook-registry";
import { registerCollectionHooks } from "../hooks/register-collection-hooks";
import { registerSingleHooks } from "../hooks/register-single-hooks";
import { createSanitizationHook } from "../hooks/sanitization-hooks";
import {
  bootApplyEnabled,
  checkRelationsBeforePlugins,
  markNotInLine,
  markStartIncomplete,
  readStartFingerprints,
  unchangedSinceLastStart,
} from "../init/boot-apply";
import { assertBootMigrationsNotRefused } from "../init/boot-migrations-gate";
import {
  codeDefinedAccessTargets,
  languageRegistryFor,
} from "../init/code-rule-context";
import type { RunProdMigrationsArgs } from "../init/prod-migrations";
import { isProductionStart } from "../init/production-start";
import { bootSeedingFollows } from "../init/seed-permissions";
import { holdPluginsReady } from "../init/start-in-flight";
import { unwrittenSlugs } from "../init/sync-outcome";
import {
  startCompanionReadinessWarmUp,
  stopCompanionReadinessWarmUp,
} from "../init/warm-companion-readiness";
import { env } from "../lib/env";
import { useServerCollation } from "../lib/system-columns";
import type { RateLimitStore } from "../middleware/rate-limit";
import { maskingServiceLogger } from "../observability/mask-emails";
import {
  collectAITasks,
  forgetAITaskRegistry,
  recordStartedAITasks,
  type RegisteredAITask,
} from "../plugins/ai-tasks/registry";
import { subscribeArchiveRebuilds } from "../plugins/archive/rebuild-on-import";
import {
  forgetCapabilityProviders,
  recordCapabilityProviders,
} from "../plugins/capabilities";
import type { PluginPermission, PluginRole } from "../plugins/contributions";
import { getCoreVersion } from "../plugins/core-version";
import { warnUndescribedPlugins } from "../plugins/describe-check";
import {
  builderExtensionsOf,
  installedBuilderEntities,
  publishBuilderExtensions,
} from "../plugins/extended-types";
import {
  reportUserMenuItemProblems,
  reportUserMenuOverflow,
} from "../plugins/header-item";
import { setInitializedPlugins } from "../plugins/initialized-plugins";
import {
  collectCustomPermissions,
  collectUnresolvedPermissionTargets,
  finalizePermissionTargets,
} from "../plugins/permissions/collect-permissions";
import { setPluginAuthDepsResolver } from "../plugins/plugin-auth-provider";
import { withWithheldConfig } from "../plugins/plugin-config-view";
import {
  bootPluginConsent,
  type PluginConsent,
  type PluginGrants,
  privateHostsNotices,
  setupTransformerInput,
  unmatchedConsentWarnings,
} from "../plugins/plugin-consent";
import type {
  AdapterTransactions,
  PluginContext,
  PluginDefinition,
  PluginServiceName,
} from "../plugins/plugin-context";
import { createPluginContext } from "../plugins/plugin-context";
import {
  clearPluginDependencies,
  publishPluginDependencies,
} from "../plugins/plugin-dependencies";
import { reportPluginLandingWarnings } from "../plugins/plugin-landing";
import { reportPluginPanelWarnings } from "../plugins/plugin-panel";
import { sealPluginSettings } from "../plugins/plugin-settings-provider";
import { PluginStartupRuns } from "../plugins/plugin-startup-run";
import { PluginStartupTimes } from "../plugins/plugin-startup-times";
import {
  clearProxyHandlers,
  collectProxyHandlers,
  markProxyHandlersReady,
  registerProxyHandlers,
  type CollectedProxyHandler,
} from "../plugins/proxy/proxy-registry";
import {
  resolveDeclaredPlugins,
  resolveTransformedPlugins,
} from "../plugins/resolve";
import { collectRoles } from "../plugins/roles/collect-roles";
import { boundActionsOf } from "../plugins/routes/action-binding";
import {
  collectPluginRoutes,
  type CollectedRoute,
} from "../plugins/routes/collect-routes";
import {
  rateLimitProxyWarning,
  undeclaredRouteWarning,
  unkeyedAuthRouteWarnings,
} from "../plugins/routes/route-options";
import { getPluginRouteRegistry } from "../plugins/routes/route-registry";
import {
  applyPluginSchemaContributionsDeferred,
  assertRegisteredKeepTheirKind,
  leftAloneWarnings,
  type LeftAloneExtend,
} from "../plugins/schema/apply-contributions";
import { reconcileBuilderContributions } from "../plugins/schema/reconcile-builder-contributions";
import {
  collectUnresolvedRelationTargets,
  finalizeRelationTargets,
  validateCrossPluginRelations,
} from "../plugins/schema/validate-relations";
import { extendTargetUnknownError } from "../plugins/schema-error";
import { breachedPasswordsWarnings } from "../plugins/security/breached-passwords";
import { resealPluginDigestKeys } from "../plugins/security/keyed-digest";
import {
  clearPluginServices,
  registerPluginService,
} from "../plugins/services/plugin-services-registry";
import { assertSettingsPermissionsOwned } from "../plugins/settings-permission";
import { clearPluginSubscriptions } from "../plugins/subscription-tracker";
import { assertFieldTypeSettings } from "../plugins/validate-field-type-settings";
import { assertNoticeAudiencesExist } from "../plugins/validate-notice-kinds";
import { setBootedConfig } from "../route-handler/handler-config";
import {
  installTagExpiryLedger,
  withdrawTagExpiryLedger,
} from "../runtime/cache/ledger-wiring";
import { ensureSupportedFrameworkVersions } from "../runtime/framework-versions";
import { setMigrationLogRoot } from "../runtime/notifications/production";
import type { FieldDefinition } from "../schemas/dynamic-collections";
import { STORAGE_FORMAT } from "../schemas/storage-format";
import type {
  CollectionRegistryService,
  CodeFirstCollectionConfig,
} from "../services/collections/collection-registry-service";
import type { CollectionRelationshipService } from "../services/collections/collection-relationship-service";
import type { CollectionService } from "../services/collections/collection-service";
import type { CollectionsHandler } from "../services/collections-handler";
import type { ActivityLogService } from "../services/dashboard/activity-log-service";
import type { DashboardService } from "../services/dashboard/dashboard-service";
import type { EmailProviderService } from "../services/email/email-provider-service";
import type { EmailService } from "../services/email/email-service";
import type { EmailTemplateService } from "../services/email/email-template-service";
import type { EmailConfig } from "../services/email/types";
import type {
  FieldGroupRegistryService,
  CodeFirstComponentConfig,
  FieldGroupDataService,
  FieldGroupSchemaService,
} from "../services/field-groups";
import type { GeneralSettingsService } from "../services/general-settings/general-settings-service";
import type { MediaService as UnifiedMediaService } from "../services/media/media-service";
import { consoleLogger } from "../services/shared";
import type { Logger } from "../services/shared";
import type { UserExtSchemaService } from "../services/users/user-ext-schema-service";
import type { UserFieldDefinitionService } from "../services/users/user-field-definition-service";
import type {
  PasswordHasher,
  UserService,
} from "../services/users/user-service";
import { assertConfiguredAddresses } from "../shared/address-rule";
import {
  isProductionRuntime,
  showBuilderProductionNotice,
} from "../shared/builder-refusal";
import { assertNoLegacyFieldGroupKey } from "../shared/legacy-field-group-key";
import { assertPluginFieldDeclarations } from "../shared/lib/assert-plugin-field-declarations";
import { configurationProblems } from "../shared/lib/config-problems";
import { replaceFieldFunctions } from "../shared/lib/field-level-registry";
import type {
  AdminConfig,
  AuthConfig,
  NextlyConfig,
  SanitizedAgentsConfig,
  SanitizedRateLimitingConfig,
} from "../shared/types/config";
import { DEFAULT_DB_CONFIG } from "../shared/types/config";
import { DEFAULT_MIGRATIONS_DIR } from "../shared/types/migrations-dir-default";
import type { SingleConfig } from "../singles/config/types";
import { asLocalStorageAdapter } from "../storage/adapters/local-adapter";
import { uploadsAwaitingMove } from "../storage/adapters/local-uploads-location";
import type { ImageProcessor } from "../storage/image-processor";
import { initializeMediaStorage, type MediaStorage } from "../storage/storage";
import type { IStorageAdapter, StoragePlugin } from "../storage/types";
import type { DatabaseInstance } from "../types/database-operations";
import type { UserConfig } from "../users/config/types";
import { readProxyTrustSettings } from "../utils/proxy-trust";

import { warnOfBuilderProblemsAtStart } from "./builder-problems-at-start";
import {
  container,
  type Container,
  type RestoredRegistrations,
} from "./container";
import {
  compiledForNow,
  compileForStart,
  type StartSchema,
} from "./development-start-hooks";
import {
  takesDevelopmentStartHold,
  withDevelopmentStartSchemaLock,
} from "./development-start-schema-lock";
import {
  declaredLaidOutEntitiesAsStored,
  readLayoutScanEntities,
} from "./layout-scan-entities";
import {
  type LoadedBuilderEntity,
  loadBuilderEntities,
  loadDynamicTables,
  workflowSidesOf,
} from "./load-dynamic-tables";
import { registerConfigTablesQuietly } from "./register-config-tables";
import { forgetRegisteredLocalization } from "./registered-localization";
import {
  followsWorkflowsAtStart,
  migrateAtStart,
  publishRegistrationMode,
  stepsUnlessPlanOnly,
  unlessPlanOnly,
  type RegistrationMode,
} from "./registration-mode";
import {
  registerAuthServices,
  registerCollectionServices,
  registerComponentServices,
  registerDashboardServices,
  registerEmailServices,
  registerJobServices,
  registerNoticeServices,
  registerReleaseServices,
  registerMediaServices,
  registerMetaServices,
  registerRevalidationServices,
  registerSingleServices,
  registerUserServices,
  registerDocumentLockServices,
  registerVersionServices,
  registerWebhookServices,
  registerWorkflowComparisonBaselines,
  registerWorkflowNoticeKinds,
  registerWorkflowPublishGate,
  registerWorkflowReleaseChecks,
  resetWidgetRegistries,
  type RegistrationContext,
} from "./registrations";
import { languageChangeContentCache } from "./registrations/language-change-content-cache";
// Looking a service up needs only the container, so it lives apart from
// this file and its every registration.
import { announceServicesRegistered, getService } from "./service-access";
import {
  beginStartReads,
  endStartReads,
  runStartStepsTogether,
  startRegistryNow,
} from "./start-reads";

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

// ============================================================
// Registration State
// ============================================================

// Stored on globalThis to survive ESM module duplication in Next.js/Turbopack.
const globalForReg = globalThis as unknown as {
  __nextly_isRegistered?: boolean;
  /**
   * Stops the selected limit store's own sweeping, once it has been built.
   * Called when the services are released, so no timer outlives them.
   */
  __nextly_closeLimitStore?: () => Promise<void>;
  /** The registration currently running, so a concurrent caller waits on it. */
  __nextly_registrationInFlight?: Promise<void>;
  /**
   * The plugins' `onReady` pass of a development start that runs its schema
   * apply after registering (`readyAfterBootApply`), held until that apply
   * has run (`readyPluginsAfterBootApply`). With whether a failure releases
   * the adapter, which a caller who handed it in keeps, and the hold that
   * keeps waiting readers off the services until the pass has run.
   */
  __nextly_pendingPluginReady?: {
    ready: () => Promise<void>;
    disconnectAdapter: boolean;
    releaseReaders: () => void;
  };
  /** Resolved plugins + their contexts, for reverse-order destroy on shutdown (D4). */
  __nextly_pluginTeardown?: Array<{
    plugin: PluginDefinition;
    context: PluginContext;
  }>;
  /**
   * Where the started plugins' contexts look their services up. The live
   * container while they run; after `clearServices()`, the registrations it
   * moved aside, for good: a callback a failed `destroy` left running keeps
   * reaching the services its plugin was started with, never a later
   * registration's.
   */
  __nextly_pluginServiceContainer?: { container: Container };
  /**
   * The registrations `clearServices()` moved aside while plugins it left
   * running still had to be torn down, held until that teardown runs at the
   * next registration.
   */
  __nextly_clearedServices?: Container;
  /**
   * The same registrations while that teardown runs, with the entries they
   * were restored into the container as, so a `clearServices()` arriving
   * while a `destroy` awaits puts them back for the rest of it, and the
   * teardown takes out exactly what is there when it ends.
   */
  __nextly_servicesInTeardown?: {
    cleared: Container;
    restored: RestoredRegistrations;
  };
  /**
   * The registry `registerServices` actually registered into. A caller may
   * supply its own, and clearing the process-global one would leave that
   * instance's handlers in place for the next registration to append to.
   */
};

// ============================================================
// Registration Function
// ============================================================

/**
 * Register all Nextly services in the DI container.
 *
 * This function should be called once during application initialization.
 * Services are registered as singletons and lazily initialized on first access.
 *
 * @param config - Service configuration with required dependencies
 * @throws Error if called multiple times (use `clearServices()` first)
 * @throws Error if database environment configuration is invalid
 * @throws Error if database connection fails
 */
/**
 * Every domain registration, in one place a test can execute.
 *
 * Extracted so the wiring is checkable by RUNNING it rather than by reading
 * this file for the characters of a call. A registration that nothing invokes
 * is how document locking came to ship as three unused tables, and a source
 * scan cannot tell a live call from one sitting in a dead branch or a comment.
 *
 * Order is not strictly required, since every registration is a lazy singleton.
 * The sequence is kept because each comment inside it records a reason.
 */
export function registerDomainServices(ctx: RegistrationContext): void {
  // Order is not strictly required because every registration is a lazy
  // singleton; however, we order domains roughly by dependency depth so
  // that the shape matches the original monolithic implementation.
  registerComponentServices(ctx);
  registerUserServices(ctx);
  registerEmailServices(ctx);
  registerDashboardServices(ctx);
  registerAuthServices(ctx);
  // Before the collection/single services, which resolve the cacheRevalidator
  // lazily when a write flushes its intents.
  registerRevalidationServices(ctx);
  registerCollectionServices(ctx);
  registerMediaServices(ctx);
  registerMetaServices(ctx);
  registerSingleServices(ctx);
  registerDocumentLockServices(ctx);
  registerVersionServices(ctx);
  registerWebhookServices(ctx);
  // LAST of the domain registrations, because the job registry is where every
  // domain's job types are constructed and it therefore reads the widest set of
  // dependencies — content services for the releases drain, the endpoint
  // registry and retention deps for the webhook drain.
  //
  // Singleton factories are lazy, so this would work in any position. Ordering
  // it anyway keeps the reason a fact about this file rather than a property of
  // the container that a future refactor could remove without noticing.
  registerJobServices(ctx);
  // After the jobs registration, which registers the drain that materialises
  // what this service schedules. Order is not load-bearing — both resolve their
  // dependencies from the container — but keeping them adjacent means a reader
  // meets the two halves of releases together.
  // Before releases, so a feature that records notices (releases will, for a
  // release that stops or runs late) can register its kinds against it.
  registerNoticeServices(ctx);
  registerReleaseServices(ctx);
  // Workflows' "Not approved" check beside core's, and the hold the release's run and a reader's
  // projection of a due release ask, so no release goes live past a workflow.
  registerWorkflowReleaseChecks(ctx);
  // The notices a workflow's steps and assignments give the people they name, registered with
  // the notices service as the releases' are, so no move can name a person it cannot tell.
  registerWorkflowNoticeKinds();
  // The comparisons a review shows, "since submitted" and "since approved", registered with the
  // history's baselines so its comparison names them as it names its own.
  registerWorkflowComparisonBaselines();
  // What a publish asks of a workflow: a part goes live only approved, or without review by
  // someone who may, whichever door the publish came through.
  registerWorkflowPublishGate(ctx);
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

export async function registerServices(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions = {}
): Promise<void> {
  // One registration at a time per process. Both boot paths — the
  // instrumentation/Direct API boot and the request path — can arrive while
  // the other is still inside this function, which waits on the migrate lock
  // before it marks itself registered; running twice would connect two
  // adapters and initialise every plugin twice. A caller arriving mid-flight
  // waits for that registration and returns if it succeeded. If it failed,
  // the caller reads the latch AGAIN rather than starting at once: several
  // callers wake from the same failed attempt, the first to resume starts the
  // next one, and every other caller then finds that attempt in flight and
  // waits on it. The retry meets any refusal the failed attempt recorded.
  for (
    let inFlight = globalForReg.__nextly_registrationInFlight;
    inFlight !== undefined;
    inFlight = globalForReg.__nextly_registrationInFlight
  ) {
    await inFlight.catch(() => undefined);
    if (globalForReg.__nextly_isRegistered) return;
  }

  if (globalForReg.__nextly_isRegistered) {
    throw new Error(
      "Services are already registered. Call clearServices() first if you need to re-register."
    );
  }

  // A process that refused to serve after boot migrations keeps refusing, and
  // checking it here — before an adapter is connected — means a refused
  // process does not open a connection on every request only to reach the
  // same refusal at the migration phase.
  assertBootMigrationsNotRefused();

  // Nothing awaits between the loop above finding no attempt in flight and
  // this line publishing one, so no other caller can start an attempt in
  // between.
  await startRegistrationAttempt(config, options);
}

/**
 * Start one registration attempt and publish it as the latch.
 *
 * The latch covers the whole attempt, release included. A failed attempt
 * releases the adapter and the container it populated, and a waiter that
 * resumed as soon as the registration itself rejected would start the next
 * attempt while that release still ran — and the release would clear the new
 * attempt's container. The latch is cleared before the attempt settles, so a
 * waiter resuming from it finds either the next attempt or none.
 */
function startRegistrationAttempt(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): Promise<void> {
  const attempt: Promise<void> = runRegistrationAttempt(
    config,
    options
  ).finally(() => {
    if (globalForReg.__nextly_registrationInFlight === attempt) {
      globalForReg.__nextly_registrationInFlight = undefined;
    }
  });
  globalForReg.__nextly_registrationInFlight = attempt;
  return attempt;
}

/** One registration, releasing what it acquired when it fails. */
async function runRegistrationAttempt(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): Promise<void> {
  // Plugins an earlier registration started and nobody tore down: the one
  // `clearServices()` ended, which empties the container but cannot await a
  // plugin's `destroy`. Their timers and connections are still live, and the
  // registration below starts a second copy of each plugin beside them. Torn
  // down here, in reverse, before any plugin initialises again. After a
  // shutdown or a failed attempt the list is already empty and this runs
  // nothing. Inside the latch, so a caller waiting on this attempt cannot
  // start plugins while the old ones are still being destroyed.
  //
  // With the services they were started with back in the container for the
  // length of it: `clearServices()` emptied the container, and some of what
  // a context offers reads the container itself rather than the context's
  // own resolvers, the jobs behind `ctx.services.jobs` and the audit writer.
  // Recorded as in use while the teardown runs, so a clear arriving while a
  // `destroy` awaits leaves them for the rest of it. Only those are taken out
  // again before this registration fills the container: a service someone
  // registered after the clear is theirs, for this registration to find.
  const cleared = globalForReg.__nextly_clearedServices;
  globalForReg.__nextly_clearedServices = undefined;
  if (cleared !== undefined) {
    globalForReg.__nextly_servicesInTeardown = {
      cleared,
      restored: container.restore(cleared),
    };
  }
  try {
    await destroyRegisteredPlugins();
  } finally {
    const inTeardown = globalForReg.__nextly_servicesInTeardown;
    globalForReg.__nextly_servicesInTeardown = undefined;
    if (inTeardown !== undefined) container.withdraw(inTeardown.restored);
  }
  // Next.js / React version gate, here because every way of starting nextly
  // registers services through `registerServices()`, whose every attempt runs
  // this: `getNextly()`, a route handler's request-path boot and the CLI. nextly imports the supported
  // releases' APIs directly and carries no code for older ones, so an app
  // outside the ranges is refused before an adapter connects, naming each
  // installed version, rather than failing later at whichever API it lacks.
  // After the teardown above, so a refused app never leaves the previous
  // registration's plugins running.
  ensureSupportedFrameworkVersions(config.appRoot ?? process.cwd());
  try {
    await registerServicesOnce(config, options);
  } catch (error) {
    endStartReads();
    // Anything that fails before registration completes leaves a connected
    // adapter and a partly populated container that no `shutdownServices`
    // call will release, because that function acts only on a registered
    // container. Released here so each retry starts from nothing rather than
    // leaking one pool per attempt. An adapter the caller supplied is the
    // caller's to close, so it is left connected.
    await releaseServices({ disconnectAdapter: config.adapter === undefined });
    throw error;
  }
}

/** The registration itself; see `registerServices` for what surrounds it. */
async function registerServicesOnce(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): Promise<void> {
  const {
    transformedConfig,
    transformedPlugins,
    deferredExtends,
    pluginGrants,
    leftAlone,
    aiLock,
    aiQuiet,
  } = await resolveBootConfig(config);
  const {
    unresolvedRelations,
    unresolvedPermissions,
    pluginBootContributions,
  } = validateBootContributions(transformedConfig, transformedPlugins, config);
  // Before any plugin context exists to read them: the dependencies `ctx.db`
  // grants table access by are the ones this boot's plugins declare.
  publishPluginDependencies(transformedPlugins);
  // The media each collection's and Single's own `json` fields declare they
  // name by id: functions, which the registry keeps no copy of, so the usage
  // record reads them from this boot's configuration, a plugin's included.
  publishJsonMediaReferences(transformedConfig);

  const {
    adapter: providedAdapter,
    databasePool,
    storagePlugins,
    imageProcessor,
    logger,
    hookRegistry: providedHookRegistry,
    basePath,
    schemasDir,
    migrationsDir,
    passwordHasher,
  } = transformedConfig;

  // Default to the global hook registry when the boot path didn't supply one.
  // Both production boot paths (init.ts instrumentation + auth-handler.ts
  // request-path) omit `hookRegistry`; only the `createTestNextly` harness
  // passed it. Without a real registry the collection services' hook execution
  // resolves to a stub, so `ctx.services.collections` reads (used by plugin
  // routes — e.g. the redirects lookup + SEO sitemap) throw
  // "executeBeforeOperation is not a function" in production. Defaulting here
  // also ensures sanitization + activity-log "*" hooks register on every boot.
  const hookRegistry = providedHookRegistry ?? getHookRegistry();
  // Remembered so anything that later clears or replaces these registrations --
  // shutdown, and the config reload -- reaches the instance they went into
  // rather than whichever one happens to be global at the time.
  setActiveHookRegistry(hookRegistry);
  // Core's public-address question joins this registry while any plugin
  // keeps an address record (`ctx.publicAddresses.participate`).
  startAddressPhase(hookRegistry);

  // Masked once here, whatever logger the app supplied: every service is
  // handed this one, so no line it writes carries a full email address
  // outside development and test, the app's own logger included.
  const resolvedLogger = maskingServiceLogger(logger ?? consoleLogger);
  const resolvedBasePath = basePath ?? process.cwd();
  // The migration log is kept below the same root as every other generated
  // file: the working directory in an app, a folder of its own for each
  // test harness instance.
  setMigrationLogRoot(resolvedBasePath);

  logRegisteredPlugins(transformedConfig, resolvedLogger);
  for (const warning of leftAloneWarnings(leftAlone)) {
    resolvedLogger.warn?.(warning);
  }

  // Said once per boot, whatever plugins are present: an app on an edge that
  // reports the client, with security.trustProxy unset, rate-limits sign-in
  // without client addresses and nothing else would tell its operator.
  const edgeWarning = edgeProxyWarning(transformedConfig);
  if (edgeWarning) resolvedLogger.warn?.(edgeWarning);
  // Likewise a production start whose limits count in one process's memory:
  // each instance would count a budget of its own, and nothing at the limit
  // can tell whether the site runs one.
  const memoryWarning = limitsInMemoryWarning(
    transformedConfig,
    process.env.NODE_ENV === "production"
  );
  if (memoryWarning) resolvedLogger.warn?.(memoryWarning);
  // Likewise a production start whose config turns the schema builder on,
  // which has no effect there: the operator is told once, at start, rather
  // than finding out from a refused save.
  const builderNotice = showBuilderProductionNotice(
    transformedConfig,
    isProductionRuntime()
  );
  if (builderNotice) resolvedLogger.warn?.(builderNotice);
  // Likewise each configured auth strategy the sign-in limiter cannot ask
  // which account a request names: its sign-ins are limited by email instead.
  for (const warning of unkeyedStrategyWarnings(transformedConfig)) {
    resolvedLogger.warn?.(warning);
  }

  const structure = startStructureOf(config, options);
  // Published before any plugin context is made, so each reads the mode it started in.
  publishRegistrationMode(structure.planOnly ? "plan-only" : "full");

  // ----------------------------------------
  // Layer 1: Create and Connect Adapter
  // ----------------------------------------
  // The RAW configured value goes to the adapter, which validates it itself
  // at the point of interpolation and is the only dialect that reads it.
  const adapter = await resolveAdapter(
    providedAdapter,
    resolvedLogger,
    transformedConfig.db?.postgres?.schema,
    {
      createsSchema: structure.mayDefine,
      ...(databasePool === undefined ? {} : { pool: databasePool }),
    }
  );

  // ----------------------------------------
  // Layer 2: Register Infrastructure
  // ----------------------------------------

  // Extract the adapter's drizzle instance to share with legacy services.
  // This avoids creating a SECOND connection pool via drizzle.ts, which
  // can exhaust cloud database connection limits (e.g., Neon pooler).
  const adapterDrizzleDb = adapter.getDrizzle<DatabaseInstance>();

  container.registerSingleton<DrizzleAdapter>("adapter", () => adapter);
  // Against a database with no Nextly tables, a production start that does
  // not migrate itself refuses, naming `nextly migrate`, before anything else
  // reads a table it would not find. After the registration above, so a
  // refusal releases the adapter. A start with migrations at start asks after
  // them instead, below: they set such a database up.
  await refuseDatabaseNotSetUp(
    adapter,
    structure,
    "before migrations at start"
  );
  // The cache handlers read expiries from this adapter's ledger, and writes
  // made outside a request record theirs into it, for every instance. A
  // stored page is served only once it is published, so it is published as
  // soon as nothing this start does can expire a tag first: here, where the
  // app does not opt into migrations at start, and after them where it does,
  // below. The steps between change no content, and each of their round trips
  // held the admin page's first byte.
  const ledgerAt = ledgerPublicationOf(structure, config);
  publishLedgerIfAt("before the schema reads", ledgerAt, adapter);
  await refuseUnmigratedDatabaseInBuildPhase(adapter);

  // The names an empty database starts its field groups on, one value for the compile below and
  // the setup: its history's (`new-database-naming`). Asked here, where a history whose names
  // cannot be told refuses the start before anything is set up, and only of a start that may set
  // a database up.
  const newSiteFieldGroupNaming = structure.mayDefine
    ? await newSiteNamingAtStart(adapter, resolvedBasePath, transformedConfig)
    : undefined;
  const bootSchema = await prepareBootSchema(
    adapter,
    transformedConfig,
    transformedPlugins,
    resolvedLogger,
    newSiteFieldGroupNaming
  );

  let bootExtensionSchema = bootSchema.schema;

  // Before the migrations and the hold below, and touching no database: the
  // schema lock writes its rows through the table resolver this sets.
  const staticRegistry = await createSchemaRegistry(adapter);

  // Before any step that writes to the database or the registry, the
  // migrations at start included: they would otherwise apply a refused
  // plugin's modules, and the Builder reconcile and the code-first sync below
  // would add its fields and tables before the refusal. Here where no
  // development hold is taken, which is wherever the migrations at start can
  // run; inside that hold otherwise, below, so a development start judges the
  // plugins after any install or uninstall holding the lock has finished.
  await assertBootPluginInstallStates(
    transformedConfig,
    adapter,
    adapterDrizzleDb,
    resolvedLogger,
    bootExtensionSchema,
    "before the hold",
    structure.takesHold
  );

  // Migrations at start, where the app turns them on: `nextly migrate` run by
  // the start, under the one schema lock, before anything of the registry is
  // read. It sets an empty database up as the command does and applies what is
  // pending, so the rest of the start reads what it wrote, as a start after
  // `nextly migrate` does, and writes no bookkeeping or schema itself.
  // The data-loss consent's refusal of those migrations, where it refused
  // them: the start serves through it, and a plugin it leaves behind is
  // refused below (`assertBootPluginSchemaVersions`), naming the consent.
  let consentRefusal: ConsentRefusal | undefined;
  // A plan-only start migrates nothing, whatever the setting.
  const migratedAtBoot = await migrateAtStart(structure, () =>
    withStartRegistrationsSetAside(
      async () =>
        await runBootMigrations(config, transformedConfig, deferredExtends, {
          adapter,
          logger: resolvedLogger,
          onDataLossRefusal: refusal => {
            consentRefusal = refusal;
          },
        })
    )
  );
  // After the migrations at start where they run, which record their
  // expiries through the ledger they lend themselves, on their own
  // transaction, as `nextly migrate` does.
  publishLedgerIfAt("after migrations at start", ledgerAt, adapter);

  // A run that failed before it set the database up leaves it as it was.
  await refuseDatabaseNotSetUp(adapter, structure, "after migrations at start");

  // A production start reads the catalog and the Schema Builder registries
  // once, together, and every step below that asks is answered from that
  // reading (`di/start-reads`): its waits on the database stay few and do not
  // grow with the number of entities. Closed before anything changes either.
  // The stored schema version, read before anything of the registry is: the
  // start's definitions are recorded as loaded at it (`definitionsLoaded`),
  // and a label read after the rows it labels could name a change those rows
  // do not hold. A change landing after it is still seen as a move by the
  // first follow. Both after the migrations at start, which change them.
  const { versionBeforeLoading, definitionsLoaded } = await import(
    "../route-handler/schema-version"
  );
  const definitionsVersion = await versionBeforeLoading(adapter);
  if (structure.productionStart) beginStartReads(adapter);

  // Empty the `globalThis`-pinned widget registries before anything registers
  // into them, so a dev-server hot reload re-registering the same ids never
  // collides with itself while a genuine duplicate within one boot still
  // fails loudly. This is the one place both of Nextly's boot paths funnel
  // through, so it is the one place the reset needs wiring. It runs before the
  // schema hold below: it touches no database, so a start that stops at the
  // lock has still cleared the previous boot's widgets.
  //
  // Deliberately a reset and nothing more. Collection sources are DERIVED from
  // the collection registry, which is registered in Layer 3 and populated by
  // Layer 4's sync -- both after this point -- and which keeps changing
  // afterwards as the Schema Builder creates collections in a running process.
  // `domains/widgets/collection-sources.ts` reads it where the answer is
  // needed. Building them from `transformedConfig.collections` here was the
  // defect: a Builder-authored collection has no config entry at all, so one
  // of the framework's two schema modes had no queryable source.
  resetWidgetRegistries(
    transformedConfig.plugins ?? [],
    transformedConfig.admin?.dashboard,
    transformedConfig.collections
  );

  // Every schema write a development start makes runs inside one hold of the
  // schema lock, waiting for a migration or sync another process is running:
  // the registry's initialisation, which creates the core schema on a new
  // database and a translated entity's missing translation table; the Builder
  // reconcile and the code-first sync, which write registry rows and storage;
  // and the extension tables' preparation. One hold from the first of them to
  // the last, so no other process changes the schema between two of them; the
  // first start's own lock, taken inside it, runs in this claim. Production
  // reaches its schema through migrations and takes no lock here.
  const schemaRegistry = await withDevelopmentStartSchemaLock(
    adapter,
    resolvedLogger,
    async () => {
      // Before anything below reads it: a Schema Builder save the hold waited
      // for may have changed the records the schema hooks were compiled by.
      bootExtensionSchema = await bootSchema.now();
      const completeness = { complete: true };
      const registry = await initializeSchemaRegistry(
        adapter,
        staticRegistry,
        bootExtensionSchema,
        transformedConfig,
        // A production start registers a translated entity without the
        // translation table no migration made; the migrations at start, which
        // ran before this, make it as `nextly migrate` does.
        {
          createMissingCompanions: !structure.productionStart,
          completeness,
          // The names the compile above read a new database's groups on.
          ...(newSiteFieldGroupNaming === undefined
            ? {}
            : { newSiteFieldGroupNaming }),
        }
      );

      // Publish the webhook recording policy from the config INDEPENDENTLY of the
      // schema registry. `registerConfigTablesInResolver` (below) only runs when the
      // registry initialized, but the recording opt-out must hold even in the
      // executeQuery fallback path taken when it does not — otherwise a
      // `webhooks: false` collection (e.g. form submissions) would silently record
      // PII-bearing events despite the opt-out.
      publishWebhookRecordingPolicies(transformedConfig);

      // Inside the hold, before the Builder reconcile and the code-first sync
      // below, which would otherwise add a refused plugin's fields and tables
      // before the refusal; outside it, above, before the migrations at start.
      await assertBootPluginInstallStates(
        transformedConfig,
        adapter,
        adapterDrizzleDb,
        resolvedLogger,
        bootExtensionSchema,
        "inside the hold",
        structure.takesHold
      );

      await publishStoredRecordingPolicies(adapter, transformedConfig);

      const overrides = { differed: false };
      await registerConfigTablesQuietly(
        registry,
        transformedConfig,
        adapter,
        resolvedLogger,
        overrides
      );
      // Recorded once the start's definitions are final, at the version read
      // before the start read any of them, so the first follow does not load
      // them all again: only for a load that registered every definition, and
      // only where the configuration replaced no registry-backed table with
      // other columns (an older build than the one that migrated the
      // registry, say). Otherwise the first follow loads them again from the
      // registry, as before.
      definitionsLoaded(
        adapter,
        definitionsVersion,
        registry !== undefined && completeness.complete && !overrides.differed
      );

      installConfigFieldFunctions(transformedConfig);

      // F8 PR 3: SchemaChangeService + DrizzlePushService DI registration
      // removed. The legacy preview path now uses pipeline/preview.ts +
      // legacy-preview/translate.ts (no DI lookup); the apply path uses
      // applyDesiredSchema (already DI-wired). bumpSchemaVersion is now
      // called directly from the dispatcher's apply handler after a
      // successful pipeline apply (was previously wired via
      // SchemaChangeService.setOnApplySuccess). PR 4 deleted the legacy
      // service classes themselves.

      // F8 PR 5: MigrationJournal — records every pipeline apply
      // (success/failure/abort) into nextly_migration_journal. Construction
      // is dialect-aware: the same DB instance + dialect the adapter wraps.
      await registerMigrationJournal(adapter, resolvedLogger);

      container.registerSingleton<Logger>("logger", () => resolvedLogger);
      container.registerSingleton<NextlyServiceConfig>(
        "config",
        () => transformedConfig
      );
      // Where limits on the limit store contract count: memory by default, the
      // database, or an app's own store, as `rateLimit.store` selects. Built on
      // first use; what it runs on its own stops when the services are released.
      container.registerSingleton<LimitStore>("limitStore", () => {
        const selected = selectLimitStore(
          transformedConfig.rateLimit?.limitStore ?? "memory",
          {
            adapter,
            secret: env.NEXTLY_SECRET,
            maxEntries: transformedConfig.rateLimit?.maxEntries,
          }
        );
        globalForReg.__nextly_closeLimitStore = selected.close;
        return selected.store;
      });
      // Where core's own limits count. An app's store of the older contract keeps
      // serving them, as it did before the limit store existed; without one they
      // count in the selected store, so on the database store every instance
      // counts one budget.
      container.registerSingleton<RateLimitStore>("coreRateLimitStore", () =>
        coreRateLimitStoreFor(
          transformedConfig.rateLimit?.store,
          () => container.get<LimitStore>("limitStore"),
          env.NEXTLY_SECRET
        )
      );
      // Beside the config rather than in it: what the boot granted, decided once
      // when the plugin list was resolved. The auth router builds its plugin
      // contexts from this entry, as `initializePlugins` does from the same value.
      container.registerSingleton<PluginGrants>(
        "pluginGrants",
        () => pluginGrants
      );

      const { mediaStorage, storage } = registerBootMediaStorage(
        storagePlugins,
        resolvedLogger,
        resolvedBasePath,
        transformedConfig.collections ?? []
      );

      // Before any schema work, a database laid out for the other choice of the setting is refused:
      // with it on, the push that follows would plan to drop translatable columns a database laid
      // out before the setting still holds on its main tables; with it off, reads would ask main
      // tables for columns the setting kept per language.
      // At a development start, what the last one recorded of each entity's declaration, read once
      // before any per-entity work, so the reads below can skip what has not changed.
      await readStartFingerprints(
        adapter,
        resolvedLogger,
        transformedConfig,
        bootExtensionSchema?.fingerprint ?? null
      );
      await refuseMixedStorageInConfig(
        adapter,
        transformedConfig,
        // The layout this installation keeps, which no configuration chooses any longer.
        perLanguageStorageEnabled()
      );
      // Every installation keeps its translatable fields per language: the setting no longer
      // chooses a layout, and a site that still sets it is told so.
      warnPerLanguageStorageSetting(
        transformedConfig.perLanguageStorage,
        message => resolvedLogger.warn?.(message)
      );
      // A configured code written the earlier way (`pt_BR`) is read in standard form (`pt-BR`):
      // the start says so, and refuses while rows are still stored under the older spelling.
      await refuseOlderCodesStillStored(
        adapter,
        transformedConfig,
        resolvedLogger
      );

      // ----------------------------------------
      // Layer 3: Domain Service Registrations
      // ----------------------------------------
      const ctx: RegistrationContext = {
        adapter,
        adapterDrizzleDb,
        logger: resolvedLogger,
        config: transformedConfig,
        basePath: resolvedBasePath,
        // The construction a command builds for its rules too (`withRuleContextOf`).
        languages: languageRegistryFor(adapter, transformedConfig),
        schemasDir,
        migrationsDir,
        deferredExtends,
        storage,
        mediaStorage,
        imageProcessor,
        hookRegistry,
        passwordHasher,
      };

      // Reachable by name for the request path, which refreshes it, and for code that asks which
      // languages the site has without a service of its own.
      container.registerSingleton<LanguageRegistry>(
        "languageRegistry",
        () => ctx.languages
      );
      container.registerSingleton<LanguageSettingsService>(
        "languageSettingsService",
        // With the content cache, so a committed change also flushes the cached content reads that
        // were resolved in the previous default language.
        () =>
          new LanguageSettingsService(
            adapter,
            ctx.languages,
            ctx.logger,
            languageChangeContentCache()
          )
      );

      registerDomainServices(ctx);

      // After the services are registered, so the workflows can be judged from
      // inside the reconcile: on the definitions it is about to write, before it
      // writes them, and before the code-first syncs below.
      const judgement = await reconcileBuilderTargets({
        adapter,
        logger: resolvedLogger,
        schemaRegistry: registry,
        transformedConfig,
        transformedPlugins,
        deferredExtends,
        unresolvedRelations,
        unresolvedPermissions,
        beforeWrites: (changedComponents, builder) =>
          judgeWorkflows(
            transformedConfig,
            changedComponents,
            builder,
            resolvedLogger
          ),
        // A production start adds no plugin field to a Builder entity, neither
        // its column nor its registry row: the entity is served as migrated.
        materialize: !structure.productionStart,
        // A development start's own reload warns from the definition file, so
        // the start speaks at once only where that reload is not to come.
        ...(options.start === true && {
          warnOfBuilderProblems: bootApplyEnabled()
            ? ("unless-reloaded" as const)
            : ("now" as const),
        }),
      });

      // The workflows registered, with the Builder entities that fell back to none.
      const workflows = judgement.registered;

      // A production start writes no registry row, no permission and no
      // migration status: it serves the registry `nextly migrate` wrote, and
      // only publishes what the configuration declares in this process.
      if (structure.productionStart) {
        await publishDeclaredCodeFirstEntities(transformedConfig, judgement);
        // Rows behind the build, named from the rows the start already read.
        await reportStartRowsBehindBuild(transformedConfig, resolvedLogger);
      } else {
        await syncCodeFirstEntities(
          adapter,
          resolvedLogger,
          transformedConfig,
          judgement
        );
      }

      // After the boot migrations, which store a new version where they run:
      // the database's schema version against the build's, read once.
      await reportStartSchemaVersion(adapter, adapterDrizzleDb, resolvedLogger);

      // A development start brings review state into line with the workflows it registered, and
      // so does a production start that applied its own migrations, as `nextly migrate` would
      // have. Any other production start reads nothing of the schema, so there `nextly migrate`,
      // the deploy step, does this instead (`followWorkflowsAfterMigrate`).
      if (followsWorkflowsAtStart(structure, migratedAtBoot)) {
        // Review state follows the workflows this boot registered, then approvals given under an
        // earlier definition are withdrawn (`followRegisteredWorkflows`). Not where a Builder
        // registry could not be read: the entities it holds are unknown, and following would remove
        // their review state as though their workflows had been taken away.
        if ((judgement.builderRowsUnread ?? []).length > 0) {
          resolvedLogger.warn?.(
            `Review state was not brought into line with the workflows at this start: ${(judgement.builderRowsUnread ?? []).join(", ")} could not be read. The next start, or \`nextly migrate\`, does it.`
          );
        } else {
          await followRegisteredWorkflows(adapter, workflows.values());
        }
      }

      // The stored language list is read before any plugin starts and before registration publishes:
      // until its first read the registry knows no stored languages, and a plugin's `init` writing
      // through the services, or a request served in that gap, would read a site with languages as
      // one without, sending translated values to the main table. After the boot migrations, so the
      // table exists; a read that fails for any other reason fails the boot.
      // Read together with the plugins' recorded schema versions: neither needs the other.
      await runStartStepsTogether(adapter.getCapabilities().dialect, [
        () => ctx.languages.refresh({ force: true }),
        async () => {
          await assertBootPluginSchemaVersions(
            transformedConfig,
            adapter,
            adapterDrizzleDb,
            resolvedLogger,
            consentRefusal
          );
        },
      ]);

      await prepareExtensionTablesForInit(
        adapter,
        resolvedLogger,
        bootExtensionSchema,
        structure
      );

      return registry;
    },
    // A plan-only start holds no lock: it writes no schema.
    structure.takesHold
  );

  await checkForeignKeysToCodeFirstTables(adapter, bootExtensionSchema);

  assertBootRelationsResolve(schemaRegistry, resolvedLogger);

  // The meta rows, read once for the keys' reseal and the setup token, which
  // each ask of their own rows.
  const metaService = getService("metaService");
  let metaRows: Promise<Record<string, unknown>> | undefined;
  const storedMeta = () => (metaRows ??= metaService.getAll());
  // A plan-only start reseals nothing and issues no token.
  await runStartStepsTogether(
    adapter.getCapabilities().dialect,
    stepsUnlessPlanOnly(structure, [
      // Before any plugin starts, as stored plugin secrets are.
      () =>
        resealKeysUnderCurrentSecret(
          adapter,
          pluginSettingsSecrets(env),
          storedMeta
        ),
      // In production, until the install has an administrator, setup needs a
      // token: an install with none gets one here, printed once to this output.
      async () => {
        if (env.NODE_ENV !== "production") return;
        const { superAdminRoleHeld } = await import(
          "../domains/users/services/last-super-admin"
        );
        const { getDialectTables } = await import("../database/index");
        const { SETUP_TOKEN_META_KEY } = await import(
          "../auth/setup-token/setup-token"
        );
        await issueSetupTokenAtBoot({
          meta: metaService,
          hasAdministrator: () =>
            superAdminRoleHeld(adapter.getDrizzle(), getDialectTables()),
          tokenStored: async () => SETUP_TOKEN_META_KEY in (await storedMeta()),
          logger: resolvedLogger,
        });
      },
    ])
  );

  // ----------------------------------------
  // Layer 7: Initialize Plugins
  // ----------------------------------------
  // Stash the resolved plugins + their contexts so shutdownServices can run
  // destroy() in reverse order (D4).
  // Recorded at the call site rather than inside `initializePlugins`, which
  // returns early when the config declares no plugins -- a record written after
  // that return is skipped exactly when the answer is "none", leaving the
  // previous registration's names in place for a reload to believe.
  // A lifecycle command's boot initialises only its target: see
  // `pluginsToInitialize`. Every other boot initialises every configured plugin.
  // Plugins' own start-up code may change what the start read.
  endStartReads();
  const { pluginsToInitialize } = await import(
    "../domains/schema/ownership/plugin-lifecycle-state"
  );
  globalForReg.__nextly_pluginTeardown = await initializePlugins(
    {
      ...transformedConfig,
      plugins: pluginsToInitialize(transformedConfig.plugins ?? []),
    },
    pluginGrants,
    pluginBootContributions,
    adapterDrizzleDb,
    adapter.getCapabilities().dialect,
    resolvedLogger,
    hookRegistry,
    readyLaterFor(config, options)
  );
  setInitializedPlugins(
    globalForReg.__nextly_pluginTeardown.map(entry => entry.plugin.name)
  );
  // Which plugins take part in keeping public addresses unique, against the
  // set the last start ran with; a plan-only start records nothing.
  await unlessPlanOnly(structure, () =>
    recordBootParticipation(adapter, metaService, storedMeta, resolvedLogger)
  );
  // Which of the started plugins provides each capability, for code that asks
  // a provider at request time: the route helpers ask the page-metadata
  // provider for every page's head. From the same list, so a plugin that never
  // ran its `init` is never the one asked.
  // The AI lock is recorded at the same point, once, from the sources the
  // start copied before any `setup` ran, so no `setup` or `init` that changed
  // `NEXTLY_AI` or the config's `ai` since can lift it.
  recordCapabilityProviders(
    globalForReg.__nextly_pluginTeardown.map(entry => entry.plugin),
    { ai: transformedConfig.ai, aiLock }
  );
  // Beside the lock, the plugins this start kept quiet for it, so the AI
  // status names them for the rest of the boot without judging them again.
  recordAIQuietPlugins(aiQuiet);
  // The AI tasks the same started plugins declare, recorded for the AI
  // contract from what the start checked before any database work: a plugin
  // that did not start declares none, and nothing its `init` changed since is
  // read again.
  recordStartedAITasks(
    pluginBootContributions.aiTasks,
    globalForReg.__nextly_pluginTeardown.map(entry => entry.plugin.name)
  );

  // ----------------------------------------
  // Layer 8: Register Global Sanitization + Activity Log Hooks
  // ----------------------------------------
  if (hookRegistry) {
    registerGlobalHooks(
      hookRegistry,
      transformedConfig,
      transformedPlugins,
      resolvedLogger
    );
  }

  // now Payload-style: an auth-gated POST route in the project's app
  // (templates/blog/src/app/admin/api/seed/route.ts) imports the seed
  // function directly and runs it on user action. This eliminates an
  // ordering-fragile pre-init pathway that silently failed if the
  // cached singleton was bootstrapped before the boot-time seed
  // attempted to run. System bootstrap (permissions table) still
  // happens automatically — see permission-seed-service.

  bindDirectApi();

  // No boot-migrations gate is opened here. Migrations ran at Layer 6.5,
  // before this flag, and `runProdMigrationsIfEnabled` opens and settles the
  // gate itself — so by the time registration publishes, the gate is either
  // settled or refused, never pending.

  globalForReg.__nextly_isRegistered = true;
  // Work a plugin started during the boot without awaiting it (an address
  // catch-up, say) waits for this moment rather than failing before it.
  announceServicesRegistered();

  // Re-point the handler store at the TRANSFORMED plugin list, and only now.
  //
  // `createDynamicHandlers` stores the raw config when the route module is
  // imported, which is the earliest the config exists but is before any `setup`
  // transformer has run — so the public admin-meta endpoint, which reads that
  // store without initializing services, was describing plugins as their author
  // declared them rather than as they boot. A plugin a transformer enables was
  // reported disabled while its routes were mounted.
  //
  // AFTER the registered flag, not beside the transform that produced the list,
  // because this metadata claims a runtime that only exists once registration
  // has succeeded. Published early, a failure in adapter connection, schema
  // synchronisation or plugin init would leave the endpoint reporting routes as
  // active for a boot that never mounted them — and admin-meta deliberately
  // bypasses service initialisation, so nothing downstream would correct it.
  //
  // Unconditional: a config whose transformers removed every plugin must clear
  // the store rather than leave the author's raw list standing there.
  // The WHOLE transformed config, not a hand-picked field list. A `setup`
  // transformer may add a top-level collection or single as well as change the
  // plugin list, and the permission fold decides whether a `publish`
  // declaration names an entity — so anything left out here silently leaves the
  // endpoint folding against the raw route config for that field.
  setBootedConfig(transformedConfig);

  // Every translated entity's translation table resolved in the background, so
  // a write inside a caller's own transaction finds the verdict it can only
  // read (see `init/warm-companion-readiness`). Not awaited: a cold start does
  // not wait for one probe per translated entity. The services' teardown stops
  // it, and waits for a read under way, before the connection closes.
  startCompanionReadinessWarmUp({
    adapter,
    registries: {
      collections: getService("collectionRegistryService"),
      singles: getService("singleRegistryService"),
      fieldGroups: getService("fieldGroupRegistryService"),
    },
    logger: resolvedLogger,
  });

  // Every scheduled release holding a document of a collection or Single with a workflow attached
  // is checked again now that review state follows this boot's workflows: approvals a change of
  // definition withdrew, here or in `nextly migrate`, and a workflow attached for the first time,
  // leave nothing else to signal from. Last, once the services are registered and the boot is
  // published, as the checks resolve them; a stop it cannot make is logged, never failing the boot.
  // A plan-only start stops no release.
  await unlessPlanOnly(structure, () => recheckReleasesInWorkflowScopes());
}

// ============================================================
// Registration Phases
// ============================================================

/** The plugin extends deferred to Builder entities by the contribution fold. */
type DeferredExtends = ReturnType<
  typeof applyPluginSchemaContributionsDeferred
>["deferredExtends"];

/** The boot's config after plugin `setup` transformers and the fold. */
interface ResolvedBootConfig {
  transformedConfig: NextlyServiceConfig;
  transformedPlugins: PluginDefinition[];
  deferredExtends: DeferredExtends;
  /** What `resolveBootPlugins` granted the plugins of `transformedConfig`. */
  pluginGrants: PluginGrants;
  /** Configured types a plugin scope left as they were; warned of at boot. */
  leftAlone: LeftAloneExtend[];
  /** The AI lock's sources, copied before any plugin's `setup` ran. */
  aiLock: AILockSources;
  /** The plugins the lock keeps quiet, as `resolveBootPlugins` judged them. */
  aiQuiet: AIQuiet;
}

/**
 * Resolve, transform and re-resolve the plugin list, fold the plugins'
 * declarative schema contributions into the config, and re-derive the
 * settings a transformer may have changed.
 */
async function resolveBootConfig(
  config: NextlyServiceConfig
): Promise<ResolvedBootConfig> {
  assertNoLegacyFieldGroupKey(config, "registerServices");

  // ----------------------------------------
  // Layers 0a/0b: resolve, transform and re-resolve the plugin list
  // ----------------------------------------
  const {
    config: transformedSetupConfig,
    grants: pluginGrants,
    aiLock,
    aiQuiet,
  } = await resolveBootPlugins(config);
  const transformedPlugins = transformedSetupConfig.plugins ?? [];

  // ----------------------------------------
  // Layer 0c: Fold declarative plugin schema contributions
  // ----------------------------------------
  // Merge `contributes.{collections,singles,components}` into the config so the
  // downstream registry/sync/migration machinery treats them like ordinary
  // code-first entities. Runs over ALL resolved plugins (incl. disabled ones,
  // whose schema still applies) and fails fast on plugin-involved slug
  // collisions. The CLI applies the SAME fold (config-loader.ts) so both paths
  // agree. `extend`/relation targets that aren't code/plugin entities are
  // DEFERRED here (candidate Builder-made collections) and finalized after the
  // DB is reachable below — this is how extending/relating to a Builder
  // collection works.
  //
  // Published before the fold, because the fold already decides where translatable values are
  // stored: a transform of another plugin's entity is refused when it changes that. The schema
  // registry registers no table before this either, and the choice is made here once: a reload
  // refuses to change it. A site restarted over the database it laid out would otherwise register
  // its tables as if the setting were off, naming translatable columns its main tables lack.
  const {
    config: contributedConfig,
    deferredExtends,
    leftAlone,
  } = applyPluginSchemaContributionsDeferred(
    transformedSetupConfig,
    transformedPlugins
  );

  return {
    transformedConfig: withResolvedPreview(
      withEffectiveEmailRetention(contributedConfig)
    ),
    transformedPlugins,
    deferredExtends,
    pluginGrants,
    leftAlone,
    aiLock,
    aiQuiet,
  };
}

/**
 * The config with its flattened `emailRetention` re-resolved from the
 * TRANSFORMED nested block, because a `setup` transformer may have replaced
 * it. The flattened `emailRetention` was computed by `sanitizeConfig` BEFORE
 * any transformer ran, so a plugin returning
 * `email: { ...config.email, retention: false }` left the two representations
 * disagreeing — and every reader takes the flattened one, so the plugin's
 * keep-forever decision was silently overruled by the original 90-day default.
 *
 * UNCONDITIONAL when a nested block exists, and that is the whole point. An
 * earlier version only recomputed when the flattened field was ABSENT, which
 * is exactly backwards: on the ordinary `defineConfig()` path sanitization
 * always populates it, so the guard was false precisely in the case the
 * recomputation exists for. A derived value has to be recomputed wherever its
 * SOURCE can change, not wherever it happens to be missing.
 *
 * The cost is that an `emailRetention` passed directly to `registerServices`
 * alongside an `email` block is superseded by that block. The nested form is
 * the one a transformer can speak for, and a caller supplying both has stated
 * the same setting twice.
 */
function withEffectiveEmailRetention(
  config: NextlyServiceConfig
): NextlyServiceConfig {
  if (config.email === undefined) return config;
  return {
    ...config,
    emailRetention: emailRetentionAfterTransform(
      config.email,
      config.emailRetention
    ),
  };
}

/**
 * The config with its preview mount resolved HERE, on the transformed config,
 * for the reason `withEffectiveEmailRetention` gives and for one more: this is
 * the object the container serves, so it is the only value a link is ever
 * built from. A `setup` transformer may add or replace `preview`, and a check
 * that ran before them would vouch for a mount the plugin then changed — the
 * same shape as the `emailRetention` divergence.
 *
 * It normalises as well as validates, so the mount the container carries is
 * the mount the link uses, rather than two readings of one string that a
 * trailing slash can separate. An invalid one stops the boot, where whoever
 * can fix the configuration is still the person reading the message — rather
 * than at an editor's click, where they are not.
 */
function withResolvedPreview(config: NextlyServiceConfig): NextlyServiceConfig {
  if (config.preview === undefined) return config;
  return {
    ...config,
    preview: {
      ...config.preview,
      route: resolvePreviewRoute(config.preview),
    },
  };
}

/** What the pre-connection validation leaves for the boot to settle later. */
interface ValidatedBootContributions {
  unresolvedRelations: ReturnType<typeof collectUnresolvedRelationTargets>;
  unresolvedPermissions: ReturnType<typeof collectUnresolvedPermissionTargets>;
  pluginBootContributions: PluginBootContributions;
}

/**
 * Validate everything the plugins contribute that can be judged before the
 * adapter connects, and register their field types.
 */
function validateBootContributions(
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  /** The configuration as the app declares it, before the plugins' setups. */
  declaredConfig: NextlyServiceConfig
): ValidatedBootContributions {
  // Collect every relationTo (code + plugin) that doesn't resolve to a merged
  // collection (or core target); require dependsOn for cross-plugin
  // relations. Builder-target relations stay in `unresolvedRelations` and are
  // finalized once Builder slugs are loaded from the DB (below).
  const unresolvedRelations =
    collectUnresolvedRelationTargets(transformedConfig);
  validateCrossPluginRelations(transformedPlugins);

  // Fail fast on invalid plugin-declared custom permissions. Validation
  // only here; the list is re-derived + seeded in runPostInitTasks.
  //
  // A plugin's settings permission is checked against the same list now,
  // before the adapter connects, so a misspelt or foreign one stops the boot
  // before first-run setup writes any schema. Only the Schema Builder's
  // entities are unknown here; `reconcileBuilderTargets` asks again once
  // they are loaded, for a lifecycle permission on one of them.
  assertSettingsPermissionsOwned(
    transformedPlugins,
    collectCustomPermissions(transformedConfig, transformedPlugins),
    []
  );
  // And each plugin Inbox kind's audience: a permission the site doesn't
  // have would boot, and the kind would reach nobody but super admins. Asked
  // of the config's entities only: a Schema Builder collection can be deleted
  // while the site runs, so no plugin's kind may be addressed by one.
  assertNoticeAudiencesExist(transformedPlugins, {
    collections: transformedConfig.collections,
    singles: transformedConfig.singles,
    core: SYSTEM_PERMISSIONS,
    collected: collectCustomPermissions(transformedConfig, transformedPlugins),
  });

  // The half of that check the config cannot answer. A CRUD action on a
  // resource the config does not define may name a Schema Builder collection,
  // whose permissions the seeder owns — or a resource the plugin owns
  // outright, which is ordinary and legal. Only the database tells them apart,
  // so the verdict waits for Builder slugs, the same way relation targets do.
  const unresolvedPermissions = collectUnresolvedPermissionTargets(
    transformedConfig,
    transformedPlugins
  );

  // Fail fast on a collection, or a Single, that opens in a view it does not
  // have: every link to it would lead nowhere. Asked of the merged
  // configuration against every plugin's views, disabled ones included.
  assertOpensIn(
    transformedConfig.collections,
    transformedPlugins,
    transformedConfig.singles
  );

  // Fail fast on role-bundle collisions. Validation only here; roles are
  // re-derived + seeded (resolving permission slugs→ids) in runPostInitTasks.
  collectRoles(transformedConfig, transformedPlugins);

  // Fail fast on contributed routes: a path or method that cannot be served,
  // an option that cannot mean what it says, or a collision. The fold is
  // pure, so it runs here, before the adapter connects — boot migrations, extension-table
  // creation and code-first syncs all run before `initializePlugins`, and a
  // configuration the boot is going to refuse must not change the database
  // first. The results are handed to `initializePlugins` rather than folded
  // again there.
  const pluginBootContributions: PluginBootContributions = {
    routes: collectPluginRoutes(transformedPlugins),
    // A proxy handler with no name or no `handle` fails the boot here too.
    proxy: collectProxyHandlers(transformedPlugins),
    // Fail fast on an AI task no run could complete (no name, a name taken
    // twice in one plugin, no input or output shape, no known role), for the
    // same reason. What this checks is what the start records, once the
    // plugins that start are known (`recordStartedAITasks`).
    aiTasks: collectAITasks(transformedPlugins),
  };

  registerPluginFieldTypes(transformedPlugins);

  // The app's own entities, judged by the rules that judge each one, as every command's load
  // judges them (`configurationProblems`), in the form the plugins' setups left them. Here, now
  // that the field types are registered and before any check below throws on one problem, so
  // the start names them all. An entity declared through `define*` stops the start before the
  // adapter connects. One written as a plain object was never judged at the start before: a
  // site serving one is told of each problem, with where and what to do, and starts as it did;
  // every command refuses it. A plugin's contributions keep the checks of their own type below.
  const problems = configurationProblems(declaredConfig, transformedConfig);
  // Refused for an entity declared through `define*`, and for any rule across entities, which
  // `defineConfig` refused at import before.
  if (
    problems.some(
      problem => problem.declaredByDefine || problem.crossEntity === true
    )
  ) {
    throw NextlyError.validation({
      errors: problems.map(({ path, code, message }) => ({
        path,
        code,
        message,
      })),
      logContext: { reason: "config-invalid" },
    });
  }
  for (const problem of problems) {
    (transformedConfig.logger ?? consoleLogger).warn(
      `[Nextly] Configuration problem at ${problem.path}: ${problem.message} Every nextly command refuses this configuration until it is fixed.`
    );
  }

  // Fail fast on a public address that breaks the template rule, or two
  // Singles at one address. Asked of the merged configuration, since a
  // plugin's types reach it without passing through `defineCollection` or
  // `defineSingle`, and a plugin must not take a page the site declares.
  // After the app's entities are judged, so a `define*` entity's address is
  // refused with its other problems rather than alone.
  assertConfiguredPublicAddresses(transformedConfig);

  // Now that the registry is populated, each plugin field type gets to check the
  // declarations that use it. A plugin's own contributions are raw configs — its
  // type is not registered when its module is evaluated, so they cannot go
  // through `defineCollection` — and nothing else on this path validates them.
  //
  // Only the type's own rules run, never the general config validators: those
  // would newly refuse pre-existing declarations that boot fine today, whereas a
  // rule that can fire here has to have been written against a field type in
  // this same process.

  assertPluginFieldDeclarations(transformedConfig);

  return {
    unresolvedRelations,
    unresolvedPermissions,
    pluginBootContributions,
  };
}

/**
 * Register plugin custom field types BEFORE schema sync, so the DDL
 * classifier (classifyFieldKind) maps each custom type to its storage
 * primitive. Declarative + schema-affecting, so registered for ALL plugins
 * (incl. disabled ones, whose schema still applies). Clear-and-rebuild per
 * boot; fail-fast on collision.
 */
function registerPluginFieldTypes(plugins: PluginDefinition[]): void {
  // A type's declared settings are checked before any type is registered, so
  // a malformed list refuses boot naming the plugin, not a panel control later.
  assertFieldTypeSettings(plugins);
  clearFieldTypes();
  for (const fieldTypePlugin of plugins) {
    for (const fieldType of fieldTypePlugin.contributes?.fieldTypes ?? []) {
      registerFieldType(withoutDisabledBehavior(fieldType, fieldTypePlugin));
    }
  }
}

/**
 * Name the boot's plugins, and warn about any without a description, and in
 * development about a landing a plugin or the site names wrongly or leaves
 * out, and about what a plugin's panel declares that the admin is not sent.
 */
function logRegisteredPlugins(
  transformedConfig: NextlyServiceConfig,
  logger: Logger
): void {
  if (!transformedConfig.plugins || transformedConfig.plugins.length === 0) {
    return;
  }
  const pluginNames = transformedConfig.plugins.map(p => p.name).join(", ");
  logger.info?.(`Registered plugins: ${pluginNames}`);

  // Beside the line that names them, because that line is the symptom: a
  // plugin with no description is one the admin can only ever show by its
  // package specifier. Warned rather than thrown — the omission is the
  // plugin author's and breaks nothing, and an operator cannot fix a
  // third-party package from their own config.
  warnUndescribedPlugins(transformedConfig.plugins, logger);
  // Beside it for the same reason: a malformed person's-menu item is left
  // out of the menu without a word otherwise.
  reportUserMenuItemProblems(transformedConfig.plugins, logger);
  // And which well-formed ones the admin moves to Help, past the menu's two.
  reportUserMenuOverflow(
    transformedConfig.plugins,
    transformedConfig.admin?.pluginOverrides,
    logger
  );

  // Once per start, here rather than in the admin metadata, which is built on
  // every request. Reported in development only and never thrown: the value
  // is already ignored everywhere, and a rail item that opens a menu item
  // still works.
  reportPluginLandingWarnings(
    transformedConfig.plugins,
    transformedConfig.admin?.pluginOverrides,
    process.env.NODE_ENV,
    logger
  );
  // And what a plugin's panel declares that the admin is not sent or can
  // never draw: a menu item for a page it does not register, a group, count
  // or badge naming nothing it declares or owns. Reported as the landing is,
  // for the same reasons, through the host's own logger.
  reportPluginPanelWarnings(
    transformedConfig.plugins,
    process.env.NODE_ENV,
    logger
  );
}

/**
 * Layer 1.5: Compile the extension schema and publish it, with the
 * PostgreSQL schema it is published under.
 *
 * BEFORE `initializeSchemaRegistry`, which runs first-run setup on a fresh
 * database — and first-run pushes a table list, not a diff. An active schema
 * published after it would be too late: the tables would be compiled, owned,
 * and absent from the only push that database ever gets.
 *
 * It is also before every later consumer, all of which read
 * `getActiveExtensionSchema`: the push pipeline's merge, the runtime
 * registry, the migrate refusal and drop protection. None of them can
 * populate it, and until something did, the whole extension surface
 * validated correctly and created nothing.
 */
async function prepareBootSchema(
  adapter: DrizzleAdapter,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger,
  /** The names an empty database starts its field groups on, as its setup does. */
  newSiteFieldGroupNaming: "legacy" | "current" | undefined
): Promise<{
  schema: ExtensionSchema | undefined;
  /** The schema as it is now, published again if it is another (`compiledForNow`). */
  now(): Promise<ExtensionSchema | undefined>;
}> {
  // The dialect is read defensively because an adapter that cannot report one
  // is a boot that is going to fail regardless, and it must fail at the step
  // that actually needs a database rather than here. Only the CAPABILITY read
  // is guarded: a genuine compile error still throws, because a plugin whose
  // tables silently did not compile is the failure this whole layer exists to
  // prevent.
  const bootDialect = (
    adapter as {
      getCapabilities?: () => { dialect?: "postgresql" | "mysql" | "sqlite" };
    }
  ).getCapabilities?.()?.dialect;

  // Guarded by the same defensive dialect read, so an adapter that cannot
  // report one still fails at the step that needs a database rather than
  // here — which is also after the widget reset, the ordering that reset
  // relies on.
  if (bootDialect === undefined) {
    return { schema: undefined, now: () => Promise.resolve(undefined) };
  }

  publishBootPostgresSchema(adapter, bootDialect, transformedConfig, logger);
  // Before first-run setup and the development push, either of which would
  // build a second, empty installation in a schema the setting was moved to.
  if (bootDialect === "postgresql") {
    await assertInstallationInConfiguredSchema(
      adapter.getDrizzle(),
      activePostgresSchema()
    );
  }

  // Held rather than only published: first-run is reached through a dynamic
  // import, which a bundler may resolve to a second instance of the module
  // holding the active-schema map — so it read an empty map while this call
  // had just filled one. Passing the value makes the boot path independent of
  // how the two modules happen to be resolved.
  // Each field group's stored table, so a contribution to a group attaches to the table the group
  // is in: `fg_<slug>` on a site whose field-group storage was migrated. Read only where a plugin
  // or the app declares an extension schema: with none, the compile below reads no seed, and the
  // three catalog and registry reads would be waits the start makes for nothing.
  const { declaredFieldGroupStorage } = await import(
    "../domains/field-groups/services/field-group-stored-tables"
  );
  const fieldGroups = declaresExtensionSchema({
    plugins: transformedPlugins,
    config: transformedConfig,
  })
    ? await declaredFieldGroupStorage(
        adapter,
        transformedConfig.fieldGroups,
        newSiteFieldGroupNaming
      )
    : undefined;
  const input = {
    ...(fieldGroups === undefined
      ? {}
      : {
          fieldGroupTables: fieldGroups.tables,
          fieldGroupTypeColumns: fieldGroups.typeColumns,
        }),
    dialect: bootDialect,
    // The transformed list, like everything else from Layer 0b down: a
    // plugin a `setup` transformer added declares tables too, and the
    // development push, `ctx.db`, production migrations and the CLI must all
    // see the same set.
    plugins: transformedPlugins,
    config: transformedConfig,
    // The connected server's limits, so a declared check it will not enforce
    // or an expression index it cannot build is refused at the compile,
    // before the push applies anything.
    server: adapter.getCapabilities(),
    logger,
  };
  // With a collection handed to the Schema Builder as its record has it, in development.
  const publish = async (compiled: StartSchema): Promise<StartSchema> => {
    await compileAndPublishExtensionSchema(input, () =>
      Promise.resolve(compiled.schema)
    );
    return compiled;
  };
  let compiled = await publish(await compileForStart(adapter, input));
  return {
    schema: compiled.schema,
    async now() {
      const current = await compiledForNow(adapter, input, compiled);
      if (current !== compiled) compiled = await publish(current);
      return compiled.schema;
    },
  };
}

/**
 * The PostgreSQL schema, published as soon as the dialect is known because
 * the warning depends on it: MySQL and SQLite have no schema namespace, and
 * a config shared across dialects must not have to branch. Everything
 * downstream — drizzle-kit's introspection filter above all — reads this one
 * answer, so the pipeline cannot compare a namespace the adapter is not
 * writing to.
 *
 * BEFORE `initializeSchemaRegistry` for the same reason as the extension
 * schema: first-run setup introspects to decide what to create, and
 * introspecting `public` while the adapter writes to another schema finds
 * whatever else lives in `public` — another installation's core tables, say
 * — and creates nothing in the schema this installation actually uses.
 */
function publishBootPostgresSchema(
  adapter: DrizzleAdapter,
  bootDialect: "postgresql" | "mysql" | "sqlite",
  transformedConfig: NextlyServiceConfig,
  logger: Logger
): void {
  const postgresSchema = resolvePostgresSchema(
    transformedConfig.db?.postgres?.schema,
    bootDialect,
    message => logger.warn?.(message)
  );
  // Checked rather than reconfigured: an adapter the application passed in
  // is its own object, and one built from the environment was handed this
  // same value, so only a caller-supplied adapter can disagree.
  if (bootDialect === "postgresql") {
    assertAdapterPostgresSchema(
      postgresSchema,
      adapter.getConfiguredSchema?.()
    );
  }
  setActivePostgresSchema(postgresSchema);
}

/**
 * Layer in the registry-stored webhook recording opt-outs, and register how
 * that read is repeated.
 */
async function publishStoredRecordingPolicies(
  adapter: DrizzleAdapter,
  transformedConfig: NextlyServiceConfig
): Promise<void> {
  // Then layer in the registry-stored opt-outs. Builder-authored collections and
  // singles have no code-first config to publish from, so without this read their
  // switch would hold only for the process that set it and every restart would
  // silently resume recording. Runs second and skips config-owned slugs, so live
  // code always outranks a stored row.
  const configOwnedSlugs = {
    collections: collectSlugs(transformedConfig.collections),
    singles: collectSlugs(transformedConfig.singles),
  };
  // At a production start, from its one reading of the registries.
  await publishStoredWebhookRecordingPolicies(
    adapter,
    configOwnedSlugs,
    startRegistryNow()
  );

  // Register how that read is repeated. The stored decisions are a snapshot, and
  // a toggle applied on one instance only updates that instance's map; without a
  // refresher a sibling in a multi-instance deployment would keep recording a
  // collection someone opted out of elsewhere until it restarted. The gate
  // schedules this out of band on a stale read, never inline on the write path.
  setStoredRecordingRefresher(() =>
    publishStoredWebhookRecordingPolicies(adapter, configOwnedSlugs)
  );
}

/** One config entity's fields, as `replaceFieldFunctions` takes them. */
function fieldFunctionSource<
  Kind extends "collection" | "single" | "fieldGroup",
>(
  kind: Kind,
  entity: unknown
): { kind: Kind; slug: string; fields: unknown[] } {
  return {
    kind,
    slug: (entity as { slug?: string }).slug ?? "",
    fields: (entity as { fields?: unknown[] }).fields ?? [],
  };
}

/**
 * The function-bearing half of the live config, installed the same way a
 * reload installs it: one replacement built from the whole config.
 *
 * Outside the resolver gate, deliberately. That gate is about runtime
 * TABLES, and it has a supported failure path where the registry is absent;
 * registering in there meant a caller's `access` rules, hooks, validators
 * and function defaults silently did not exist whenever it took that path.
 * None of this needs a schema registry to be true.
 */
function installConfigFieldFunctions(
  transformedConfig: NextlyServiceConfig
): void {
  replaceFieldFunctions([
    ...(transformedConfig.collections ?? []).map(entity =>
      fieldFunctionSource("collection", entity)
    ),
    ...(transformedConfig.singles ?? []).map(entity =>
      fieldFunctionSource("single", entity)
    ),
    ...(transformedConfig.fieldGroups ?? []).map(entity =>
      fieldFunctionSource("fieldGroup", entity)
    ),
  ]);
}

/** The Builder entities as the registry tables hold them. */
type BuilderEntities = Awaited<ReturnType<typeof loadBuilderEntities>>;

/** What reconciling plugin contributions onto Builder entities needs. */
interface BuilderReconcileArgs {
  adapter: DrizzleAdapter;
  logger: Logger;
  schemaRegistry: SchemaRegistry | undefined;
  transformedConfig: NextlyServiceConfig;
  transformedPlugins: PluginDefinition[];
  deferredExtends: DeferredExtends;
  unresolvedRelations: ReturnType<typeof collectUnresolvedRelationTargets>;
  unresolvedPermissions: ReturnType<typeof collectUnresolvedPermissionTargets>;
}

/**
 * Finalize the deferred Builder-lane targets now the DB is reachable.
 * Builder/UI entities live in the dynamic_* registry tables (loaded by
 * `loadDynamicTables`), not in `config`, so their slugs weren't knowable
 * at fold time. A plugin extend/relation targeting a Builder collection
 * resolves here. The runtime now RECONCILES (not just existence-checks) so the
 * dev-push path converges with `migrate`: each active plugin's fields are
 * merged onto its Builder target (tagged source:"plugin"/locked) and the
 * columns materialized via the same add-only apply dev-push already uses;
 * stale plugin fields (owning plugin removed) are stripped from the registry
 * row, leaving the physical column orphaned (data-safe). A target in NEITHER
 * code/plugin NOR the Builder set is unresolved (handled per strict/graceful).
 */
async function reconcileBuilderTargets<T>(
  args: BuilderReconcileArgs & {
    /** Runs once the merged definitions are known, before any is written. */
    beforeWrites: (
      changedComponents: ReadonlyArray<ReconciledBuilderEntity>,
      /** The Builder's collections and Singles as the workflows registry judges them. */
      builder: {
        collections: BuilderWorkflowTarget[];
        singles: BuilderWorkflowTarget[];
        /** The configuration as code still owns it (`workflowSidesOf`). */
        code: NextlyServiceConfig;
        /** The Builder registries this start could not read (`unreadRegistries`). */
        unread: readonly string[];
      }
    ) => Promise<T>;
    /**
     * Whether the plugin fields merged onto Builder entities are added to
     * their tables and registry rows. False at a production start, which
     * serves each entity as the database holds it.
     */
    materialize: boolean;
    /**
     * When a start says what is wrong in the Builder's definitions it serves
     * (`warnOfBuilderProblemsAtStart`); absent for a command's registration.
     */
    warnOfBuilderProblems?: "now" | "unless-reloaded";
  }
): Promise<T> {
  const { adapter, logger, transformedConfig } = args;
  // Always reconcile (no outer guard) so a REMOVED plugin's stale fields are
  // stripped on the next boot even when this boot has no deferred
  // extends. The reconcile is a pure read+transform; the `changed` filter
  // below keeps a plugin-free or unchanged boot write-free (no registry
  // writes, no DDL, no apply-helper imports) — the byte-for-byte no-op path.
  const builderEntities = await loadBuilderEntities(
    adapter,
    startRegistryNow()
  );

  assertRegisteredKeepTheirKind(transformedConfig, builderEntities);

  // The configuration's addresses, judged by the one address rule before the boot writes
  // anything. Only an address no registry row holds, and whose table does not exist yet, is new
  // and judged, against every address used; an existing entity keeps its address, whatever the
  // rule now says of it. A collection a demote handed to the Schema Builder is judged by its
  // record alone: the code entry still in the configuration is ignored, as the schema roads ignore
  // it (`configTheCodeOwns`), so an edit to it cannot stop the start.
  const configuredByCode = configTheCodeOwns(
    transformedConfig,
    builderEntities.collections
  );
  // From the rows just read, so nothing is read for it; it warns and never refuses. A collection
  // handed to the Schema Builder is the Builder's, whatever code entry is still there.
  if (args.warnOfBuilderProblems !== undefined) {
    warnOfBuilderProblemsAtStart({
      entities: builderEntities,
      code: configuredByCode,
      logger,
      when: args.warnOfBuilderProblems,
    });
  }
  await assertConfiguredAddresses(configuredByCode, builderEntities, table =>
    tableExistsAtStart(adapter, table)
  );
  // Their sibling fields, by the one sibling rule and as early: a pair an entity's registry row
  // does not hold is new and refused; one it holds keeps working.
  await assertConfiguredSiblingFields(
    configuredByCode,
    builderEntities,
    table => adapter.tableExists(table)
  );

  // A plugin's settings permission has to be one it owns, which is the
  // collector's answer for the config's entities and the seeder's for the
  // Builder's — so it is asked as soon as both are known, and before anything
  // below writes a registry row or runs DDL for a configuration this would
  // refuse.
  assertSettingsPermissionsOwned(
    args.transformedPlugins,
    collectCustomPermissions(transformedConfig, args.transformedPlugins),
    builderEntitySlugsOf(builderEntities)
  );

  // 🔴 One slug belongs to one KIND, and this is the first point in the boot
  // that can see both sides of it: the fold refused a plugin taking a slug
  // the config's own entities hold, but the Builder's entities live in the
  // `dynamic_*` tables and were unknowable then. Refused here rather than at
  // registration, where whichever of the two registers second is rejected by
  // a message naming neither the other kind nor its owner -- and where, for
  // a permission named `read-<slug>` and a code rule resolved by slug alone,
  // the install would be ambiguous even if both could be stored.
  const { entities, unresolved, leftAlone } = reconcileBuilderContributions(
    args.deferredExtends,
    builderEntities
  );

  if (unresolved.length > 0) {
    handleUnresolvedExtends(unresolved, transformedConfig, logger);
  }
  for (const warning of leftAloneWarnings(leftAlone)) logger.warn?.(warning);

  // A field extended onto a Builder-owned entity is not in the transformed
  // config — it was deferred until the Builder set could be read — so the
  // earlier pass never saw it. Checked here, before the columns below are
  // materialized and persisted. Mapped key by key rather than passed whole:
  // the reconciled shape still calls its field groups `components`, and a
  // structural mismatch would silently skip them.
  assertPluginFieldDeclarations({
    collections: entities.collections,
    singles: entities.singles,
    fieldGroups: entities.components,
  });
  // A field extended onto a Builder entity joins that entity's fields, so a pair it would make
  // with one already there is judged against the entity's registry row, before anything below
  // writes. A pair sharing a stored value is refused even where the row already holds it: the start
  // stops, and the way out is to rename one of the two in the Builder's definition file, then
  // `nextly migrate:create` and `nextly migrate`.
  await assertConfiguredSiblingFields(
    {
      collections: entities.collections,
      singles: entities.singles,
      fieldGroups: entities.components,
    },
    builderEntities,
    table => adapter.tableExists(table)
  );
  // Field groups placed in a cycle, judged over code and the Builder's field groups as this start
  // reconciled them, plugin extensions included, before anything below writes.
  judgeFieldGroupCyclesAtStart({
    code: transformedConfig.fieldGroups ?? [],
    registered: entities.components ?? [],
    stored: builderEntities.components ?? [],
    warn: message => logger.warn(message),
  });

  // Only touch the DB for entities whose merged field set actually differs
  // from what's persisted — keeps an unchanged/plugin-free boot write-free and
  // skips the apply-helper imports entirely.
  const dialect = adapter.getCapabilities().dialect;
  const changed: ChangedBuilderEntities = {
    collections: changedBuilderEntities(
      entities.collections,
      builderEntities.collections
    ),
    singles: changedBuilderEntities(entities.singles, builderEntities.singles),
    components: changedBuilderEntities(
      entities.components,
      builderEntities.components
    ),
  };

  // The Builder's own collections and Singles, each with the fields this start reconciled for it
  // (plugin extensions included) and the workflow its row names.
  const reconciledFields =
    (reconciled: ReadonlyArray<ReconciledBuilderEntity>) => (slug: string) =>
      reconciled.find(entity => entity.slug === slug)?.fields;
  // The code's side as code still owns it, a collection handed to the Builder left out of it.
  const sides = workflowSidesOf(transformedConfig, builderEntities, {
    collections: reconciledFields(entities.collections),
    singles: reconciledFields(entities.singles),
  });
  const judged = await args.beforeWrites(changed.components, {
    ...sides.builder,
    code: sides.config,
    unread: builderEntities.unreadRegistries ?? [],
  });

  // The changed entities this start installed: each `kind:slug` whose
  // plugin fields reached its table and registry row.
  const materialized = new Set<string>();
  // Not in `next build`, which writes nothing: a plugin's field on a Builder
  // entity reaches the database through `nextly migrate`, and the build reads
  // the entity as the database holds it.
  if (
    args.materialize &&
    changed.collections.length +
      changed.singles.length +
      changed.components.length >
      0 &&
    !isNextBuildPhase()
  ) {
    await materializeBuilderChanges({
      adapter,
      logger,
      schemaRegistry: args.schemaRegistry,
      dialect,
      builderEntities,
      changed,
      materialized,
    });
  }
  // Which Builder types each plugin's fields are on, for `typesExtendedBy`
  // and the admin contributions offered only there: as each entity is
  // served, so a change not installed (a production start before
  // `nextly migrate`, or one that failed) is read as stored.
  publishBuilderExtensions(
    builderExtensionsOf({
      collections: installedBuilderEntities(
        "collection",
        entities.collections,
        changed.collections,
        builderEntities.collections,
        materialized
      ),
      singles: installedBuilderEntities(
        "single",
        entities.singles,
        changed.singles,
        builderEntities.singles,
        materialized
      ),
    })
  );

  finalizeBuilderTargets(args, builderEntities);
  return judged;
}

/** A reconciled Builder entity: its slug and merged fields. */
type ReconciledBuilderEntity = { slug: string; fields?: FieldConfig[] };

/** The reconciled Builder entities whose fields differ from the stored ones. */
interface ChangedBuilderEntities {
  collections: ReadonlyArray<ReconciledBuilderEntity>;
  singles: ReadonlyArray<ReconciledBuilderEntity>;
  components: ReadonlyArray<ReconciledBuilderEntity>;
}

/** The reconciled entities whose merged field set differs from what's stored. */
function changedBuilderEntities(
  reconciled: ReadonlyArray<ReconciledBuilderEntity>,
  loaded: LoadedBuilderEntity[]
): ReconciledBuilderEntity[] {
  return reconciled.filter(e => {
    const before = loaded.find(c => c.slug === e.slug);
    return before !== undefined && !dequal(before.fields, e.fields ?? []);
  });
}

/** What materializing changed Builder entities needs. */
interface MaterializeBuilderArgs {
  adapter: DrizzleAdapter;
  logger: Logger;
  schemaRegistry: SchemaRegistry | undefined;
  dialect: SupportedDialect;
  builderEntities: BuilderEntities;
  changed: ChangedBuilderEntities;
  /** Told each `kind:slug` whose change was installed. */
  materialized: Set<string>;
}

/** The context every kind's materialization shares. */
interface MaterializeContext {
  adapter: DrizzleAdapter;
  logger: Logger;
  schemaRegistry: SchemaRegistry | undefined;
  dialect: SupportedDialect;
  /** Told each `kind:slug` whose change was installed. */
  materialized: Set<string>;
  addMissingColumnsForFields: (
    adapter: DrizzleAdapter,
    logger: Logger,
    tableName: string,
    fields: FieldConfig[],
    options: { timestamps?: boolean; builtBy: ColumnOrigin }
  ) => Promise<unknown>;
}

/** One kind's changed entities, and how to persist and register them. */
interface MaterializeKindArgs {
  // Which builder made these tables. This adds columns to an existing table, so the column it
  // emits has to match the one a fresh table of the same kind would get.
  builtBy: ColumnOrigin;
  kind: string;
  changed: ReadonlyArray<ReconciledBuilderEntity>;
  loaded: LoadedBuilderEntity[];
  persist: (slug: string, fields: FieldConfig[]) => Promise<unknown>;
  // Returns the runtime table, or a promise of one: the field-group
  // implementation resolves its discriminator from the catalog first,
  // while the collection and single ones are synchronous. Typed as
  // `unknown` because a `unknown | Promise<unknown>` union collapses to
  // `unknown` anyway; the call site awaits, which is correct for both.
  // `localized` says whether the main table leaves its translatable columns to the companion.
  makeRuntime: (
    tableName: string,
    fields: FieldConfig[],
    status: boolean,
    localized: boolean
  ) => unknown;
}

/**
 * Materialize FIRST (add-only, never drops → removed-plugin columns
 * orphan, data-safe), then persist the reconciled fields on the registry
 * row, then re-register the runtime table so reads in THIS boot see the
 * new column. A per-entity failure is logged + skipped (retried next boot).
 */
async function materializeBuilderKind(
  ctx: MaterializeContext,
  args: MaterializeKindArgs
): Promise<void> {
  for (const ent of args.changed) {
    const before = args.loaded.find(c => c.slug === ent.slug);
    if (!before) continue;
    const fields = ent.fields ?? [];
    // Where the entity's translatable values live. Kept per language, a translatable field a plugin
    // added belongs in the companion, so the main table gets only the shared fields and the
    // companion is brought up to the rest; added to the main table, it would leave the companion a
    // column short while every write splits the value into it.
    const perLanguage = storesPerLanguage(before);
    const companionStatus = publishesPerLanguage(before);
    try {
      await ctx.addMissingColumnsForFields(
        ctx.adapter,
        ctx.logger,
        before.tableName,
        mainTableFields(before, fields),
        { timestamps: true, builtBy: args.builtBy }
      );
      if (perLanguage) {
        await addMissingCompanionColumns(ctx, {
          builtBy: args.builtBy,
          slug: ent.slug,
          tableName: before.tableName,
          fields,
          status: companionStatus,
        });
      }
      await args.persist(ent.slug, fields);
      if (ctx.schemaRegistry) {
        ctx.schemaRegistry.registerDynamicSchema(
          before.tableName,
          await args.makeRuntime(
            before.tableName,
            fields,
            before.status,
            perLanguage
          )
        );
        if (perLanguage) {
          const { buildCompanionRuntimeTable } = await import(
            "../domains/i18n/runtime/companion-registration"
          );
          const companion = buildCompanionRuntimeTable({
            slug: ent.slug,
            tableName: before.tableName,
            fields: fields as { name: string; type: string }[],
            dialect: ctx.dialect,
            builtBy: args.builtBy,
            localized: true,
            status: companionStatus,
          });
          if (companion) {
            ctx.schemaRegistry.registerDynamicSchema(
              companion.companionTableName,
              companion.table
            );
          }
        }
      }
      ctx.materialized.add(`${args.kind}:${ent.slug}`);
    } catch (err) {
      // Described whole: a refused column's table, name and reason are in the error's log fields
      // (`ColumnsNotAddedError`), not its message.
      ctx.logger.warn?.(
        `[plugins] Failed to materialize plugin fields onto Builder ${args.kind} "${ent.slug}": ${describeError(
          err,
          { context: false }
        )}. Skipping; will retry next boot.`
      );
    }
  }
}

/**
 * Bring an existing companion up to the translatable fields of a Builder entity, additively.
 * Throws what the reconcile reported, so the entity is skipped (and retried next boot) rather than
 * persisted with a field its companion cannot hold.
 */
async function addMissingCompanionColumns(
  ctx: MaterializeContext,
  entity: {
    builtBy: ColumnOrigin;
    slug: string;
    tableName: string;
    fields: FieldConfig[];
    status: boolean;
  }
): Promise<void> {
  const { ensureCompanionTable, reconcileCompanionColumns } = await import(
    "../domains/i18n/runtime/companion-io"
  );
  let failure: unknown;
  // An entity whose every field was shared has no companion yet, and the reconcile below only
  // brings an existing one up: the first translatable field a plugin adds creates it here.
  await ensureCompanionTable(
    ctx.adapter,
    {
      builtBy: entity.builtBy,
      slug: entity.slug,
      tableName: entity.tableName,
      fields: entity.fields as { name: string; type: string }[],
      dialect: ctx.dialect,
      status: entity.status,
    },
    error => {
      failure = error;
    }
  );
  if (failure !== undefined) {
    throw NextlyError.internal({
      ...(failure instanceof Error ? { cause: failure } : {}),
      logContext: {
        reason: "builder-companion-create-failed",
        slug: entity.slug,
      },
    });
  }
  // What the reconcile reports, kept apart from the create's: the create's failure has already been
  // thrown above, so a check of it here would always read nothing.
  let reconcileFailure: unknown;
  const inStep = await reconcileCompanionColumns(
    ctx.adapter,
    {
      builtBy: entity.builtBy,
      slug: entity.slug,
      tableName: entity.tableName,
      fields: entity.fields as { name: string; type: string }[],
      dialect: ctx.dialect,
      status: entity.status,
    },
    error => {
      reconcileFailure = error;
    }
  );
  if (inStep) {
    // Its per-language unique indexes once its columns are in step, as the
    // development reload makes them: a plugin's unique translatable field is
    // enforced in each language.
    const { reconcileCompanionUniquesAtStart } = await import(
      "../domains/i18n/runtime/companion-unique-reconcile"
    );
    await reconcileCompanionUniquesAtStart(
      ctx.adapter,
      {
        builtBy: entity.builtBy,
        slug: entity.slug,
        tableName: entity.tableName,
        fields: entity.fields as { name: string; type: string }[],
      },
      message => ctx.logger.warn?.(message)
    );
    return;
  }
  throw NextlyError.internal({
    ...(reconcileFailure instanceof Error ? { cause: reconcileFailure } : {}),
    logContext: {
      reason: "builder-companion-columns-failed",
      slug: entity.slug,
    },
  });
}

/** Add, persist and register the plugin fields merged onto Builder entities. */
async function materializeBuilderChanges(
  args: MaterializeBuilderArgs
): Promise<void> {
  const { addMissingColumnsForFields } = await import(
    "../domains/schema/utils/missing-columns"
  );
  const { generateRuntimeSchema } = await import(
    "../domains/schema/services/runtime-schema-generator"
  );
  const ctx: MaterializeContext = {
    adapter: args.adapter,
    logger: args.logger,
    schemaRegistry: args.schemaRegistry,
    dialect: args.dialect,
    materialized: args.materialized,
    addMissingColumnsForFields,
  };

  // Collections + singles share the standard runtime-schema generator.
  const runtimeTable = (
    tableName: string,
    fields: FieldConfig[],
    status: boolean,
    localized: boolean
  ) =>
    generateRuntimeSchema(
      tableName,
      fields as unknown as FieldDefinition[],
      args.dialect,
      { status, localized }
    ).table;

  if (args.changed.collections.length > 0) {
    await materializeBuilderCollections(ctx, args, runtimeTable);
  }
  if (args.changed.singles.length > 0) {
    await materializeBuilderSingles(ctx, args, runtimeTable);
  }
  if (args.changed.components.length > 0) {
    await materializeBuilderComponents(ctx, args);
  }
}

/** Builder collections' share of `materializeBuilderChanges`. */
async function materializeBuilderCollections(
  ctx: MaterializeContext,
  args: MaterializeBuilderArgs,
  runtimeTable: MaterializeKindArgs["makeRuntime"]
): Promise<void> {
  const { DynamicCollectionRegistryService } = await import(
    "../domains/dynamic-collections/services/dynamic-collection-registry-service"
  );
  const reg = new DynamicCollectionRegistryService(args.adapter, args.logger);
  await materializeBuilderKind(ctx, {
    builtBy: "collection",
    kind: "collection",
    changed: args.changed.collections,
    loaded: args.builderEntities.collections,
    persist: (slug, fields) =>
      reg.updateCollectionMetadata(slug, {
        fields: fields as unknown as FieldDefinition[],
      }),
    makeRuntime: runtimeTable,
  });
}

/** Builder singles' share of `materializeBuilderChanges`. */
async function materializeBuilderSingles(
  ctx: MaterializeContext,
  args: MaterializeBuilderArgs,
  runtimeTable: MaterializeKindArgs["makeRuntime"]
): Promise<void> {
  const { SingleRegistryService } = await import(
    "../domains/singles/services/single-registry-service"
  );
  const reg = new SingleRegistryService(args.adapter, args.logger);
  await materializeBuilderKind(ctx, {
    builtBy: "collection",
    kind: "single",
    changed: args.changed.singles,
    loaded: args.builderEntities.singles,
    persist: (slug, fields) => reg.updateSingle(slug, { fields: fields }),
    makeRuntime: runtimeTable,
  });
}

/** Builder field groups' share of `materializeBuilderChanges`. */
async function materializeBuilderComponents(
  ctx: MaterializeContext,
  args: MaterializeBuilderArgs
): Promise<void> {
  const { adapter } = args;
  const { FieldGroupRegistryService } = await import(
    "../domains/field-groups/services/field-group-registry-service"
  );
  const { FieldGroupSchemaService } = await import(
    "../domains/field-groups/services/field-group-schema-service"
  );
  const reg = new FieldGroupRegistryService(adapter, args.logger);
  const compSchema = new FieldGroupSchemaService(args.dialect);
  const { withSchemaChangeExcluded } = await import(
    "../domains/schema/services/schema-change-exclusion"
  );
  // 🔴 A storage migration held out for the whole materialisation, not for each write.
  //
  // This is the code-first sync: it reaches the registry directly rather than through the
  // metadata service, so there is no service depth for it to inherit the exclusion from, and
  // the pass itself is the depth where its reads and its writes meet. Taking it per component
  // would leave a migration free to rename the registry between two of them, so the second
  // half of one sync would describe storage the first half no longer names.
  //
  // `issuesDdl: false`: this writes definition rows and generates runtime schema in memory —
  // it creates and alters nothing. A path that only writes a row must not create the lock
  // table, because creating a table is DDL and a deployment whose role holds DML but not DDL
  // would start failing a boot that used to succeed.
  await withSchemaChangeExcluded(
    {
      adapter,
      logger: args.logger,
      label: "materialise code-first field groups",
      issuesDdl: false,
    },
    () =>
      materializeBuilderKind(ctx, {
        builtBy: "fieldGroup",
        kind: "component",
        changed: args.changed.components,
        loaded: args.builderEntities.components,
        persist: (slug, fields) =>
          reg.updateComponent(slug, { fields: fields }),
        makeRuntime: async (tableName, fields, _status, localized) => {
          // The discriminator and the columns the table holds, from one catalog read: a field
          // inside a group with no name whose column the table lacks yet is left out
          // (`RuntimeSchemaOptions.heldColumns`).
          const held = (await resolveTableColumns(adapter, [tableName])).get(
            tableName
          );
          return compSchema.generateRuntimeSchema(tableName, fields, {
            localized,
            typeColumn: held?.typeColumn ?? STORAGE_FORMAT.columns.type,
            heldColumns: held?.columns,
          });
        },
      })
  );
}

/**
 * Settle the relation and permission targets the config could not answer,
 * now that the Builder's slugs are known.
 */
function finalizeBuilderTargets(
  args: BuilderReconcileArgs,
  builderEntities: BuilderEntities
): void {
  const builderCollectionSlugs = new Set(
    builderEntities.collections.map(c => c.slug)
  );
  finalizeRelationTargets(args.unresolvedRelations, builderCollectionSlugs, {
    strict: isStrictPluginTargets(args.transformedConfig),
    logger: args.logger,
  });

  // Settled here, where both halves of the question are answerable, and
  // before any service is registered or any route installed — so a refusal
  // stops the boot rather than being discovered by a request.
  finalizePermissionTargets(
    args.unresolvedPermissions,
    builderEntitySlugsOf(builderEntities),
    {
      allowOverride: allowsPluginPermissionOverride(args.transformedConfig),
      logger: args.logger,
    }
  );
}

/** The slugs of the Builder's collections and Singles, the entities a permission can name. */
function builderEntitySlugsOf(builderEntities: BuilderEntities): string[] {
  return [
    ...builderEntities.collections.map(collection => collection.slug),
    ...builderEntities.singles.map(single => single.slug),
  ];
}

/**
 * Register the migration journal, or log why it could not be, leaving the
 * pipeline on its no-op journal.
 */
async function registerMigrationJournal(
  adapter: DrizzleAdapter,
  logger: Logger
): Promise<void> {
  try {
    const dialect = adapter.getCapabilities().dialect;
    const { DrizzleMigrationJournal } = await import(
      "../domains/schema/journal/migration-journal"
    );
    const journal = new DrizzleMigrationJournal({
      db: adapter.getDrizzle(),
      dialect,
      logger,
    });
    container.registerSingleton("migrationJournal", () => journal);
  } catch (err) {
    // Journal init failure is non-fatal — pipeline falls back to noop.
    logger.warn?.(
      `[registerServices] Failed to register MigrationJournal: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Record which plugins take part in keeping public addresses unique, against
 * the set the last start ran with: written only when it changed, from the
 * meta rows this start has read already. A lifecycle command's boot starts
 * only the plugin it installs or uninstalls, so it records nothing.
 */
async function recordBootParticipation(
  adapter: DrizzleAdapter,
  metaService: MetaService,
  storedMeta: () => Promise<Record<string, unknown>>,
  logger: Logger
): Promise<void> {
  const { isLifecycleCommandBoot } = await import(
    "../domains/schema/ownership/plugin-lifecycle-state"
  );
  if (isLifecycleCommandBoot()) return;
  const { PARTICIPATION_META_KEY, recordStartParticipation } = await import(
    "../domains/public-addresses/participation"
  );
  await recordStartParticipation(
    adapter,
    metaService,
    (await storedMeta())[PARTICIPATION_META_KEY],
    logger
  );
}

/**
 * Say, once per start, that a site's media is still in `public/uploads`,
 * served there as static files, and name the command that moves it. Asked in
 * the background: the start does not wait on reading a folder for it, and a
 * folder that cannot be read says nothing.
 */
function noticeUploadsAwaitingMove(
  mediaStorage: MediaStorage,
  logger: Logger
): void {
  const folders = asLocalStorageAdapter(
    mediaStorage.getAdapterOrNull("media")
  )?.getFolders();
  if (folders?.previous === undefined) return;
  const { current, previous } = folders;
  void uploadsAwaitingMove(current, previous)
    .then(awaiting => {
      if (!awaiting) return;
      logger.info?.(
        `[Nextly] Media uploads are still in ${previous}, where Next.js serves them as static files without checking who may read them. Run \`nextly media move-uploads --dry-run\`, then \`nextly media move-uploads\`, to move them to ${current}; their addresses don't change.`
      );
    })
    .catch(() => undefined);
}

/**
 * Layer 2.5: Initialize Media Storage, and its default adapter if any. The
 * local disk a collection with no storage plugin uploads to is
 * `.nextly/uploads` below `basePath`: the app's root, the working directory
 * unless one is given. It is outside `public/`, so Nextly's uploads route
 * serves every file; `public/uploads`, where uploads were kept before, is
 * read until its files are moved. A collection of private files with no
 * storage plugin is kept in `.nextly/private` beside it.
 */
function registerBootMediaStorage(
  storagePlugins: NextlyServiceConfig["storagePlugins"],
  logger: Logger,
  basePath: string,
  collections: ReadonlyArray<{ slug: string; files?: unknown }>
): { mediaStorage: MediaStorage; storage: IStorageAdapter | null } {
  // A collection with `files` keeps private files: its storage is routed fail
  // closed, and the start is refused here, before anything is served, when
  // the storage plugin that takes it cannot keep files private (a public URL
  // in front of its bucket). One no plugin takes goes to the private folder.
  const privateCollections = collections
    .filter(collection => collection.files !== undefined)
    .map(collection => collection.slug);
  const mediaStorage = initializeMediaStorage({
    plugins: storagePlugins,
    local: {
      uploadDir: join(basePath, ".nextly", "uploads"),
      previousUploadDir: join(basePath, "public", "uploads"),
      privateDir: join(basePath, ".nextly", "private"),
    },
    privateCollections,
  });
  for (const slug of privateCollections) mediaStorage.getPrivateFiles(slug);
  logStorageConfiguration(mediaStorage, storagePlugins, logger);
  noticeUploadsAwaitingMove(mediaStorage, logger);
  container.registerSingleton<MediaStorage>("mediaStorage", () => mediaStorage);

  // Storage adapter resolves from MediaStorage's default adapter.
  // Storage is optional; app can run without it for non-media operations.
  let storage: IStorageAdapter | null = null;
  try {
    storage = mediaStorage.getDefaultAdapter();
  } catch {
    logger.warn?.(
      "No storage plugin configured. Media operations will not be available."
    );
  }
  return { mediaStorage, storage };
}

/**
 * Layers 4–6.1: sync the code-first collections, components and singles,
 * then create the tables they are missing.
 *
 * Each sync registers its entities and gathers the tables they are
 * missing; `createMissingCodeFirstTables` (Layer 6.1) then creates all of
 * them in one pipeline apply, once every registry row exists.
 */
async function syncCodeFirstEntities(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /**
   * Judged before the Builder reconcile wrote anything: a configuration whose
   * workflows are refused leaves the registries and tables as it found them.
   */
  judgement: WorkflowJudgement
): Promise<{ databaseNotSetUp: boolean }> {
  // In development only, what each code-first collection's, Single's and field group's registry
  // row records before the syncs below replace it, held for the apply this start runs next: on
  // SQLite a relationship switched between one related entry and many while the server was stopped
  // is told by nothing else. A read alone, and a production start, which applies nothing, makes
  // none.
  if (bootApplyEnabled()) {
    holdRecordedAtStart({
      collections: await registryRows(
        () =>
          container
            .get<CollectionRegistryService>("collectionRegistryService")
            .getAllCollections(),
        { kind: "collections", tableExists: name => adapter.tableExists(name) }
      ),
      singles: await registryRows(
        () =>
          container
            .get<SingleRegistryService>("singleRegistryService")
            .getAllSingles(),
        { kind: "singles", tableExists: name => adapter.tableExists(name) }
      ),
      components: await registryRows(
        () =>
          container
            .get<FieldGroupRegistryService>("fieldGroupRegistryService")
            .getAllComponents(),
        { kind: "components", tableExists: name => adapter.tableExists(name) }
      ),
    });
  }

  // ----------------------------------------
  // Layer 4: Sync Code-First Collections
  // ----------------------------------------
  const bootTableWork = emptyBootTableWork();
  const collectionsNotSetUp = await syncCodeFirstCollections(
    adapter,
    logger,
    transformedConfig,
    bootTableWork
  );

  // Independent of that sync, and deliberately not inside it: an app with no
  // code-first collections still has Singles whose access functions decide what
  // its callers may do. Registration only writes to an in-memory map, so it owes
  // nothing to the table sync above.
  registerCodeDefinedAccess(transformedConfig);

  // The collections and Singles this configuration declares, published for
  // the write guard: a registry row from code whose slug is not among them is
  // removed from code, and its entries' writes are refused. Published on
  // every boot, a configuration declaring none included, for the reason the
  // access rules above are.
  publishDeclaredEntities(transformedConfig);

  // ----------------------------------------
  // Layer 5: Sync Code-First Components
  // ----------------------------------------
  await syncCodeFirstComponents(
    adapter,
    logger,
    transformedConfig,
    bootTableWork
  );

  // ----------------------------------------
  // Layer 6: Sync Code-First Singles
  // ----------------------------------------
  const singlesNotSetUp = await syncCodeFirstSingles(
    adapter,
    logger,
    transformedConfig,
    bootTableWork
  );

  // ----------------------------------------
  // Layer 6.1: Create the missing code-first tables
  // ----------------------------------------
  await createMissingCodeFirstTables(adapter, logger, bootTableWork);

  // ----------------------------------------
  // Layer 6.2: Register the workflows judged above, once the syncs landed
  // ----------------------------------------
  publishWorkflowJudgement(judgement);

  // Whether either sync found the registries not yet created: a fresh
  // database, before migrations and `/setup` have run. Reported so a check
  // that reads the registries can tell that apart from a read that failed.
  return { databaseNotSetUp: collectionsNotSetUp || singlesNotSetUp };
}

/**
 * In `next build`, refuse a database with no Nextly tables.
 *
 * The build sets up nothing: a database with no Nextly tables is one the
 * deploy has not migrated, and the build refuses, naming the command, rather
 * than creating the schema in a database other deployments may share. Before
 * any schema work, so nothing reads or writes first.
 */
async function refuseUnmigratedDatabaseInBuildPhase(
  adapter: DrizzleAdapter
): Promise<void> {
  if (!isNextBuildPhase()) return;
  const { refuseUnmigratedDatabaseInBuild } = await import("../init/first-run");
  await refuseUnmigratedDatabaseInBuild(adapter);
}

/**
 * Seal again, under the current secret, the keys sealed under one since
 * rotated: the key naming deleted plugin-defined people, held queued messages
 * and every plugin digest key stored, a removed plugin's included. The retired
 * secret can then go once the app has started with both, a message outlives
 * any number of rotations, and a digest stored beside a plugin's records
 * matches for as long as they are kept.
 *
 * Not in `next build`: no plugin needs these to start, the first start after
 * the build still has the retired secret to open them, and the build writes
 * nothing but a plugin's own settings seal.
 */
async function resealKeysUnderCurrentSecret(
  adapter: DrizzleAdapter,
  secrets: string[],
  /** The meta rows, read once for every key kept there. */
  storedMeta: () => Promise<Record<string, unknown>>
): Promise<void> {
  if (isNextBuildPhase()) return;
  const metaService = getService("metaService");
  // Three independent sets of rows, resealed together; the locked transaction
  // of the principal key only when it needs resealing.
  await runStartStepsTogether(adapter.getCapabilities().dialect, [
    () => resealPrincipalDigestKeyAtBoot(adapter, secrets, storedMeta),
    () => resealQueuedMessagesAtBoot(adapter, secrets),
    () =>
      resealPluginDigestKeys(
        {
          getAll: storedMeta,
          compareAndSet: metaService.compareAndSet.bind(metaService),
        },
        secrets
      ),
  ]);
}

/**
 * Run `work` with this start's registrations (its adapter and its schema
 * registry) set aside, as `nextly migrate` runs with none. The run lends the
 * services a write reaches, bound to its own transaction where it opens one,
 * and a lent service never replaces a registration already there: with the
 * start's adapter in the container, a first run's permissions and grants
 * would go through the pool, outside the transaction that writes the registry
 * rows and the record, and wait behind its locks. Put back afterwards,
 * whatever `work` did, so a refusal still releases the adapter.
 */
async function withStartRegistrationsSetAside<T>(
  work: () => Promise<T>
): Promise<T> {
  const setAside = container.detach();
  try {
    return await work();
  } finally {
    container.restore(setAside);
  }
}

/** Where in a start the cache tag expiry ledger is published. */
type LedgerPublication =
  | "before the schema reads"
  | "after migrations at start";

/**
 * Where this start publishes the ledger: after the migrations at start where
 * the app opts into them, as they record their own expiries; before the
 * schema reads otherwise, as nothing before the registry is read can expire a
 * tag then.
 */
function ledgerPublicationOf(
  structure: StartStructure,
  config: NextlyServiceConfig
): LedgerPublication {
  return structure.migratesAtStart || config.db?.runMigrationsOnBoot === true
    ? "after migrations at start"
    : "before the schema reads";
}

/** Publishes `adapter`'s ledger when `at` is where this start publishes it. */
function publishLedgerIfAt(
  at: LedgerPublication,
  publication: LedgerPublication,
  adapter: DrizzleAdapter
): void {
  if (at === publication) installTagExpiryLedger(adapter);
}

/**
 * The migrations at start: pending migrations, BEFORE the start reads the
 * registry and before any plugin initialises.
 *
 * Pending migrations apply before `initializePlugins`, so a plugin's `init`
 * and `onReady` never query a table, or a core column, that no migration has
 * created yet; and before the registry is loaded, so the start registers what
 * they wrote and has nothing to load again.
 *
 * When `runMigrationsOnBoot` is off (the default) this is a no-op, and the
 * CLI remains the recommended path.
 */
async function runBootMigrations(
  config: NextlyServiceConfig,
  transformedConfig: NextlyServiceConfig,
  deferredExtends: DeferredExtends,
  deps: Pick<RunProdMigrationsArgs, "adapter" | "logger" | "onDataLossRefusal">
): Promise<boolean> {
  // `next build` runs no migration, whatever the setting: the build may point
  // at a database other deployments share, and the deploy's own `nextly
  // migrate`, or the first start with migrations at start, migrates it.
  if (isNextBuildPhase()) return false;
  const { runProdMigrationsIfEnabled } = await import(
    "../init/prod-migrations"
  );
  if (!config.db) return false;
  // The raw `db` block with the schema this boot actually runs; see
  // `bootMigrationsArgs` for why the two come from different configs. Answers whether the
  // migrations applied, so the start can do the deploy step's other work as well.
  return await runProdMigrationsIfEnabled(
    bootMigrationsArgs(config.db, transformedConfig, deferredExtends, deps)
  );
}

/**
 * Layer 6.6: the database's schema version against the build's, in
 * production only.
 *
 * One read of the stored version (`reportSchemaVersionAtStart`), and a
 * warning where the database is behind the build, naming `nextly migrate`,
 * or a note where it is ahead. Nothing is written and nothing refused: the
 * app serves whichever way they stand. A development start reaches its schema
 * through the Builder and the code-first sync as they change, and compares
 * nothing here.
 */
async function reportStartSchemaVersion(
  adapter: DrizzleAdapter,
  adapterDrizzleDb: DatabaseInstance,
  logger: Logger
): Promise<void> {
  if (process.env.NODE_ENV !== "production") return;
  const [
    { reportSchemaVersionAtStart },
    { buildSchemaVersion },
    { latestStoredSchemaVersion },
  ] = await Promise.all([
    import("../domains/schema/schema-version"),
    import("../domains/schema/build-schema-version"),
    import("../domains/schema/stored-schema-seq"),
  ]);
  await reportSchemaVersionAtStart({
    db: adapterDrizzleDb,
    dialect: adapter.dialect,
    build: buildSchemaVersion(),
    // The start read the version just before it loaded its definitions, and read it again where
    // boot migrations stored a new one; that newest reading is compared, not a second read of the
    // same row. A change this process marked since it is not in it, so then the row is read here.
    stored: latestStoredSchemaVersion(adapter),
    logger: {
      warn: message => logger.warn(message),
      info: message => logger.info(message),
    },
  });
}

/**
 * Layer 6.75: schemaVersion gate, BEFORE any plugin initialises.
 *
 * A plugin whose code expects a schema the database has not applied would
 * fail its first query, far from any mention of migrations — so the boot
 * refuses here, naming the command that fixes it. Production refuses;
 * development logs, because dev push reconciles the schema on every reload
 * and a behind state there resolves itself moments later.
 */
async function assertBootPluginSchemaVersions(
  transformedConfig: NextlyServiceConfig,
  adapter: DrizzleAdapter,
  adapterDrizzleDb: DatabaseInstance,
  logger: Logger,
  consentRefusal: ConsentRefusal | undefined
): Promise<void> {
  const plugins = transformedConfig.plugins ?? [];
  if (plugins.length === 0) return;
  const { SchemaEventsRepository } = await import(
    "../domains/schema/events/schema-events-repository"
  );
  const { assertPluginSchemaVersionsUsable } = await import(
    "../domains/schema/ownership/schema-version-check"
  );
  const { isLifecycleCommandBoot } = await import(
    "../domains/schema/ownership/plugin-lifecycle-state"
  );
  // A lifecycle command's boot runs a plugin's hook while its uninstall is
  // leaving the version it declares, so the version is not judged there.
  if (isLifecycleCommandBoot()) return;
  // Read from the migration ledger, which every install that has run a
  // migration has: a plugin whose modules only change data owns no table
  // and so has no owner row to carry its version.
  await assertPluginSchemaVersionsUsable({
    plugins: plugins.map(plugin => ({
      name: plugin.name,
      schemaVersion: plugin.schemaVersion,
      migrations: plugin.contributes?.schema?.migrations ?? [],
    })),
    readLedger: () =>
      new SchemaEventsRepository(
        adapterDrizzleDb,
        adapter.dialect
      ).listFileApplies(),
    ledgerExists: () => adapter.tableExists("nextly_schema_events"),
    production: process.env.NODE_ENV === "production",
    warn: m => logger.warn?.(m),
    // Where this start's migrations were refused for the data-loss consent,
    // a plugin behind is behind for that, and its refusal says so.
    ...(consentRefusal === undefined ? {} : { consentRefusal }),
  });
}

/**
 * Layer 6.4: install state, BEFORE the Builder reconcile, the code-first sync,
 * boot migrations and any plugin initialises.
 *
 * A configured plugin `nextly plugins install` has not recorded is refused in
 * production and warned about in development; one uninstalled, or whose
 * uninstall stopped part way, is refused everywhere
 * (`plugin-install-gate.ts`). Before the migrations, so a boot that refuses
 * a plugin never applies its modules first, and a half-uninstalled plugin's
 * rolled-back modules are not applied again under it. A plugin whose schema
 * prefix differs from the one its recorded tables were created under is
 * refused here too, everywhere (`plugin-prefix-check.ts`).
 *
 * Skipped in the boot a lifecycle command makes to run a plugin's hook, which
 * runs mid-install or mid-uninstall by design.
 */
async function assertBootPluginInstallStates(
  transformedConfig: NextlyServiceConfig,
  adapter: DrizzleAdapter,
  adapterDrizzleDb: DatabaseInstance,
  logger: Logger,
  bootExtensionSchema: ExtensionSchema | undefined,
  /**
   * Which of its two places in the start asks. It judges once: inside the
   * development start's schema-lock hold where that hold is taken, so it reads
   * the plugins' states after any install or uninstall holding the lock has
   * finished; before the hold otherwise, which is wherever the migrations at
   * start can run, so it judges before them.
   */
  where: "before the hold" | "inside the hold",
  /** Whether this start takes the development hold (`StartStructure.takesHold`). */
  takesHold: boolean
): Promise<void> {
  if ((where === "inside the hold") !== takesHold) return;
  const plugins = transformedConfig.plugins ?? [];
  if (plugins.length === 0) return;
  const [
    { SchemaEventsRepository },
    { SchemaOwnersRepository, schemaOwnersTableExists },
    { assertBootPluginsInstalled },
    { isLifecycleCommandBoot },
  ] = await Promise.all([
    import("../domains/schema/events/schema-events-repository"),
    import("../domains/schema/ownership/schema-owners-repository"),
    import("../domains/schema/ownership/plugin-install-gate"),
    import("../domains/schema/ownership/plugin-lifecycle-state"),
  ]);
  if (isLifecycleCommandBoot()) return;
  await assertBootPluginsInstalled({
    plugins,
    readLifecycleEvents: () =>
      new SchemaEventsRepository(
        adapterDrizzleDb,
        adapter.dialect
      ).listPluginLifecycle(),
    ledgerExists: () => adapter.tableExists("nextly_schema_events"),
    readOwners: () =>
      new SchemaOwnersRepository(adapterDrizzleDb, adapter.dialect).read(),
    registryExists: () => schemaOwnersTableExists(adapter),
    production: process.env.NODE_ENV === "production",
    warn: m => logger.warn?.(m),
  });
  // A plugin whose prefix moved since its tables were created, refused here
  // for the same reason: before the migrations and the development push,
  // either of which would create its tables again under the new names.
  const { assertPluginPrefixesKeptIn } = await import(
    "../domains/schema/ownership/plugin-prefix-check"
  );
  await assertPluginPrefixesKeptIn({
    prefixes: bootExtensionSchema?.pluginPrefixes,
    db: adapterDrizzleDb,
    dialect: adapter.dialect,
    adapter,
  });
}

/**
 * Layer 6.9: Extension tables (development), BEFORE plugins init.
 *
 * The development counterpart of the migrations before it. On an existing
 * database a newly added or upgraded plugin's tables have nothing to
 * reconcile them until the development push, which runs only after
 * registration returns — after the plugin's `init()`. Missing tables are
 * created, and existing ones gain the columns, indexes and constraints that
 * need no decision; anything that does stays with the push. Gated by
 * `bootApplyEnabled`, the same predicate as that push, so this applies
 * only what it would, earlier; production reaches the same shapes through
 * migrations instead.
 *
 * After the schema-version gate, so a production boot that refuses a plugin
 * whose schema is behind changes nothing first.
 */
async function prepareExtensionTablesForInit(
  adapter: DrizzleAdapter,
  logger: Logger,
  bootExtensionSchema: ExtensionSchema | undefined,
  structure: Pick<StartStructure, "planOnly">
): Promise<void> {
  // A plan-only start creates no table, a plugin's extension tables included.
  if (structure.planOnly || !bootApplyEnabled()) return;
  const { isLifecycleCommandBoot } = await import(
    "../domains/schema/ownership/plugin-lifecycle-state"
  );
  // Not in a lifecycle command's boot: a resumed uninstall would otherwise
  // recreate the extension tables it has already removed.
  if (isLifecycleCommandBoot()) return;
  const { prepareExtensionTablesBeforeInit } = await import(
    "../init/first-run"
  );
  await prepareExtensionTablesBeforeInit({
    adapter,
    logger: {
      info: m => logger.info?.(m),
      warn: m => logger.warn?.(m),
      error: m => logger.error?.(m),
    },
    extensionSchema: bootExtensionSchema,
  });
}

/**
 * Layer 6.95: extension tables' foreign keys to code-first tables, before any
 * plugin initialises.
 *
 * First-run creates the extension tables before any code-first table exists,
 * and the apply that creates the code-first tables adds these keys. Asked
 * after every step that could still add one — that apply, boot migrations, and
 * in development the reconcile just above — and before anything uses the
 * tables, so a key that is still missing stops the boot rather than letting
 * the table accept rows pointing at nothing. See
 * `assertForeignKeysToCodeFirstTables` for what is asked, and why on every
 * boot.
 */
async function checkForeignKeysToCodeFirstTables(
  adapter: DrizzleAdapter,
  bootExtensionSchema: ExtensionSchema | undefined
): Promise<void> {
  if (bootExtensionSchema === undefined) return;
  const { assertForeignKeysToCodeFirstTables } = await import(
    "../init/first-run"
  );
  await assertForeignKeysToCodeFirstTables({
    adapter,
    specs: bootExtensionSchema.specs,
    codeFirstTables: bootExtensionSchema.codeFirstTables,
  });
}

/**
 * Layer 6.96: every relation a declared table names resolves, before any
 * plugin initialises.
 *
 * The registry otherwise assembles relations on the first `db.query`, so a
 * relation naming a table or column that does not exist surfaced there, as an
 * internal error that took every relational query down with it. By now every
 * table is registered: Builder-made ones on the registry's first load,
 * extension tables and field groups beside them, code-first ones by their
 * sync, and what boot migrations created by their reload. So a relation to a
 * Builder-made collection resolves, and a misspelled one stops the boot,
 * naming each.
 *
 * When the development boot apply runs, it is reported instead: a Builder-made
 * table arriving through a migration is registered only by that apply, after
 * this returns, and the apply asks again (`runBootTimeApplyIfDev`). The
 * relations that resolve are kept either way, so a plugin's `init` can query
 * them. See `checkRelationsBeforePlugins`.
 */
function assertBootRelationsResolve(
  schemaRegistry: SchemaRegistry | undefined,
  logger: Logger
): void {
  checkRelationsBeforePlugins(schemaRegistry, {
    refuse: !bootApplyEnabled(),
    warn: message => logger.warn?.(message),
  });
}

/**
 * Register the global sanitization hook, then the hooks the config declares
 * on its collections and singles.
 */
function registerGlobalHooks(
  hookRegistry: HookRegistry,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger
): void {
  const sanitizationHandler = createSanitizationHook(
    transformedConfig.security?.sanitization
  );
  hookRegistry.register("beforeCreate", "*", sanitizationHandler);
  hookRegistry.register("beforeUpdate", "*", sanitizationHandler);
  // A private file's bytes go with its entry: deleting the entry first would
  // leave them in storage with nothing pointing at them.
  registerStoredFileDeletion(hookRegistry);
  logger.info?.(
    `Input sanitization hook registered (enabled: ${transformedConfig.security?.sanitization?.enabled !== false})`
  );

  // Registered after plugins initialize, because a hook may reach the Direct
  // API through `req.nextly` and that binding does not exist until service
  // registration returns -- registering earlier would hand a hook an API that
  // is not there yet. The consequence is that a plugin's `init` writing
  // through the managed services does so before these hooks exist.
  // Noted before the config's own handlers go in, so a handler it declares
  // for the first time during a later reload lands where this boot would have
  // put it rather than wherever appending happens to leave it.
  hookRegistry.markConfigRegistrationPoint();

  registerConfigCollectionHooks(
    hookRegistry,
    transformedConfig,
    transformedPlugins,
    logger
  );
  registerConfigSingleHooks(
    hookRegistry,
    transformedConfig,
    transformedPlugins,
    logger
  );
}

/** Register the hooks declared on code-first collections. */
function registerConfigCollectionHooks(
  hookRegistry: HookRegistry,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger
): void {
  if (
    !transformedConfig.collections ||
    transformedConfig.collections.length === 0
  ) {
    return;
  }
  const disabledCollectionSlugs = collectPluginContributedSlugs(
    transformedPlugins.filter(plugin => plugin.enabled === false),
    "collections"
  );
  const hookedCollections = transformedConfig.collections.filter(
    collection => !disabledCollectionSlugs.has(collection.slug)
  );
  const collectionHooks = registerCollectionHooks(
    hookedCollections,
    hookRegistry
  );
  logger.info?.(
    `Registered ${collectionHooks.totalHooks} hook(s) for ${collectionHooks.collections.length} collection(s)`
  );
}

/**
 * Register hooks declared on code-first Singles so they run on the read and
 * update paths for every consumer (Direct API, REST, tests), not only apps
 * that use the scaffolded init helper. `registerServices` runs once per
 * process, so a plain append never double-registers; it also leaves hooks a
 * plugin registered under the same `single:<slug>` namespace untouched (a
 * clear-then-register would wipe those).
 */
function registerConfigSingleHooks(
  hookRegistry: HookRegistry,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger
): void {
  if (!transformedConfig.singles || transformedConfig.singles.length === 0) {
    return;
  }
  // A disabled plugin's contributions stay in `transformedConfig` so the
  // schema is deterministic, but the plugin lifecycle's behavior-skip
  // contract means its runtime hooks must NOT run. Skip singles a disabled
  // plugin contributed; app and enabled-plugin singles register normally.
  const disabledSingleSlugs = collectPluginContributedSlugs(
    transformedPlugins.filter(plugin => plugin.enabled === false),
    "singles"
  );
  const hookedSingles = transformedConfig.singles.filter(
    single => !disabledSingleSlugs.has(single.slug)
  );
  const singleHooks = registerSingleHooks(hookedSingles, hookRegistry);
  logger.info?.(
    `Registered ${singleHooks.totalHooks} hook(s) for ${singleHooks.singles.length} single(s)`
  );
}

/**
 * Bind the Direct API for hook contexts.
 *
 * `req.nextly` is how a hook reaches other collections, and the collections
 * guide's own examples use it. It resolved through this container binding,
 * which `requireNextly()` created as a side effect of its FIRST call -- so a
 * process that never called it handed every hook `undefined`. A REST or admin
 * write does not call it, which made the documented handle absent on exactly
 * the paths hooks run on most.
 *
 * Registered here instead, where service wiring belongs, so the binding
 * exists from boot. The factory is lazy: `requireNextly()` still builds the
 * instance on first resolution, and still returns the current one afterwards,
 * so `resetNextlyInstance()` keeps working for tests.
 */
function bindDirectApi(): void {
  if (!container.has("nextlyDirectAPI")) {
    container.register("nextlyDirectAPI", () => requireNextly());
  }
}

// ============================================================
// Orchestration Helpers
// ============================================================

/**
 * The contributed routes of the boot's plugin list, folded and validated
 * once, before the adapter connects, and registered by `initializePlugins`
 * once every plugin has a context. Its AI tasks are checked at the same point
 * and recorded once the plugins that started are known.
 */
interface PluginBootContributions {
  routes: CollectedRoute[];
  proxy: CollectedProxyHandler[];
  /** Every enabled plugin's AI tasks, checked, as copies of their declarations. */
  aiTasks: RegisteredAITask[];
}

/**
 * What boot-time migrations are handed: the RAW run settings and the EFFECTIVE
 * schema.
 *
 * - Whether to migrate on boot, where the migration files are and how long the
 *   lock may be held come from the untransformed `db` block: whether a process
 *   migrates on boot is a deployment decision, not one a plugin's `setup`
 *   transformer makes.
 * - Everything compiled and applied comes from the configuration the rest of
 *   this boot runs: the `db` block's schema hooks as the transformers left
 *   them (the same block `compileAndPublishExtensionSchema` compiled at boot),
 *   the plugin list after `setup` transformers (re-resolved), the collections,
 *   singles and field groups after plugin contributions were folded in, and
 *   the extends deferred to Builder entities. The schema-version gate that
 *   follows reads the same transformed list, and `nextly migrate` applies the
 *   same set: the CLI's config loader runs the same transformers and fold.
 * - The access, the translation tables and the user fields are written for
 *   that same configuration, whole (`served`), as the container's `config`
 *   service will hold it: the migrations run before it is registered.
 */
export function bootMigrationsArgs(
  rawDb: NonNullable<NextlyServiceConfig["db"]>,
  effective: NextlyServiceConfig,
  deferredExtends: readonly unknown[],
  deps: Pick<RunProdMigrationsArgs, "adapter" | "logger" | "onDataLossRefusal">
): RunProdMigrationsArgs {
  return {
    config: {
      db: {
        ...(effective.db ?? rawDb),
        runMigrationsOnBoot: rawDb.runMigrationsOnBoot,
        migrationsDir: rawDb.migrationsDir,
        migrateLockTtlSeconds: rawDb.migrateLockTtlSeconds,
      },
      collections: effective.collections ?? [],
      singles: effective.singles ?? [],
      fieldGroups: effective.fieldGroups ?? [],
      plugins: effective.plugins ?? [],
    },
    served: effective,
    deferredExtends,
    ...deps,
  };
}

/**
 * The plugin list a boot uses: the configured plugins resolved, their `setup`
 * transformers run in resolved order, and the transformed list resolved again
 * in full. Fail-fast; nothing has connected to the database yet.
 *
 * Returns the transformed config and, beside it, the grants the resolved
 * list holds (`decidePluginGrants`). Every plugin context the boot builds
 * reads those grants, never a manifest.
 *
 * Exported for the boot's tests, which judge the consent rules on exactly the
 * config the boot hands its plugins without opening a database.
 */
export async function resolveBootPlugins(config: NextlyServiceConfig): Promise<{
  config: NextlyServiceConfig & { plugins: PluginDefinition[] };
  grants: PluginGrants;
  /**
   * The AI lock's sources as they stood before any plugin's `setup` ran, so
   * the lock the boot records after every `init` is the one the plugin list
   * was judged by.
   */
  aiLock: AILockSources;
  /**
   * The plugins the final list keeps quiet for the lock, judged once here
   * and recorded beside the lock, so the AI status names them as they were.
   */
  aiQuiet: AIQuiet;
}> {
  // ----------------------------------------
  // Layer 0a: Resolve Plugins (validate + order)
  // ----------------------------------------
  // Validate core/dependency compatibility and topologically sort by declared
  // dependencies, failing fast with a clear error. The resolved order drives
  // BOTH setup here and init later in the boot. Runs over all plugins
  // (including disabled ones) so the schema stays deterministic.
  //
  // AI turned off (`NEXTLY_AI=off`, or the config's `ai: "off"`) turns each
  // plugin providing or needing AI off here, before anything else, so its
  // `init` never runs and it registers nothing, while what it declares keeps
  // the schema. One providing AI with a `setup` is refused whatever the lock
  // says; one needing AI keeps its `setup`, as a turned-off plugin does.
  const aiLock = aiLockSnapshot(config);
  const declaredPlugins = aiPluginsForStart(config.plugins ?? [], aiLock);
  // Who was kept quiet before any `setup` ran, so none can turn one back on.
  const quietBeforeSetup = aiQuietPlugins(config.plugins ?? [], aiLock);

  // The consent is read once, here, from the config as the app passed it,
  // and held as a frozen copy: the re-resolution below runs against the SAME
  // grants, and a `setup` transformer, which is plugin code, neither receives
  // them nor can reach a list it could add its own name to.
  // Its private hosts come from `security.pluginPrivateHosts` when the
  // consent passed in carries none, and this one copy goes back into the
  // config below, so the plugin contexts read what the start line says.
  const pluginConsent = bootPluginConsent(config);
  // Resolved from copies and recorded before any transformer runs: the
  // transformers receive further copies, so nothing they edit in place
  // reaches the record the transformed list is judged against, or the app's
  // own definitions.
  const { plugins: resolvedPlugins, preSetup } = resolveDeclaredPlugins(
    declaredPlugins,
    { coreVersion: getCoreVersion(), consent: pluginConsent }
  );
  const resolvedConfig = setupTransformerInput(config, resolvedPlugins);

  // ----------------------------------------
  // Layer 0b: Process Plugin Config Transformers (resolved order)
  // ----------------------------------------
  // The app's own live handles and consent go back in after the
  // transformers, which were handed neither (`setupTransformerInput`).
  const setupConfig = withWithheldConfig(
    config,
    await applyPluginConfigTransformers(resolvedConfig)
  );
  // A breached-password configuration the check cannot honour says so here,
  // once, rather than leaving every plugin's check to answer "unchecked" in
  // silence. Read from the transformed config, which is the one the plugin
  // contexts receive: a `setup` transformer may have set it.
  for (const warning of breachedPasswordsWarnings(
    setupConfig.security?.breachedPasswords
  )) {
    // Masked as every line the services write is (`resolvedLogger`).
    maskingServiceLogger(config.logger ?? consoleLogger).warn(warning);
  }

  // RE-RESOLVED in full, not merely re-checked. A `setup` transformer may
  // add, rename or replace entries in `plugins`, and the rest of the boot
  // consumes the transformed config rather than the list
  // `resolvePlugins` first checked. Running the WHOLE resolver again —
  // versions, dependencies, cycles, every manifest assertion and the
  // topological sort — makes the transformed list as checked as the declared
  // one was: a transformer-added plugin with an incompatible core version or
  // a missing dependency fails the boot here, a transformer-introduced
  // secret-path typo is refused before anything stores the credential it
  // names, and the order the rest of registration initializes in is the
  // sorted one rather than whatever order the transformer left the array in.
  // The published hook-point map is rewritten by the same call, and the
  // boot's schema folding receives this list, so a transformer-added plugin's
  // collections and singles fold exactly like a declared plugin's.
  //
  // A `setup` transformer can add a plugin, so the list it returns is judged
  // against the lock as it stood before any `setup` ran, and BEFORE it is
  // resolved: one it added that provides or needs AI is turned off as a
  // declared one is, and one kept quiet before stays so by name, so the hook
  // points and grants resolution publishes never count it.
  const transformed = resolveTransformedPlugins(
    {
      ...setupConfig,
      plugins: aiPluginsForStart(
        setupConfig.plugins ?? [],
        aiLock,
        quietBeforeSetup
      ),
    },
    {
      coreVersion: getCoreVersion(),
      consent: pluginConsent,
      declared: preSetup,
    }
  );
  // Said once per start, from the final list: AI is turned off, and which
  // plugins stay quiet for it.
  const aiNotice = aiQuietNotice(
    transformed.config.plugins,
    aiLock,
    quietBeforeSetup
  );
  if (aiNotice !== undefined) {
    maskingServiceLogger(config.logger ?? consoleLogger).info(aiNotice);
  }
  // The unmatched-consent warnings are judged against the FINAL list — the
  // configuration that actually runs and receives the grants. Judged on the
  // pre-transform list, a `setup` transformer removing a listed plugin
  // emitted no stale-grant warning (the name still matched there), and one
  // adding an ordinary plugin under a listed name emitted a false one (the
  // name matched nothing yet).
  for (const warning of unmatchedConsentWarnings(
    transformed.config.plugins,
    pluginConsent
  )) {
    // Masked as every line the services write is (`resolvedLogger`).
    maskingServiceLogger(config.logger ?? consoleLogger).warn(warning);
  }
  // Said once per start, from the snapshot the plugin contexts read: which
  // private hosts the owner opened, and which names in that listing open
  // nothing. Judged against the final list, as the warnings above are.
  const privateHosts = privateHostsNotices(
    transformed.config.plugins,
    pluginConsent
  );
  for (const warning of privateHosts.warnings) {
    maskingServiceLogger(config.logger ?? consoleLogger).warn(warning);
  }
  if (privateHosts.line !== undefined) {
    maskingServiceLogger(config.logger ?? consoleLogger).info(
      privateHosts.line
    );
  }
  // Who the final list keeps quiet, judged as the AI notice above judges
  // it, so the record the boot keeps names the same plugins the notice names.
  const aiQuiet = aiQuietPlugins(
    transformed.config.plugins,
    aiLock,
    quietBeforeSetup
  );
  // The boot's own consent, in place of the one it was handed: every plugin
  // context reads `config.pluginConsent`, and it must be this snapshot.
  return {
    ...transformed,
    config: { ...transformed.config, pluginConsent },
    aiLock,
    aiQuiet,
  };
}

// eslint-disable-next-line @typescript-eslint/require-await
async function applyPluginConfigTransformers(
  config: NextlyServiceConfig
): Promise<NextlyServiceConfig> {
  const plugins = config.plugins ?? [];
  if (plugins.length === 0) return config;

  let transformed = config;
  for (const plugin of plugins) {
    if (!plugin.setup) continue;
    try {
      transformed = plugin.setup(transformed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Plugin "${plugin.name}" setup transformer failed: ${message}`
      );
    }
  }
  return transformed;
}

async function resolveAdapter(
  providedAdapter: DrizzleAdapter | undefined,
  logger: Logger,
  /** `db.postgres.schema`, which no environment variable carries. */
  postgresSchema: string | undefined,
  options: {
    /**
     * Whether connecting may create the configured PostgreSQL schema. A
     * production start that does not migrate at start creates none: a missing
     * one is a database `nextly migrate` has not set up, and is refused so.
     */
    createsSchema: boolean;
    /** The pool settings the start asks for, over the environment's. */
    pool?: PoolConfig;
  }
): Promise<DrizzleAdapter> {
  if (providedAdapter) {
    logger.info?.("Using provided database adapter");
    // An adapter handed in was not made by `createAdapter`, which loads its
    // dialect's tables, so they are loaded here before anything reads them.
    await loadDialectTables(providedAdapter.getCapabilities().dialect);
    // Its server names the collation a MySQL slug compares exactly by, as
    // an adapter `createAdapter` makes does (`useServerCollation`).
    useServerCollation(providedAdapter);
    return providedAdapter;
  }

  logger.info?.("Creating database adapter from environment variables...");

  const validation = validateDatabaseEnv();
  if (!validation.valid) {
    throw new Error(
      `Database configuration error:\n${validation.errors.map(e => `  - ${e}`).join("\n")}`
    );
  }

  // Read-only for the schema alone: on PostgreSQL the connect then looks the
  // schema up rather than creating it. Only there, since the same flag opens
  // a SQLite file read-only.
  const schemaReadOnly =
    !options.createsSchema &&
    postgresSchema !== undefined &&
    env.DB_DIALECT === "postgresql";
  let adapter: DrizzleAdapter;
  try {
    adapter = await createAdapterFromEnv({
      ...(postgresSchema !== undefined
        ? {
            schema: postgresSchema,
            ...(schemaReadOnly ? { readOnly: true } : {}),
          }
        : {}),
      ...(options.pool === undefined ? {} : { pool: options.pool }),
    });
  } catch (error) {
    if (schemaReadOnly && carriesSqlState(error, INVALID_SCHEMA_NAME)) {
      const { databaseNotSetUp } = await import("../init/first-run");
      throw databaseNotSetUp(error);
    }
    throw error;
  }
  const capabilities = adapter.getCapabilities();
  logger.info?.(`Database adapter initialized: ${capabilities.dialect}`);
  logger.info?.(`  - JSONB support: ${capabilities.supportsJsonb ? "✓" : "✗"}`);
  logger.info?.(
    `  - RETURNING support: ${capabilities.supportsReturning ? "✓" : "✗"}`
  );
  logger.info?.(
    `  - Full-text search: ${capabilities.supportsFts ? "✓" : "✗"}`
  );
  return adapter;
}

/** What a start may do to the database's structure. */
interface StartStructure {
  /** A start in production (`isProductionStart`), not a command's registration. */
  productionStart: boolean;
  /**
   * A production start that runs the migrations at start: `nextly migrate`'s
   * step, which never runs in `next build` (`bootMigrationsEnabled` reads the
   * same setting).
   */
  migratesAtStart: boolean;
  /**
   * Whether this start may create or change structure: any start but a
   * production one, and a production one only through the migrations at start.
   */
  mayDefine: boolean;
  /**
   * A plan-only start (`RegistrationMode`): served as a production start is,
   * with no migrations at start and no schema or review-state write.
   */
  planOnly: boolean;
  /** Whether this start holds the schema lock around its schema writes. */
  takesHold: boolean;
}

/**
 * A production start serves the structure `nextly migrate` made and defines
 * none: no table, column, translation table or PostgreSQL schema. Where the
 * app runs migrations at start, that step is `nextly migrate`'s and may, as the
 * command does; the rest of the start defines none either.
 */
function startStructureOf(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): StartStructure {
  const planOnly = options.mode === "plan-only";
  // A plan-only start serves the stored schema as a production start does.
  const productionStart =
    planOnly || (options.start === true && isProductionStart());
  const migratesAtStart =
    !planOnly &&
    productionStart &&
    config.db?.runMigrationsOnBoot === true &&
    !isNextBuildPhase();
  return {
    productionStart,
    migratesAtStart,
    mayDefine: !productionStart || migratesAtStart,
    planOnly,
    takesHold: !planOnly && takesDevelopmentStartHold(),
  };
}

/**
 * Against a database with no Nextly tables, a production start creates
 * nothing and refuses, naming `nextly migrate` (`assertDatabaseSetUp`): one
 * without migrations at start before anything reads the database, one with
 * them once they have run, which set such a database up unless they failed. In
 * `next build` the build's own refusal answers, naming the build
 * (`refuseUnmigratedDatabaseInBuildPhase`).
 */
async function refuseDatabaseNotSetUp(
  adapter: DrizzleAdapter,
  structure: StartStructure,
  /** Asked at both points; it answers at the one that applies to this start. */
  at: "before migrations at start" | "after migrations at start"
): Promise<void> {
  if (!structure.productionStart || isNextBuildPhase()) return;
  if ((at === "after migrations at start") !== structure.migratesAtStart) {
    return;
  }
  const { assertDatabaseSetUp } = await import("../init/first-run");
  await assertDatabaseSetUp(adapter);
}

/** PostgreSQL's code for a schema that does not exist. */
const INVALID_SCHEMA_NAME = "3F000";

/** Whether `error`, or an error it wraps, carries the SQLSTATE `code`. */
function carriesSqlState(error: unknown, code: string): boolean {
  for (let at: unknown = error, hops = 0; hops < 4; hops++) {
    if (typeof at !== "object" || at === null) return false;
    if (Reflect.get(at, "code") === code) return true;
    at = Reflect.get(at, "cause");
  }
  return false;
}

/**
 * Creates the SchemaRegistry with the static system tables and makes it the
 * adapter's table resolver, touching no database.
 *
 * Separate from {@link initializeSchemaRegistry} because the schema lock
 * writes its rows through the resolver: the development start takes the lock
 * after this and before that, so every schema write of the start runs inside
 * it. `undefined` when the registry could not be set up, as
 * `initializeSchemaRegistry` then returns too.
 */
export async function createSchemaRegistry(
  adapter: DrizzleAdapter
): Promise<SchemaRegistry | undefined> {
  try {
    const { SchemaRegistry } = await import("../database/schema-registry");
    const { getDialectTables } = await import("../database/index");
    const { getFieldGroupRegistryAliases } = await import(
      "../domains/field-groups/storage/registry-schemas"
    );
    const dialect = adapter.getCapabilities().dialect;
    const registry = new SchemaRegistry(dialect);

    container.registerSingleton("schemaRegistry", () => registry);

    // Step 1: Register static system tables. The field-group registry is
    // declared under both of its names so a database whose storage migration
    // has run is addressable — the schema registry keys a table by the
    // physical name its Drizzle object carries, so the renamed table has no
    // handle otherwise. Kept out of the push bundle above deliberately.
    registry.registerStaticSchemas({
      ...getDialectTables(dialect),
      ...getFieldGroupRegistryAliases(dialect),
    });
    adapter.setTableResolver(registry);
    return registry;
  } catch {
    // SchemaRegistry setup failed entirely — adapter falls back to
    // executeQuery for basic operations.
    return undefined;
  }
}

/**
 * The names an empty database starts its field groups on (`new-database-naming`), or undefined
 * for one already set up. A probe that fails refuses nothing: first-run setup makes the same probe
 * and reports it, and takes the history's names where it answers there.
 */
async function newSiteNamingAtStart(
  adapter: DrizzleAdapter,
  projectRoot: string,
  config: { db?: { migrationsDir?: string } }
): Promise<"legacy" | "current" | undefined> {
  const { databaseIsEmpty, emptyDatabaseFieldGroupNaming } = await import(
    "../domains/schema/migrate/new-database-naming"
  );
  const empty = await databaseIsEmpty(adapter).catch(() => undefined);
  if (empty === false) return undefined;
  const naming = emptyDatabaseFieldGroupNaming(
    resolve(projectRoot, config.db?.migrationsDir ?? DEFAULT_MIGRATIONS_DIR)
  );
  return empty === true ? naming : naming.catch(() => undefined);
}

/**
 * Completes the SchemaRegistry {@link createSchemaRegistry} set up with the
 * dynamic collections/singles/components, so that Drizzle CRUD queries work
 * for every table in every adapter context (CLI + API routes), running
 * first-run setup on a new database first.
 *
 * Static tables come from compile-time Drizzle schema definitions.
 * Dynamic tables come from the `dynamic_collections`, `dynamic_singles`,
 * and `dynamic_components` DB tables and are generated at runtime.
 */
export async function initializeSchemaRegistry(
  adapter: DrizzleAdapter,
  registry: SchemaRegistry | undefined,
  extensionSchema: ExtensionSchema | undefined,
  /** What the configuration declares, so an entity removed from code is told apart. */
  declared: Pick<NextlyServiceConfig, "collections" | "singles">,
  options: {
    /**
     * Told, where given, whether every definition registered: every registry
     * read and every row loaded (`loadDynamicTables`' failures), the field
     * group registry found, and every field group's discriminator read. Only
     * a complete load may be recorded as the one the start served
     * (`definitionsLoaded`); a partial one is left for the first follow to
     * load again.
     */
    completeness?: { complete: boolean };
    /**
     * Whether a translated entity's missing translation table is created. A
     * production start creates none: the entity is registered as it is, and
     * its reads and writes say the table is not ready.
     */
    createMissingCompanions: boolean;
    /**
     * The names a new database's field-group storage starts on, where this
     * start sets one up (`ensureFirstRunSetup`). Absent, the current names.
     */
    newSiteFieldGroupNaming?: "legacy" | "current";
  }
): Promise<SchemaRegistry | undefined> {
  if (registry === undefined) return undefined;
  // Every load below that falls short says so, for `options.completeness`.
  const incomplete = (): void => {
    if (options.completeness) options.completeness.complete = false;
  };
  const noteLoad = (loaded: { failures: readonly unknown[] }): void => {
    if (loaded.failures.length > 0) incomplete();
  };
  try {
    const { declaredSlugsOf } = await import(
      "../domains/dynamic-collections/services/removed-from-code"
    );
    const dialect = adapter.getCapabilities().dialect;

    // Step 1.5 (F8 PR 6): first-run static-table push. Probes for
    // `nextly_migration_journal` and, if missing, creates the static
    // schema via freshPushSchema. Must run BEFORE Step 2's
    // loadDynamicTables — that step queries `dynamic_collections`
    // which doesn't exist on a brand-new DB. Failure-safe (logs but
    // doesn't throw); see init/first-run.ts.
    try {
      const { ensureFirstRunSetup, firstStartSchemaLock } = await import(
        "../init/first-run"
      );
      // initializeSchemaRegistry doesn't have resolvedLogger in scope;
      // console is the right fallback because first-run is a one-time
      // user-visible event and the boot logger wiring isn't done yet.
      const firstRun = await ensureFirstRunSetup({
        adapter,
        extensionSchema,
        logger: consoleLogger,
        // Several processes may start on the same new database at once.
        holdSchemaLock: firstStartSchemaLock(adapter, consoleLogger),
        ...(options.newSiteFieldGroupNaming === undefined
          ? {}
          : { newSiteFieldGroupNaming: options.newSiteFieldGroupNaming }),
      });
      // A start that set a new database up changed what the start's shared
      // reads found: they are read again.
      if (firstRun.ranSetup && startRegistryNow() !== undefined) {
        beginStartReads(adapter);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      consoleLogger.warn(
        `[registerServices] First-run setup helper crashed: ${msg}. Continuing.`
      );
    }

    // Step 2: Dynamic collections. Main table and, for a localized one, its
    // `_locales` companion — one registration through the shared registrar, so
    // singles below and the boot-time reload cannot register a different half.
    noteLoad(
      await loadDynamicTables(
        adapter,
        "dynamic_collections",
        async (tableName, fields, hasStatus, localized, builderOwned) => {
          const { registerDynamicEntitySchema } = await import(
            "../domains/schema/services/register-dynamic-entity"
          );
          await registerDynamicEntitySchema({
            adapter,
            registry,
            dialect,
            kind: "collection",
            tableName,
            fields: fields as FieldDefinition[],
            status: hasStatus === true,
            localized,
            builderOwned,
            createMissingCompanion: options.createMissingCompanions,
          });
        },
        // A collection removed from code is registered only while its tables
        // stand, so this boot does not create its dropped translation table.
        // A production start takes the rows from its one reading of them.
        {
          declaredSlugs: declaredSlugsOf(declared.collections),
          registry: startRegistryNow(),
        }
      )
    );

    // Step 3: Dynamic singles — the same registration as collections above,
    // asked about a different owner.
    noteLoad(
      await loadDynamicTables(
        adapter,
        "dynamic_singles",
        async (tableName, fields, hasStatus, localized, builderOwned) => {
          const { registerDynamicEntitySchema } = await import(
            "../domains/schema/services/register-dynamic-entity"
          );
          await registerDynamicEntitySchema({
            adapter,
            registry,
            dialect,
            kind: "single",
            tableName,
            fields: fields as FieldDefinition[],
            status: hasStatus === true,
            localized,
            builderOwned,
            createMissingCompanion: options.createMissingCompanions,
          });
        },
        // The same rule for a Single removed from code.
        {
          declaredSlugs: declaredSlugsOf(declared.singles),
          registry: startRegistryNow(),
        }
      )
    );

    // Step 3.5: Plugin and app extension tables. Without this they reached
    // the registry only on an HMR reload, so after a plain boot no extension
    // table was part of the relations config and `ctx.db.query.<table>` was
    // undefined. The reload re-registers through the same function.
    registerExtensionTables(registry, extensionSchema);

    // Step 4: Dynamic components (comp_* tables). Components have no status
    // column, but a localized component omits its translatable columns from the
    // main comp_ table and registers/creates its companion `comp_<slug>_locales`.
    // 🔴 Resolved, not assumed. `loadDynamicTables` swallows a failed read as
    // the fresh-database case, so addressing a renamed registry by its legacy
    // name does not raise — it registers nothing, and every field-group table
    // is unaddressable until someone notices reads returning empty.
    // Collected first, registered second. `introspectLiveSnapshot` issues
    // separate column and index catalog queries — plus the identifier-case
    // query on MySQL — so resolving inside the per-row callback would cost two
    // or three metadata round trips PER field group at every boot. One pass
    // over the rows makes it one batch for the whole set, which is what
    // `registerComponentSchemas` already does.
    const loadedFieldGroups: Array<{
      tableName: string;
      fields: FieldConfig[];
      localized: boolean;
      /** Ownership as the registry reported it; `undefined` where it is too old to say. */
      builderOwned: boolean | undefined;
    }> = [];
    // Resolved inside the same best-effort boundary as the load it feeds. An
    // `await` in the argument position rejects BEFORE `loadDynamicTables`
    // enters its own `try`, so a transient catalog failure would escape to
    // `initializeSchemaRegistry`'s outer catch — which returns `undefined` and
    // skips config-table registration entirely, discarding a registry that was
    // otherwise fine.
    const fieldGroupRegistry = await resolveFieldGroupRegistryName(
      adapter
    ).catch(() => undefined);
    if (fieldGroupRegistry === undefined) incomplete();
    noteLoad(
      await loadDynamicTables(
        adapter,
        fieldGroupRegistry ?? STORAGE_FORMAT.registryTable,
        (tableName, fields, _hasStatus, localized, builderOwned) => {
          loadedFieldGroups.push({
            tableName,
            fields: fields as FieldConfig[],
            localized,
            builderOwned,
          });
          return Promise.resolve();
        },
        { registry: startRegistryNow() }
      )
    );
    // Resolved per table even though it is one query: the migration renames the
    // registry last, and a table an author named itself keeps its own name
    // while its column still moves, so the two generations can be mixed across
    // the very set being registered here.
    // Never rejects, so this cannot reach `initializeSchemaRegistry`'s outer
    // catch — which returns `undefined` and skips config-table registration
    // entirely, discarding a boot that was otherwise fine over one metadata
    // probe. A table it could not speak for is absent from the map.
    // With each table's columns, read by the same catalog listing, so a field inside a group with
    // no name whose column the table lacks yet is left out of its runtime table
    // (`RuntimeSchemaOptions.heldColumns`).
    const fieldGroupTableColumns = await resolveKnownTableColumns(
      adapter,
      loadedFieldGroups.map(entry => entry.tableName)
    );
    for (const {
      tableName,
      fields,
      localized,
      builderOwned,
    } of loadedFieldGroups) {
      const held = fieldGroupTableColumns.get(tableName);
      const typeColumn = held?.typeColumn;
      if (typeColumn === undefined) {
        // 🔴 Left unregistered rather than registered on a guess.
        //
        // Both outcomes break this group's reads and writes until the next
        // boot, so the choice is only in how. A guessed discriminator fails
        // inside SQL, naming a column nobody wrote, and a dynamic-zone write
        // would be aiming at that column; an absent registration fails as an
        // unknown table, which says what actually happened. The same policy
        // `loadDynamicTables` already applies to a row it cannot turn into a
        // schema.
        consoleLogger.warn(
          `[Nextly schema] Could not read the discriminator column of ` +
            `'${tableName}'; leaving it unregistered rather than addressing ` +
            `it by a name that was not verified. Field-group reads and writes ` +
            `for it will fail until the next start.`
        );
        incomplete();
        continue;
      }
      const { FieldGroupSchemaService } = await import(
        "../services/field-groups/field-group-schema-service"
      );
      const compSchemaService = new FieldGroupSchemaService(dialect);
      // Where the component's translatable columns live, for its table and its companion alike.
      const perLanguage = storesPerLanguage({ localized });
      const runtimeTable = compSchemaService.generateRuntimeSchema(
        tableName,
        fields,
        { localized: perLanguage, typeColumn, heldColumns: held?.columns }
      );
      registry.registerDynamicSchema(tableName, runtimeTable);
      if (perLanguage) {
        if (options.createMissingCompanions) {
          // The one making of a field group's translation table, which the
          // reload after the migrations at start asks of too.
          const { ensureFieldGroupCompanion } = await import(
            "../init/field-group-companions"
          );
          await ensureFieldGroupCompanion(adapter, {
            tableName,
            fields,
            builderOwned,
            dialect,
          });
        }
        const { buildCompanionRuntimeTable } = await import(
          "../domains/i18n/runtime/companion-registration"
        );
        const companion = buildCompanionRuntimeTable({
          slug: tableName,
          tableName,
          fields: fields as { name: string; type: string }[],
          dialect,
          localized: true,
          status: false,
        });
        if (companion) {
          registry.registerDynamicSchema(
            companion.companionTableName,
            companion.table
          );
        }
      }
    }

    return registry;
  } catch {
    // SchemaRegistry setup failed entirely — adapter falls back to
    // executeQuery for basic operations.
    return undefined;
  }
}

/**
 * Publish each code-first collection/single's webhook recording policy from the
 * live config into the process-level registry. Runs unconditionally at boot
 * (independent of the schema registry) so a `webhooks: false` opt-out is honored
 * on every path — including the executeQuery fallback taken when the schema
 * registry fails to initialize, where `registerConfigTablesInResolver` never
 * runs.
 */
/**
 * The slugs a list of config entities declares, skipping any malformed entry
 * without a slug. Used to tell the stored-policy publisher which slugs the
 * code-first config owns.
 */
function collectSlugs(
  entities: Array<{ slug?: string }> | undefined
): Set<string> {
  const slugs = new Set<string>();
  for (const entity of entities ?? []) {
    if (entity.slug) slugs.add(entity.slug);
  }
  return slugs;
}

/**
 * The webhook-recording decisions a start publishes, for a command that runs without one, such as
 * `nextly migrate`'s workflow pass: the configuration's own (`publishWebhookRecordingPolicies`),
 * then the opt-outs the registries store for entities the configuration does not own, read once.
 * An entity with `webhooks: false` then records no event from the command, as from a request.
 */
export async function publishRecordingPoliciesForCommand(
  adapter: DrizzleAdapter,
  config: RecordingPolicyConfig
): Promise<void> {
  publishWebhookRecordingPolicies(config);
  await publishStoredWebhookRecordingPolicies(adapter, {
    collections: collectSlugs(config.collections),
    singles: collectSlugs(config.singles),
  });
}

/** What the recording decisions are read from: the entities and the plugins that contribute some. */
type RecordingPolicyConfig = Pick<
  NextlyServiceConfig,
  "plugins" | "collections" | "singles"
>;

function publishWebhookRecordingPolicies(config: RecordingPolicyConfig): void {
  // Provenance comes from the plugin contribution list, not the optional
  // `admin.isPlugin` flag: a plugin's opt-out must be tagged `plugin` (so a
  // code-first reconcile never prunes it) even when the plugin never sets that
  // presentation flag.
  const pluginCollections = collectPluginContributedSlugs(
    config.plugins,
    "collections"
  );
  const pluginSingles = collectPluginContributedSlugs(
    config.plugins,
    "singles"
  );
  for (const collection of config.collections ?? []) {
    const slug = (collection as { slug?: string }).slug;
    if (!slug) continue;
    const resolved = resolveWebhookRecording(
      (
        collection as {
          webhooks?:
            | boolean
            | {
                record?: boolean;
                emit?: { event?: unknown; fields?: unknown };
              };
        }
      ).webhooks
    );
    setWebhookRecording(
      "collection",
      slug,
      resolved.record,
      pluginCollections.has(slug) ? "plugin" : "code",
      resolved.emit
    );
  }
  for (const single of config.singles ?? []) {
    const slug = (single as { slug?: string }).slug;
    if (!slug) continue;
    setWebhookRecording(
      "single",
      slug,
      resolveWebhookRecording(
        (single as { webhooks?: boolean | { record?: boolean } }).webhooks
      ).record,
      pluginSingles.has(slug) ? "plugin" : "code"
    );
  }
}

function logStorageConfiguration(
  mediaStorage: MediaStorage,
  storagePlugins: StoragePlugin[] | undefined,
  logger: Logger
): void {
  const configuredCollections = mediaStorage.getConfiguredCollections();
  if (configuredCollections.length > 0) {
    logger.info?.(
      `Storage plugins configured for collections: ${configuredCollections.join(", ")}`
    );
    return;
  }
  if (storagePlugins && storagePlugins.length > 0) {
    logger.info?.("Storage plugins registered (no collections configured)");
    return;
  }
  logger.info?.("Using default local storage");
}

/**
 * Syncs code-first collections from `transformedConfig.collections` to the
 * DB registry, registers their access rules, and (when possible)
 * auto-creates their tables so plugin-provided collections work without
 * a separate CLI run.
 */
/**
 * Publish every code-defined `access` block to the RBAC service.
 *
 * The access decision resolves these from an in-memory registry, and a slug missing
 * from it falls through to the caller's stored permissions — so a rule that is
 * never registered does not fail closed, it stops applying. A restrictive
 * `access.read` silently stops restricting.
 *
 * Registration therefore runs for its own reasons rather than as a step of the
 * collection sync: a config with no code-first collections still has Singles
 * whose rules have to apply, and the sync returns early for exactly that config.
 */
function registerCodeDefinedAccess(
  transformedConfig: NextlyServiceConfig
): void {
  const rbacService = container.get<RBACAccessControlService>(
    "rbacAccessControlService"
  );
  // Which collections the configuration closes to super-admin, and how the
  // marks set in the admin are read: registered with the rules, so every way
  // in that asks the rules asks these too.
  declareClosedToSuperAdmin(transformedConfig.collections ?? []);
  useStoredClosedMarks(executor =>
    readStoredClosedMarks(container.get<MetaService>("metaService"), executor)
  );
  // The targets a command asks the same rules through (`codeDefinedAccessTargets`).
  for (const target of codeDefinedAccessTargets(transformedConfig)) {
    if (target.kind === "collection") {
      rbacService.registerCollectionAccess(target.slug, target.access);
    } else {
      rbacService.registerSingleAccess(target.slug, target.access);
    }
  }
}

/**
 * Each attached workflow, with its definition hash and the configuration file
 * that registers it, refusing the boot when an attachment cannot keep drafts.
 * Reads only: a component the configuration defines is judged as written,
 * before the sync stores it; a Builder component the reconcile is about to
 * change, with the fields it is about to store; and any other from the
 * registry.
 */
async function judgeWorkflows(
  transformedConfig: NextlyServiceConfig,
  changedBuilderComponents: ReadonlyArray<ReconciledBuilderEntity>,
  builder: {
    collections: BuilderWorkflowTarget[];
    singles: BuilderWorkflowTarget[];
    /** The configuration as code still owns it: the code's side of the judgement. */
    code: NextlyServiceConfig;
    unread: readonly string[];
  },
  logger: Logger
): Promise<WorkflowJudgement> {
  // Whether such a component is translated is the stored row's: the
  // reconcile changes its fields only.
  const builderComponents = await Promise.all(
    changedBuilderComponents.map(async component => {
      const stored = await container
        .get<FieldGroupRegistryService>("fieldGroupRegistryService")
        .getComponentBySlug(component.slug);
      return {
        slug: component.slug,
        fields: component.fields ?? [],
        localized: stored?.localized === true,
      };
    })
  );
  const judgement = await judgeWorkflowAttachments(
    builder.code,
    await bootConfigPath(),
    {
      components: [
        ...(transformedConfig.fieldGroups ?? []),
        ...builderComponents,
      ],
    },
    { collections: builder.collections, singles: builder.singles }
  );
  if (builder.unread.length > 0) judgement.builderRowsUnread = builder.unread;
  // A Builder entity whose workflow cannot be used starts without one: said in the start-up log,
  // and kept for the admin to read once the judgement is published.
  const definitionFile =
    transformedConfig.db?.uiSchemaFile ?? DEFAULT_DB_CONFIG.uiSchemaFile;
  for (const fallback of judgement.fallbacks) {
    logger.warn?.(workflowFallbackWarning(fallback, definitionFile));
  }
  return judgement;
}

/**
 * The `nextly.config.ts` this boot was configured from, as the loader finds
 * it, or `null` when it cannot be found. The path is shown in Settings beside
 * each workflow and decides nothing, so a boot whose config file cannot be
 * located (an app that passes its config directly, a bundle without the
 * file) records none rather than failing.
 */
async function bootConfigPath(): Promise<string | null> {
  try {
    // Loaded here, not at the top: the config loader reaches back into this
    // module's graph.
    const { findNextlyConfig } = await import("../cli/utils/config-loader");
    return findNextlyConfig(process.cwd()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Replace one kind's deferral set from a boot sync that actually RAN.
 *
 * 🔴 Called only after the sync resolved, never from the reset that precedes
 * it. `resetWidgetRegistries` runs before any metadata has been synced, so
 * clearing there would publish "nothing is withheld" on the strength of work
 * that has not happened -- and the sync can then fail and be caught, leaving
 * the registry as stale as the previous reload found it while the set says
 * otherwise. Replacing it HERE means a previous boot's refusal is cleared by
 * the pass that earned the right to clear it, and retained when the sync
 * throws, because this line is never reached.
 *
 * The set is the slugs whose registry WRITE did not land -- not everything the
 * sync reported an error for. A slug that errored AFTER its row was written
 * has current metadata, and withholding its source would hide a working card.
 */
async function publishBootDeferrals(
  kind: DeferrableEntityKind,
  syncResult: unknown
): Promise<void> {
  const { setDeferredEntities } = await import(
    "../domains/widgets/deferred-entities"
  );
  setDeferredEntities(kind, unwrittenSlugs(syncResult));
}

/**
 * The configuration's collections as the code-first sync stores them: the
 * projection every sync route shares, so what boot stores and publishes for a
 * collection is what reload and `db:sync` store and publish for it.
 */
function codeFirstCollectionConfigs(
  transformedConfig: NextlyServiceConfig
): CodeFirstCollectionConfig[] {
  // Provenance (D14): tag each collection by who contributed it. A slug that a
  // resolved plugin declares in `contributes.collections` is `plugin:<name>`;
  // everything else (app code-first) is `code`. Drives locking + `nextly prune`.
  // The rule `nextly migrate`'s registry writer gives a row it creates, too.
  const sources = pluginEntitySources(transformedConfig.plugins ?? []);
  return (transformedConfig.collections ?? []).map(collection =>
    toCodeFirstCollectionConfig(
      collection,
      collectionOwner(sources, collection.slug)
    )
  );
}

/**
 * What a production start does in place of the code-first sync: it publishes,
 * in this process, what the configuration declares (the collections' write
 * options and declared fields, the Singles' live definitions, the code-defined
 * access, the declared entities and the workflows) and writes nothing. The
 * registry rows, the permissions and each entity's migration status stay as
 * `nextly migrate` left them, so a build older or newer than the one that
 * migrated the database changes none of them, and the number of statements
 * the start sends does not grow with the number of entities. A declared field
 * the database was not migrated for is answered as not migrated where a read
 * or write reaches it.
 */
/**
 * Log each code-first collection or Single whose registry row a production
 * start finds missing or lacking a field the build declares
 * (`registry-rows-behind-build`), from the rows the start read, sending no
 * statement of its own. Never fails the start.
 */
async function reportStartRowsBehindBuild(
  transformedConfig: NextlyServiceConfig,
  logger: Logger
): Promise<void> {
  const registry = startRegistryNow();
  if (registry === undefined) return;
  try {
    const [{ reportRowsBehindBuild }, { toCodeFirstSingleConfig }] =
      await Promise.all([
        import("./registry-rows-behind-build"),
        import("../domains/singles/services/single-registry-service"),
      ]);
    const singleSources = pluginEntitySources(
      transformedConfig.plugins ?? []
    ).singles;
    await reportRowsBehindBuild(
      registry,
      [
        ...codeFirstCollectionConfigs(transformedConfig).map(config => ({
          kind: "collection" as const,
          slug: config.slug,
          fields: config.fields,
        })),
        ...(transformedConfig.singles ?? []).map(single => {
          const config = toCodeFirstSingleConfig(
            single,
            singleSources.get(single.slug) ?? "code"
          );
          return {
            kind: "single" as const,
            slug: config.slug,
            fields: config.fields,
          };
        }),
      ],
      logger
    );
  } catch (error) {
    logger.debug("The registry rows could not be compared with the build", {
      error,
    });
  }
}

async function publishDeclaredCodeFirstEntities(
  transformedConfig: NextlyServiceConfig,
  judgement: WorkflowJudgement
): Promise<void> {
  publishCollectionDbOptions(codeFirstCollectionConfigs(transformedConfig));
  publishDeclaredCollectionFields(transformedConfig.collections ?? []);
  container
    .get<SingleRegistryService>("singleRegistryService")
    .setCodeFirstSingles(transformedConfig.singles ?? []);
  registerCodeDefinedAccess(transformedConfig);
  publishDeclaredEntities(transformedConfig);
  // Nothing was refused a write, since nothing was written: this start's
  // set replaces whatever an earlier registration in this process published.
  await publishBootDeferrals("collection", undefined);
  await publishBootDeferrals("single", undefined);
  publishWorkflowJudgement(judgement);
}

/**
 * Answers whether the collections registry was found not yet created (every
 * sync error a missing table), which boot tolerates so `/setup` can run.
 */
async function syncCodeFirstCollections(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /** Collects this kind's missing tables for `createMissingCodeFirstTables`. */
  work: BootTableWork
): Promise<boolean> {
  if (
    !transformedConfig.collections ||
    transformedConfig.collections.length === 0
  ) {
    // Published even with nothing to sync: the options are the config's, and
    // a config with no code-first collections declares none. Returning first
    // would leave whatever an earlier registration in this process published
    // — an `allowIdOnCreate` a later collection of the same slug would inherit.
    publishCollectionDbOptions([]);
    publishDeclaredCollectionFields([]);
    return false;
  }

  const collectionRegistry = container.get<CollectionRegistryService>(
    "collectionRegistryService"
  );

  // Wire schema-cache invalidation before sync so a dbName change drops the
  // stale Drizzle table from CollectionFileManager on the next request.
  if (container.has("collectionService")) {
    try {
      const collectionService = container.get<{
        invalidateSchemaForSlug: (slug: string) => void;
      }>("collectionService");
      collectionRegistry.setOnTableNameChanged((slug: string) => {
        collectionService.invalidateSchemaForSlug(slug);
      });
    } catch (err) {
      logger.warn?.(
        `[registerServices] Could not wire tableName-change cache invalidation: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const codeFirstConfigs = codeFirstCollectionConfigs(transformedConfig);

  // Boot's one publish of the collection db options, from the same projection
  // the sync stores, and before it: they are the config's, not the
  // database's, so they hold whatever the rows below do.
  publishCollectionDbOptions(codeFirstConfigs);
  // The fields each collection declares, kept in this process so a read or
  // write that meets a declared field the database lacks names it.
  publishDeclaredCollectionFields(transformedConfig.collections);

  // A start's own seeding ensures every entity's permissions once it has
  // registered the services, so the sync leaves them to it and each is
  // ensured once. A caller with no seeding to follow has the sync seed them.
  const syncResult = await collectionRegistry.syncCodeFirstCollections(
    codeFirstConfigs,
    { seedPermissions: !bootSeedingFollows() }
  );

  logger.info?.(
    `Collections registered: ${syncResult.created.length} created, ${syncResult.updated.length} updated, ${syncResult.unchanged.length} unchanged`
  );

  // This boot has now spoken for the collections: whatever a previous boot's
  // reload refused is either fixed or reported here, so its set is replaced
  // rather than inherited.
  await publishBootDeferrals("collection", syncResult);

  // On a fresh database the dynamic_collections table hasn't been created
  // by migrations yet, so every sync fails with "does not exist". That's
  // expected — the app should still start so the /setup endpoint works.
  if (syncResult.errors.length > 0) {
    // Not brought in line, so the next development start checks them again.
    for (const { slug } of syncResult.errors) markNotInLine("collection", slug);
    const allAreMissingTable = syncResult.errors.every(
      e =>
        e.error.includes("does not exist") ||
        e.error.includes("no such table") ||
        e.error.includes("doesn't exist")
    );

    if (allAreMissingTable) {
      logger.warn?.(
        `Collections sync skipped (database tables not yet created — run migrations first). ${syncResult.errors.length} collection(s) deferred.`
      );
      return true;
    } else {
      const errorDetails = syncResult.errors
        .map(e => `  - ${e.slug}: ${e.error}`)
        .join("\n");
      throw new Error(`Failed to register collections:\n${errorDetails}`);
    }
  }

  // Runtime auto-sync: create database tables for new/updated collections.
  // Treats dev databases as sandboxes where schema changes are auto-applied.
  const collectionsNeedingTableSync = [
    ...syncResult.created,
    ...syncResult.updated,
  ];

  // Also check unchanged collections that might be missing their tables.
  // Resolve via the config's dbName (falling back to slug) so dbName-using
  // collections check the correct physical table.
  const collectionsBySlug = new Map(
    (transformedConfig.collections ?? []).map(c => [c.slug, c])
  );
  // Asked of one listing of the tables there are, read once, rather than of the
  // database once per collection: a table dropped since the last start is
  // still found missing, at the same cost for five collections as for fifty.
  // Compared exactly, as the database compares a quoted table name.
  let existingTables: Promise<Set<string> | null> | undefined;
  const tableIsThere = async (tableName: string): Promise<boolean> => {
    // In the schema the tables are configured to live in (PostgreSQL), which
    // the listing would otherwise read as `public`.
    existingTables ??= adapter.listTables(adapter.getConfiguredSchema?.()).then(
      names => new Set(names),
      () => null
    );
    const listed = await existingTables;
    return listed ? listed.has(tableName) : adapter.tableExists(tableName);
  };
  for (const slug of syncResult.unchanged) {
    const collection = collectionsBySlug.get(slug);
    const baseTableName = collection?.dbName ?? slug.replace(/-/g, "_");
    const tableName = baseTableName.startsWith("dc_")
      ? baseTableName
      : `dc_${baseTableName}`;
    try {
      const tableExists = await tableIsThere(tableName);
      if (!tableExists) {
        logger.info?.(
          `Table ${tableName} missing for registered collection ${slug}, adding to sync`
        );
        collectionsNeedingTableSync.push(slug);
      }
    } catch {
      // Ignore table check errors.
    }
  }

  if (collectionsNeedingTableSync.length === 0) return false;

  logger.info?.(
    `Auto-syncing ${collectionsNeedingTableSync.length} collection table(s)...`
  );

  // Only collections whose physical tables DO NOT EXIST are handed to the
  // pipeline, which creates them in the one boot apply shared with singles and
  // field groups (`createMissingCodeFirstTables`). Why only missing ones:
  //
  //   The pipeline runs the classifier on every diff. If we passed
  //   collections with existing tables, the classifier could emit
  //   add_not_null_with_nulls or add_required_field_no_default events
  //   for drift between the live table and the new config. Those
  //   events trigger the (terminal) PromptDispatcher, which throws
  //   TTYRequiredError on production deploys (Docker, PM2, systemd).
  //   That would crash boot where the legacy code silently skipped.
  //
  //   By restricting to truly-missing tables, the pipeline only sees
  //   add_table ops — pure additive, no prompts, no TTY dependency.
  //
  //   Drift on existing tables is intentionally not handled here —
  //   the dev-server.ts auto-sync (manual `nextly db:sync`) and the
  //   HMR reload-config path remain the canonical drift-handling
  //   entry points (those have a TTY and accept prompts).
  const { generateRuntimeSchema } = await import(
    "../domains/schema/services/runtime-schema-generator"
  );
  const syncDialect = adapter.getCapabilities().dialect;
  const createdHere = new Set(syncResult.created);

  for (const collection of transformedConfig.collections) {
    if (!collectionsNeedingTableSync.includes(collection.slug)) continue;
    const slug = collection.slug;
    const baseTableName = collection.dbName ?? slug.replace(/-/g, "_");
    const tableName = baseTableName.startsWith("dc_")
      ? baseTableName
      : `dc_${baseTableName}`;

    // Skip collections whose tables already exist — the pipeline's
    // diff would compare against the live table and could emit
    // interactive events. Mirrors legacy `skipExistingTables: true`.
    let tableExists = false;
    try {
      tableExists = await adapter.tableExists(tableName);
    } catch {
      // Defensive: treat introspect failure as "table missing" so
      // the pipeline can attempt to create it. If it really exists
      // and we're wrong, drizzle-kit will emit `CREATE TABLE IF NOT
      // EXISTS`-equivalent semantics or a no-op diff.
    }
    if (tableExists) {
      logger.info?.(`Table ${tableName} already exists for ${slug}, skipping`);
      // A row this sync created over a table already there describes that table, so it is applied.
      // One it updated says what the registry decided: a changed definition is pending until a
      // migration makes it, as this start changes no table.
      if (createdHere.has(slug)) {
        await collectionRegistry
          .updateMigrationStatus(slug, "applied")
          .catch(() => {});
      }
      continue;
    }

    // Why: forward the code-first `status: true` flag so the diff
    // pipeline's first-run CREATE TABLE includes the system status
    // column. Without this, `defineCollection({ status: true })` would
    // silently come up with no status column on this auto-sync path
    // (boot-time fast track for collections whose tables don't exist
    // yet). Mirrors the same forwarding done for HMR in
    // init/reload-config.ts.
    const desired: DesiredCollection = {
      slug,
      tableName,
      fields: collection.fields ?? [],
      status: (collection as { status?: boolean }).status === true,
      // i18n: carry the localized flag so the boot-time push pipeline omits translatable
      // columns from the main table (they live in the companion `_locales` table). Without
      // this the main table is created WITH the translatable columns and no companion is
      // ever provisioned — the exact "no _locales table" failure on a fresh boot.
      localized: (collection as { localized?: boolean }).localized === true,
      // The compound indexes the collection declares, created with its table.
      // A table made here without them would carry none until a later push,
      // and a declared unique index would enforce nothing in the meantime.
      ...(collection.indexes !== undefined
        ? { indexes: collection.indexes }
        : {}),
    };
    work.desired.collections[slug] = desired;

    // Post-apply: update migration_status + register runtime schemas in
    // the adapter resolver. The pipeline owns CREATE TABLE; these are
    // app-level concerns that stay in the boot path.
    work.followUps.push({
      tableName,
      onMissing: () => {
        logger.warn?.(`Auto-sync did not create ${tableName} for ${slug}`);
      },
      afterCreate: async () => {
        await collectionRegistry
          .updateMigrationStatus(slug, "applied")
          .catch(() => {});
        logger.info?.(`Created table ${tableName} for ${slug}`);

        try {
          // Read fields back from dynamic_collections (the pipeline's
          // apply already wrote them) so the runtime schema mirrors
          // exactly what's in the DB. Belt-and-braces against any in-
          // memory drift between transformedConfig and persisted state.
          const rows = await adapter.executeQuery<{ fields: string }>(
            `SELECT fields FROM dynamic_collections WHERE table_name = '${tableName}'`
          );
          if (!rows[0]) return;
          const fields =
            typeof rows[0].fields === "string"
              ? JSON.parse(rows[0].fields)
              : rows[0].fields;
          if (!Array.isArray(fields) || fields.length === 0) return;
          // Why: forward the desired status + localized flags so the live runtime
          // table descriptor matches what the pipeline applied — the main table
          // omits translatable columns (they live in the companion), keeping config
          // and runtime in lockstep.
          // Where the translatable columns live, for the table and its companion alike.
          const localized = storesPerLanguage(desired);
          const { table: runtimeTable } = generateRuntimeSchema(
            tableName,
            fields,
            syncDialect,
            { status: desired.status === true, localized }
          );
          const resolver = (
            adapter as unknown as {
              tableResolver?: {
                registerDynamicSchema?: (name: string, table: unknown) => void;
              };
            }
          ).tableResolver;
          if (
            !resolver ||
            typeof resolver.registerDynamicSchema !== "function"
          ) {
            return;
          }
          resolver.registerDynamicSchema(tableName, runtimeTable);
          // i18n: the push pipeline excludes companion tables, so create the
          // localized collection's companion here (idempotent) and register its
          // runtime table — the fix for "no _locales table" on a fresh code-first boot.
          if (localized) {
            const { ensureCompanionTable } = await import(
              "../domains/i18n/runtime/companion-io"
            );
            const created = await ensureCompanionTable(adapter, {
              // This branch boots entities declared in nextly.config.ts.
              builtBy: "codeFirst" as const,
              slug,
              tableName,
              fields,
              dialect: syncDialect,
              status: publishesPerLanguage(desired),
            });
            // A table made here gets its per-language unique indexes, as
            // `nextly migrate` makes them: the table alone would accept a
            // unique value twice.
            if (created) {
              const { reconcileCompanionUniquesAtStart } = await import(
                "../domains/i18n/runtime/companion-unique-reconcile"
              );
              await reconcileCompanionUniquesAtStart(
                adapter,
                { builtBy: "codeFirst" as const, slug, tableName, fields },
                message => logger.warn?.(message)
              );
            }
            const { buildCompanionRuntimeTable } = await import(
              "../domains/i18n/runtime/companion-registration"
            );
            const companion = buildCompanionRuntimeTable({
              slug,
              tableName,
              fields,
              dialect: syncDialect,
              localized: true,
              status: publishesPerLanguage(desired),
            });
            if (companion) {
              resolver.registerDynamicSchema(
                companion.companionTableName,
                companion.table
              );
            }
          }
        } catch {
          // Non-fatal: schema will be registered on next server restart.
        }
      },
    });
  }
  return false;
}

/**
 * Syncs code-first components (reusable field groups) to the
 * `dynamic_components` table and auto-creates their `comp_*` data
 * tables so component enrichment works at runtime.
 */
async function syncCodeFirstComponents(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /** Collects this kind's missing tables for `createMissingCodeFirstTables`. */
  work: BootTableWork
): Promise<void> {
  if (
    !transformedConfig.fieldGroups ||
    transformedConfig.fieldGroups.length === 0
  ) {
    return;
  }

  const componentRegistry = container.get<FieldGroupRegistryService>(
    "fieldGroupRegistryService"
  );

  // The one projection from a config entry to the sync payload, shared with
  // `nextly migrate` so both write a component's row the same way. Loaded
  // here, as the registry service is elsewhere in this file, rather than with
  // this module.
  const { toCodeFirstComponentConfig } = await import(
    "../domains/field-groups/services/field-group-registry-service"
  );
  // Each field group carries its origin, as each collection does (`codeFirstCollectionConfigs`).
  const componentSources = pluginEntitySources(
    transformedConfig.plugins ?? []
  ).fieldGroups;
  const codeFirstComponentConfigs: CodeFirstComponentConfig[] =
    transformedConfig.fieldGroups.map(comp =>
      toCodeFirstComponentConfig(
        comp,
        componentSources.get(comp.slug) ?? "code"
      )
    );

  const componentSyncResult = await componentRegistry.syncCodeFirstComponents(
    codeFirstComponentConfigs
  );

  logger.info?.(
    `Components registered: ${componentSyncResult.created.length} created, ${componentSyncResult.updated.length} updated, ${componentSyncResult.unchanged.length} unchanged`
  );

  if (componentSyncResult.errors.length > 0) {
    // Not brought in line, so the next development start checks them again.
    for (const { slug } of componentSyncResult.errors) {
      markNotInLine("fieldGroup", slug);
    }
    const errorDetails = componentSyncResult.errors
      .map(e => `  - ${e.slug}: ${e.error}`)
      .join("\n");
    logger.warn?.(`Component sync errors:\n${errorDetails}`);
  }

  const componentsNeedingTableSync = [
    ...componentSyncResult.created,
    ...componentSyncResult.updated,
  ];
  const componentsCreatedHere = new Set(componentSyncResult.created);

  // The table each group's registry row names after the sync, so the probe below and the create
  // further down address the group's own storage. Derived again from the slug, the name would be
  // the legacy one on a site whose storage moved to the current names, and the probe would queue a
  // `comp_` table to be created beside the group's real one.
  const tableNameOf = (slug: string): string | undefined =>
    componentSyncResult.tableNames[slug];

  for (const slug of componentSyncResult.unchanged) {
    const tableName = tableNameOf(slug);
    if (tableName === undefined) continue;
    try {
      const tableExists = await adapter.tableExists(tableName);
      if (!tableExists) {
        logger.info?.(
          `Table ${tableName} missing for registered component ${slug}, adding to sync`
        );
        componentsNeedingTableSync.push(slug);
      }
    } catch {
      // Ignore table check errors.
    }
  }

  if (componentsNeedingTableSync.length === 0) return;

  logger.info?.(
    `Auto-syncing ${componentsNeedingTableSync.length} component table(s)...`
  );

  const { FieldGroupSchemaService: CompSchemaService } = await import(
    "../services/field-groups/field-group-schema-service"
  );
  const dialect = adapter.getCapabilities().dialect;
  const compSchemaService = new CompSchemaService(dialect);

  for (const slug of componentsNeedingTableSync) {
    const compConfig = transformedConfig.fieldGroups.find(c => c.slug === slug);
    if (!compConfig) continue;

    const tableName = tableNameOf(slug);
    if (tableName === undefined) continue;

    // i18n: a localized component omits its translatable columns from the main
    // table and gets a companion `<table>_locales` (created below).
    // Where its translatable columns live: its companion, for a translatable component or for every
    // component on a site that keeps every translatable field per language.
    const compLocalized = storesPerLanguage(compConfig);

    // A missing table is created by the pipeline, in the one boot apply shared
    // with collections and singles, so it carries every column the desired
    // schema declares — including any a schema hook contributed, which a DDL
    // generator of its own would leave out. An existing table is never handed
    // to it: a diff against a live table can raise a prompt, and boot has no
    // terminal to answer one. It still gets the registration below, because a
    // component whose fields changed has to be served in its new shape.
    let tableExists = false;
    try {
      tableExists = await adapter.tableExists(tableName);
    } catch {
      // Treated as missing, so the pipeline can attempt the create.
    }
    if (!tableExists) {
      work.desired.components[slug] = {
        slug,
        tableName,
        fields: compConfig.fields,
        localized: compLocalized,
      };
    }

    work.followUps.push({
      tableName,
      onMissing: () => {
        logger.warn?.(`Failed to create table for component ${slug}`);
      },
      afterCreate: async () => {
        // Applied where this start made the table, or wrote a new row over a table already there,
        // which that row describes, as a collection's is. A row it updated over a table already
        // there says what the registry decided: a changed definition is pending until a
        // migration makes it.
        if (!tableExists || componentsCreatedHere.has(slug)) {
          await componentRegistry
            .updateMigrationStatus(slug, "applied")
            .catch(() => {});
        }
        if (!tableExists) {
          logger.info?.(`Created table ${tableName} for component ${slug}`);
        }

        try {
          // 🔴 Resolved, not assumed. A component whose *fields* changed
          // reaches here with its table untouched — and this registration then
          // overwrites the catalog-resolved one made during the boot pass.
          // Hard-coding the creator's spelling here therefore does not describe
          // a table this code just made; it describes a table that may have
          // been migrated long ago.
          // With the columns the table holds, read by the same listing: a field inside a group
          // with no name whose column it lacks yet is left out (`heldColumns`).
          const held = (await resolveTableColumns(adapter, [tableName])).get(
            tableName
          );
          const compRuntimeTable = compSchemaService.generateRuntimeSchema(
            tableName,
            compConfig.fields,
            {
              localized: compLocalized,
              typeColumn: held?.typeColumn ?? STORAGE_FORMAT.columns.type,
              heldColumns: held?.columns,
            }
          );
          const resolver = (
            adapter as unknown as {
              tableResolver?: {
                registerDynamicSchema?: (name: string, table: unknown) => void;
              };
            }
          ).tableResolver;
          if (
            !resolver ||
            typeof resolver.registerDynamicSchema !== "function"
          ) {
            return;
          }
          resolver.registerDynamicSchema(tableName, compRuntimeTable);
          // i18n: create + register the component's companion (the pipeline
          // excludes companion tables) so a localized component works on a
          // fresh code-first boot.
          if (compLocalized) {
            const { ensureCompanionTable } = await import(
              "../domains/i18n/runtime/companion-io"
            );
            const created = await ensureCompanionTable(adapter, {
              // A code-first component's companion, created on a fresh boot.
              builtBy: "codeFirst" as const,
              slug,
              tableName,
              fields: compConfig.fields as { name: string; type: string }[],
              dialect,
              status: false,
            });
            // A table made here gets its per-language unique indexes, as
            // `nextly migrate` makes them.
            if (created) {
              const { reconcileCompanionUniquesAtStart } = await import(
                "../domains/i18n/runtime/companion-unique-reconcile"
              );
              await reconcileCompanionUniquesAtStart(
                adapter,
                {
                  builtBy: "codeFirst" as const,
                  slug,
                  tableName,
                  fields: compConfig.fields as { name: string; type: string }[],
                },
                message => logger.warn?.(message)
              );
            }
            const { buildCompanionRuntimeTable } = await import(
              "../domains/i18n/runtime/companion-registration"
            );
            const companion = buildCompanionRuntimeTable({
              slug,
              tableName,
              fields: compConfig.fields as { name: string; type: string }[],
              dialect,
              localized: true,
              status: false,
            });
            if (companion) {
              resolver.registerDynamicSchema(
                companion.companionTableName,
                companion.table
              );
            }
          }
        } catch {
          // Non-fatal: schema will be registered on next server restart.
        }
      },
    });
  }
}

/**
 * Syncs code-first Singles to the `dynamic_singles` table so permission
 * seeding (in `runPostInitTasks`) can find them. Mirrors collection sync
 * at Layer 4. Answers whether the Singles registry was found not yet created,
 * as {@link syncCodeFirstCollections} does for collections.
 */
async function syncCodeFirstSingles(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  /** Collects this kind's missing tables for `createMissingCodeFirstTables`. */
  work: BootTableWork
): Promise<boolean> {
  if (!transformedConfig.singles || transformedConfig.singles.length === 0) {
    return false;
  }

  const singleRegistry = container.get<SingleRegistryService>(
    "singleRegistryService"
  );

  // The one projection from a config entry to the sync payload, shared with
  // `nextly migrate` so both write a Single's row the same way. Loaded here,
  // as the registry service is elsewhere in this file, rather than with this
  // module.
  const { toCodeFirstSingleConfig } = await import(
    "../domains/singles/services/single-registry-service"
  );
  // Each Single carries its origin, as each collection does (`codeFirstCollectionConfigs`).
  const singleSources = pluginEntitySources(
    transformedConfig.plugins ?? []
  ).singles;
  const codeFirstSingleConfigs: CodeFirstSingleConfig[] =
    transformedConfig.singles.map(single =>
      toCodeFirstSingleConfig(single, singleSources.get(single.slug) ?? "code")
    );

  // Declared out here so the per-single failures can be judged AFTER the catch
  // below. Judged inside it, the refusal this raises would be caught by the
  // same catch and turned back into the warning it exists to replace.
  let singleSyncResult: Awaited<
    ReturnType<SingleRegistryService["syncCodeFirstSingles"]>
  > | null = null;
  try {
    // As for collections: left to the start's seeding when one follows.
    singleSyncResult = await singleRegistry.syncCodeFirstSingles(
      codeFirstSingleConfigs,
      { seedPermissions: !bootSeedingFollows() }
    );
    logger.info?.(
      `Singles registered: ${singleSyncResult.created.length} created, ${singleSyncResult.updated.length} updated, ${singleSyncResult.unchanged.length} unchanged`
    );
    // The singles' half of the same statement, on the path where their sync
    // actually ran.
    await publishBootDeferrals("single", singleSyncResult);
    // Expose the live code-first snapshot (for function/structured defaults)
    // only for singles that synced. Narrowed to the writes that did NOT land:
    // a slug the sync pushed onto `created` or `updated` before its permission
    // seeding threw appears in `errors` too, and its row is current -- keeping
    // its PRIOR snapshot there would pair new fields with stale metadata, the
    // very thing this option exists to prevent.
    const failedSingleSlugs = new Set(unwrittenSlugs(singleSyncResult));
    singleRegistry.setCodeFirstSingles(transformedConfig.singles, {
      keepPriorFor: failedSingleSlugs,
    });
  } catch (error) {
    logger.warn?.(
      `Singles sync failed: ${error instanceof Error ? error.message : String(error)}`
    );
    return false;
  }

  // 🔴 The same reading the collections sync makes of its own errors, and for
  // the same reason. On a fresh database the registry table does not exist yet
  // and every entry fails that way, which must not stop the app from reaching
  // `/setup`. ANY OTHER failure means this single did not register at all -- a
  // slug a collection already owns is refused right here, by the guard that
  // keeps one slug to one kind -- and the app then ran without it, answering
  // not-found for a single the config declares. Reported rather than
  // swallowed, so the boot says which single and why.
  if (singleSyncResult.errors.length > 0) {
    // Not brought in line, so the next development start checks them again.
    for (const { slug } of singleSyncResult.errors)
      markNotInLine("single", slug);
    const allAreMissingTable = singleSyncResult.errors.every(
      entry =>
        entry.error.includes("does not exist") ||
        entry.error.includes("no such table") ||
        entry.error.includes("doesn't exist")
    );
    if (allAreMissingTable) {
      logger.warn?.(
        `Singles sync skipped (database tables not yet created — run migrations first). ${singleSyncResult.errors.length} single(s) deferred.`
      );
      return true;
    } else {
      // `NextlyError`, unlike the bare throw the collections path still
      // carries: the slugs and the driver's words are operator detail, so they
      // ride in `logContext` while the thrown message stays canonical.
      throw new NextlyError({
        code: "INTERNAL_ERROR",
        publicMessage: "An unexpected error occurred.",
        logMessage: `Failed to register ${singleSyncResult.errors.length} single(s)`,
        logContext: {
          reason: "single-sync-failed",
          singles: singleSyncResult.errors.map(entry => ({
            slug: entry.slug,
            error: entry.error,
          })),
        },
      });
    }
  }

  // dynamic_singles) only describe what SHOULD exist; the actual storage
  // tables (e.g. single_site_settings) need DDL too. Without this, every
  // boot that brings up a fresh code-first project leaves singles
  // registered-but-unbacked, and the very first read from the frontend
  // hits "no such table: single_site_settings". Mirrors the existing
  // reconcileSingleTables call in cli/commands/dev-server.ts so the
  // dev-server boot path and the `nextly db:sync` CLI converge on the
  // same physical-table contract.
  await reconcileSingleTablesForBoot(adapter, logger, transformedConfig, work);
  return false;
}

// physical `single_*` tables match `dynamic_singles`. Lives next to the
// caller because the dev-server has its own slightly richer flavour
// (logger.success, reconciledSlugs aggregation) — the dev-server flow
// can converge on this helper later as part of a tidier refactor; for
// now the duplication is intentional + minimal.
async function reconcileSingleTablesForBoot(
  adapter: DrizzleAdapter,
  logger: Logger,
  transformedConfig: NextlyServiceConfig,
  work: BootTableWork
): Promise<void> {
  try {
    const { reconcileSingleTables, singleTableSources } = await import(
      "../domains/singles/services/reconcile-single-tables"
    );
    const singleRegistry = container.get<SingleRegistryService>(
      "singleRegistryService"
    );
    const dialect = adapter.getCapabilities().dialect;

    /**
     * What a single's table is owed once it exists: its runtime shape in the
     * live resolver, so queries in this same boot (the user's
     * nextly.seed.ts, the homepage's first render) find it without a
     * restart, and a localized single's companion, which no table creator
     * makes.
     */
    const completeSingleTable = async (
      single: { slug: string; tableName: string },
      fields: FieldDefinition[],
      hasStatus: boolean,
      entityLocalized: boolean
    ): Promise<void> => {
      // Where the Single's translatable columns live, for its table and its companion alike.
      const localized = storesPerLanguage({ localized: entityLocalized });
      try {
        const { generateRuntimeSchema: genRt } = await import(
          "../domains/schema/services/runtime-schema-generator"
        );
        // Why: the same status + localized flags the table was created with
        // — keep the runtime resolver in lockstep with the physical table
        // (localized omits translatable columns from main).
        const { table } = genRt(single.tableName, fields, dialect, {
          status: hasStatus,
          localized,
        });
        const resolver = (
          adapter as unknown as {
            tableResolver?: {
              registerDynamicSchema?: (name: string, t: unknown) => void;
            };
          }
        ).tableResolver;
        if (resolver && typeof resolver.registerDynamicSchema === "function") {
          resolver.registerDynamicSchema(single.tableName, table);
          // i18n: create + register the single's companion
          // `single_<slug>_locales`, which no table creator makes, so a
          // localized single works on a fresh boot.
          if (localized) {
            const { ensureCompanionTable } = await import(
              "../domains/i18n/runtime/companion-io"
            );
            const created = await ensureCompanionTable(adapter, {
              // From codeFirstConfig, so the pipeline owns this table.
              builtBy: "codeFirst" as const,
              slug: single.slug,
              tableName: single.tableName,
              fields: fields,
              dialect,
              status: publishesPerLanguage({
                localized: entityLocalized,
                status: hasStatus,
              }),
            });
            // A table made here gets its per-language unique indexes, as
            // `nextly migrate` makes them.
            if (created) {
              const { reconcileCompanionUniquesAtStart } = await import(
                "../domains/i18n/runtime/companion-unique-reconcile"
              );
              await reconcileCompanionUniquesAtStart(
                adapter,
                {
                  builtBy: "codeFirst" as const,
                  slug: single.slug,
                  tableName: single.tableName,
                  fields,
                },
                message => logger.warn?.(message)
              );
            }
            const { buildCompanionRuntimeTable } = await import(
              "../domains/i18n/runtime/companion-registration"
            );
            const companion = buildCompanionRuntimeTable({
              slug: single.slug,
              tableName: single.tableName,
              fields: fields,
              dialect,
              localized: true,
              status: publishesPerLanguage({
                localized: entityLocalized,
                status: hasStatus,
              }),
            });
            if (companion) {
              resolver.registerDynamicSchema(
                companion.companionTableName,
                companion.table
              );
            }
          }
        }
      } catch {
        // Resolver registration is best-effort; the table itself is
        // committed and the next boot will pick it up either way.
      }
      await singleRegistry
        .updateMigrationStatus(single.slug, "applied")
        .catch(() => {});
      logger.info?.(
        `Created single table ${single.tableName} for ${single.slug}`
      );
    };

    const recordMissing = async (single: {
      slug: string;
      tableName: string;
    }): Promise<void> => {
      await singleRegistry
        .updateMigrationStatus(single.slug, "failed")
        .catch(() => {});
      logger.warn?.(
        `Single-table reconcile could not create "${single.tableName}" for "${single.slug}"`
      );
    };

    // The configuration's own Singles: a code-first one it no longer declares
    // is left out of the reconcile, so its dropped table is not built again.
    const { declaredSlugsOf } = await import(
      "../domains/dynamic-collections/services/removed-from-code"
    );
    let builderCreatedCount = 0;
    await reconcileSingleTables({
      ...singleTableSources(
        singleRegistry,
        () => adapter.listTables(),
        declaredSlugsOf(transformedConfig.singles)
      ),
      createTable: async single => {
        const codeFirstConfig = transformedConfig.singles?.find(
          s => s.slug === single.slug
        );

        // A code-first single's table is created by the pipeline, in the one
        // boot apply shared with collections and field groups, so it carries
        // every column the desired schema declares — including any a schema
        // hook contributed, which a DDL generator of its own leaves out.
        // Deferred to that apply rather than run here; what the table is owed
        // afterwards runs once it exists.
        if (codeFirstConfig) {
          const fields = codeFirstConfig.fields as unknown as FieldDefinition[];
          // Why: forward the Draft/Published flag, or a code-first single
          // declared with `defineSingle({ status: true })` gets a physical
          // table without the system status column.
          const hasStatus =
            (codeFirstConfig as { status?: boolean }).status === true;
          // i18n: same for the localized flag — a localized single must omit
          // its translatable columns from the main table (they live in the
          // companion).
          const localized =
            (codeFirstConfig as { localized?: boolean }).localized === true;
          work.desired.singles[single.slug] = {
            slug: single.slug,
            tableName: single.tableName,
            fields: codeFirstConfig.fields,
            status: hasStatus,
            localized,
          };
          work.followUps.push({
            tableName: single.tableName,
            afterCreate: () =>
              completeSingleTable(single, fields, hasStatus, localized),
            onMissing: () => recordMissing(single),
          });
          return;
        }

        // A single created in the Schema Builder keeps its own DDL path. It is
        // not in the config, so it is not in the desired schema the pipeline
        // is built from, and no schema hook can target it: hooks see only the
        // tables the config declares. Its stored fields are the source of
        // truth here.
        const record = await singleRegistry.getSingleBySlug(single.slug);
        if (!record) {
          throw new Error(
            `Cannot reconcile "${single.slug}": registry row disappeared between list and fetch`
          );
        }
        const fields = record.fields as unknown as FieldDefinition[];
        const hasStatus = record.status === true;
        const localized =
          (record as { localized?: boolean }).localized === true;

        const { DynamicCollectionSchemaService } = await import(
          "../domains/dynamic-collections/services/dynamic-collection-schema-service"
        );
        // The dialect comes from the adapter that will run this DDL. Left to
        // its own default the service reads DB_DIALECT, which is optional and
        // falls back to "postgresql" — so an app configured with only a MySQL
        // or SQLite DATABASE_URL would generate a single's table as
        // PostgreSQL.
        const schemaService = new DynamicCollectionSchemaService(
          undefined,
          dialect
        );
        const migrationSQL = schemaService.generateMigrationSQL(
          single.tableName,
          fields,
          // Where its translatable columns live: its per-language table when it is translated, or
          // for every Single under `experimental.perLanguageStorage`, as `completeSingleTable`
          // registers it.
          {
            isSingle: true,
            hasStatus,
            localized: storesPerLanguage({ localized }),
          }
        );

        // Split as the migration runner splits SQL (`splitSqlStatements`), so
        // a boot-time table and a migration read the same text the same way:
        // breakpoint markers and comment lines dropped, and never a split
        // inside quoted text or a routine body.
        for (const statement of splitSqlStatements(migrationSQL, dialect)) {
          await adapter.executeQuery(statement);
        }

        if (await adapter.tableExists(single.tableName)) {
          await completeSingleTable(single, fields, hasStatus, localized);
          builderCreatedCount++;
        } else {
          await singleRegistry
            .updateMigrationStatus(single.slug, "failed")
            .catch(() => {});
          throw new Error(
            `Reconcile ran DDL for "${single.slug}" but table "${single.tableName}" still missing`
          );
        }
      },
    });

    if (builderCreatedCount > 0) {
      logger.info?.(
        `Reconciled ${builderCreatedCount} missing single table(s).`
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn?.(`Single-table reconcile failed: ${msg}`);
  }
}

/**
 * The storage a code-first boot has to create, gathered from every entity
 * kind so it is created in ONE pipeline apply.
 *
 * Each kind's sync decides which of its tables are missing and what each is
 * owed once it exists, but none of them creates a table itself. A table
 * made by anything other than the pipeline carries only what that creator
 * knows about, and the pipeline alone assembles the full desired schema —
 * the entity's fields AND the columns schema hooks contributed to it. A
 * single or field group created by its own DDL came up without those
 * columns while its runtime table named them, so every read of it failed.
 */
export interface BootTableWork {
  /** Only tables that do not exist yet: see `createMissingCodeFirstTables`. */
  desired: DesiredSchema;
  /** Checked in order once the apply has run. */
  followUps: Array<{
    tableName: string;
    /** Migration status, runtime registration and companion provisioning. */
    afterCreate: () => Promise<void>;
    /** The table is still missing after the apply. */
    onMissing: () => void | Promise<void>;
  }>;
}

function emptyBootTableWork(): BootTableWork {
  return {
    desired: { collections: {}, singles: {}, components: {} },
    followUps: [],
  };
}

/**
 * Create every missing code-first table in one pipeline apply, then settle
 * what each is owed.
 *
 * Runs after all three registry syncs, so each follow-up finds the registry
 * row it updates. Only missing tables are in `work.desired`: the pipeline
 * diffs what it is given against the live database, and a diff against an
 * existing table can raise a prompt that boot has no terminal to answer.
 * Drift on existing tables belongs to `nextly db:sync` and the HMR reload,
 * which can.
 *
 * Each table's creation waits for a busy database in the schema pipeline's tries, bounded by
 * `NEXTLY_LOCK_TIMEOUT` and `NEXTLY_LOCK_TIMEOUT_TOTAL` as every pipeline apply is; one that stays
 * busy past them leaves the start incomplete with the stop's report as the warning. Exported for
 * the test that holds the database while a start creates its tables.
 */
export async function createMissingCodeFirstTables(
  adapter: DrizzleAdapter,
  logger: Logger,
  work: BootTableWork
): Promise<void> {
  const { collections, singles, components } = work.desired;
  const toCreate =
    Object.keys(collections).length +
    Object.keys(singles).length +
    Object.keys(components).length;

  if (toCreate > 0) {
    try {
      const { applyDesiredSchema } = await import(
        "../domains/schema/pipeline/index"
      );
      const result = await applyDesiredSchema(work.desired, "code", {
        promptChannel: "terminal",
      });
      if (!result.success) {
        // Tables this start could not create: nothing it did is vouched for.
        markStartIncomplete();
        logger.warn?.(
          `Auto-sync tables failed (${result.error.code}): ${result.error.message}`
        );
      }
    } catch (error) {
      markStartIncomplete();
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.warn?.(`Auto-sync tables failed: ${errorMsg}`);
    }
  }

  // Judged by the table rather than by the apply's verdict: a follow-up is
  // owed to a table that exists, whoever made it, and a table that is still
  // missing is reported against its own entity.
  for (const followUp of work.followUps) {
    let exists = false;
    try {
      exists = await adapter.tableExists(followUp.tableName);
    } catch {
      // Reported as missing below.
    }
    try {
      // A table still missing is not in line, so the next start checks again.
      if (!exists) markStartIncomplete();
      await (exists ? followUp.afterCreate() : followUp.onMissing());
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.warn?.(
        `Auto-sync follow-up for ${followUp.tableName} failed: ${errorMsg}`
      );
    }
  }
}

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
 * What a plugin's failed start tells the operator: a boot failure reaches them
 * through the log, and a NextlyError keeps what to change in `logMessage`,
 * behind its generic public text.
 */
function operatorMessageOf(error: unknown): string {
  if (NextlyError.is(error) && error.logMessage !== undefined) {
    return error.logMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Initializes plugins that provide an `init()` method. Runs after all
 * services are registered so plugins can access the full service graph
 * via the PluginContext. Calls are awaited sequentially to preserve
 * ordering between plugins.
 */
async function initializePlugins(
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
        const message = operatorMessageOf(error);
        // A plugin that cannot finish starting has not started — and nothing
        // that DID start may survive the boot that is now failing. See
        // `destroyInitializedPlugins` for why this loop runs here rather than
        // in the caller.
        await destroyInitializedPlugins();
        throw new Error(
          `Plugin "${plugin.name}" initialization failed: ${message}`
        );
      }
    }

    // Post-init lifecycle event (D8) — best-effort, observe-only; other plugins
    // that subscribed in their own init can react.
    getEventBus().emit("plugin.initialized", {
      name: plugin.name,
      version: plugin.version,
    });
  }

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
function readyLaterFor(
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
 * Shutdown all services and cleanup resources. Should be called when
 * shutting down the application to ensure proper cleanup of database
 * connections and other resources.
 */
/**
 * Clear the registry `registerServices` wrote to, falling back to the global
 * one when nothing has registered yet.
 *
 * A caller can supply its own `hookRegistry`, and that is the instance the
 * built-in, configured and plugin handlers went into; resetting only the
 * process-global singleton would leave it holding a full set for the next
 * registration to append to.
 */
function clearActiveHookRegistry(): void {
  getActiveHookRegistry().clear();
  // Participants were added by the plugins torn down with these hooks.
  clearParticipants();
  clearSiteRoot();
  setActiveHookRegistry(undefined);
  // Nothing is initialized in a process whose services have been cleared, and a
  // stale list would let the next reload treat a plugin as started.
  setInitializedPlugins([]);
  // Nor is any provider known: one left recorded would be asked for pages by
  // the next instance, through services it no longer has, and an empty record
  // would tell a route there is none before the next boot says.
  forgetCapabilityProviders();
  // Nor any AI task: the AI contract would go on listing and running the torn
  // down instance's tasks until the next start records its own.
  forgetAITaskRegistry();
  clearPluginDependencies();
}

/**
 * The booted context of one initialized plugin, or undefined if it has none.
 *
 * `initializePlugins` already builds every plugin's context and keeps it for
 * reverse-order destroy; this hands the same object out by name, for
 * `nextly plugins install|uninstall`, which runs a plugin's `onInstall` /
 * `onUninstall` against a real context.
 *
 * Not a second boot path: the caller must have registered services already,
 * and this reads what that registration produced.
 */
export function getInitializedPluginContext(
  name: string
): PluginContext | undefined {
  return globalForReg.__nextly_pluginTeardown?.find(
    entry => entry.plugin.name === name
  )?.context;
}

/**
 * Run the registered plugins' `destroy()`, in REVERSE init order (mirror of
 * setup→init), without touching the connection.
 *
 * The one implementation of plugin teardown: `shutdownServices` runs it before
 * it disconnects, and `nextly plugins install|uninstall` runs it on its own —
 * that command is still using the adapter and, on MySQL, holding a
 * connection-bound migrate lock, so the disconnect is exactly what it cannot
 * have. Without it, whatever `init()` started —
 * a timer, a watcher, a subscription — kept running in a one-shot process that
 * had finished its work, and could keep that process alive.
 *
 * Each destroy is isolated, so one failing teardown can't block the others or
 * whatever the caller does next.
 *
 * Reads the recorded list rather than the registered flag, so it also covers a
 * registration that initialized plugins and then failed before completing —
 * the flag is never set for that one, and its plugins are still running. The
 * list is cleared first, so a second call, or a `destroy()` that re-enters,
 * runs nothing twice.
 */
export async function destroyRegisteredPlugins(): Promise<void> {
  const teardown = globalForReg.__nextly_pluginTeardown ?? [];
  globalForReg.__nextly_pluginTeardown = undefined;
  // Released after the loop, so no later `clearServices()` re-points the
  // contexts of plugins already torn down: whatever they left running keeps
  // the services it was started with.
  const services = globalForReg.__nextly_pluginServiceContainer;
  for (let i = teardown.length - 1; i >= 0; i--) {
    const { plugin, context } = teardown[i];
    if (!plugin.destroy) continue;
    try {
      await plugin.destroy(context);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      consoleLogger.error(`Plugin "${plugin.name}" destroy failed: ${message}`);
    }
  }
  if (globalForReg.__nextly_pluginServiceContainer === services) {
    globalForReg.__nextly_pluginServiceContainer = undefined;
  }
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

/**
 * Stop what the selected limit store runs on its own, such as the database
 * store's sweep, so no timer outlives the services. The store keeps
 * answering calls a teardown still makes.
 */
function stopLimitStore(): Promise<void> {
  const close = globalForReg.__nextly_closeLimitStore;
  globalForReg.__nextly_closeLimitStore = undefined;
  return close?.() ?? Promise.resolve();
}

export async function shutdownServices(): Promise<void> {
  if (!globalForReg.__nextly_isRegistered) {
    return;
  }
  await releaseServices({ disconnectAdapter: true });
}

/**
 * Reset the process-global state a registration published, which outlives
 * the container: the recording policy and activation, retention policies,
 * workflows, collection db options, the tag-expiry ledger, the declared
 * entities, the password policy and the hook registry. One list, called by
 * both `releaseServices` and `clearServices`, so the two cannot drift apart
 * and leave a later registration inheriting state one of them forgot.
 */
function resetRegistrationGlobals(): void {
  // The recording policy is a process-global registry, so it must be cleared
  // with the container — otherwise a later instance where a slug is only
  // DB/Builder-backed inherits a prior instance's stale opt-out and silently
  // stops recording.
  resetWebhookRecordingPolicy();
  // The recording activation (audit flag + endpoint-presence provider) is
  // process-global too, and its provider closes over this container's
  // registry; clear it so a later instance never resolves a dead one.
  resetWebhookActivation();
  publishRetentionPolicies(undefined);
  publishWorkflows(new Map());
  // Collection db options are process-global too; a later registration must
  // start from its own config's, not inherit this one's `allowIdOnCreate`.
  publishCollectionDbOptions([]);
  // The ledger belongs to the adapter just released: a later registration
  // publishes its own, and none is used meanwhile.
  withdrawTagExpiryLedger();
  // The declared entities are process-global too: unpublished, nothing is
  // judged removed from code until the next registration publishes its own.
  publishDeclaredEntities(undefined);
  // The password policy's configured minimum is process-global too; the next
  // registration sets its own, and until then the default stands rather than
  // this instance's.
  resetPasswordPolicy();
  // Hooks live in a registry that outlives the container. Registration runs
  // from config on every init, so leaving it populated means a second
  // instance in the same process appends a fresh copy of every handler and
  // runs the dead instance's alongside the new one.
  clearActiveHookRegistry();
  // A held `onReady` pass belongs to the services released with it: run later,
  // it would start plugins on a registration that is gone. Its readers are
  // let go: they find the services unregistered.
  globalForReg.__nextly_pendingPluginReady?.releaseReaders();
  globalForReg.__nextly_pendingPluginReady = undefined;
}

/**
 * Release everything a registration acquired: plugin teardown, the adapter's
 * connection when `disconnectAdapter`, the container and the process-global
 * state registration published. Shared by `shutdownServices` and by a
 * registration that fails part way, so the two cannot release different sets.
 */
async function releaseServices(opts: {
  disconnectAdapter: boolean;
}): Promise<void> {
  // This registration's retries of grants expiries flush through the services
  // released below, so they stop first; what they owe stays queued for the
  // next registration's jobs runs.
  stopGrantsExpiryRetry();
  // A media delete's timer finishes through them too: it stops with them, and
  // the job queued with the delete's marks finishes what it would have.
  stopDeleteWindowTimers();
  // Before the adapter disconnects, so a readiness read under way finishes
  // with it rather than failing on the closed pool, and one not yet begun
  // never begins.
  await stopCompanionReadinessWarmUp();
  // Before the adapter disconnects, so destroy can still use db.
  await destroyRegisteredPlugins();
  // Before the adapter disconnects, so a sweep under way finishes with it.
  await stopLimitStore();

  try {
    if (opts.disconnectAdapter && container.has("adapter")) {
      const adapter = container.get<DrizzleAdapter>("adapter");
      await adapter.disconnect();
    }
  } catch (error) {
    consoleLogger.error("Error during service shutdown", { error: error });
  } finally {
    container.clear();
    // The proxy handlers close over the released plugins' contexts, so they
    // go with them; the Proxy stands aside until a start registers new ones.
    clearProxyHandlers();
    // So do the plugins' subscriptions, at shutdown and in a failed start's
    // rollback alike: the bus outlives the registration, and a handler left
    // on it would run with the context of a plugin that is destroyed.
    clearPluginSubscriptions();
    resetRegistrationGlobals();
    // The block these services were built from describes them alone.
    forgetRegisteredLocalization();
    globalForReg.__nextly_isRegistered = false;
  }
}

/**
 * Clear all registered services. Primarily for testing or re-initialization
 * with different configuration. For production shutdown, prefer
 * `shutdownServices()` so resources are properly released.
 *
 * Synchronous, so it cannot await a plugin's `destroy`: the plugins this
 * registration started keep running until the next `registerServices`, which
 * tears them down in reverse before it initialises any plugin.
 */
export function clearServices(): void {
  // Stopped first, for the reason `releaseServices` gives.
  stopGrantsExpiryRetry();
  stopDeleteWindowTimers();
  // Synchronous here, so not waited for: a readiness warm-up not yet begun
  // never begins, and one reading finishes on its own and logs nothing. A
  // caller about to close the connection awaits `stopCompanionReadinessWarmUp`
  // first, as the commands' teardowns do.
  void stopCompanionReadinessWarmUp();
  // Plugins still running are torn down at the next registration, and their
  // `destroy` may still need the services they were started with: those move
  // aside for them rather than vanish, their contexts re-pointed at them for
  // good and `runRegistrationAttempt` putting them back in the container for
  // the teardown. Moved once: a second clear before that registration finds
  // the live container already empty, and moving that aside would lose the
  // first. Either way the container is empty now, but for a teardown already
  // running: what it restored goes back in, since a `destroy` still awaiting
  // reads the container after this returns.
  if (
    (globalForReg.__nextly_pluginTeardown ?? []).length > 0 &&
    globalForReg.__nextly_clearedServices === undefined
  ) {
    const cleared = container.detach();
    globalForReg.__nextly_clearedServices = cleared;
    const services = globalForReg.__nextly_pluginServiceContainer;
    if (services) services.container = cleared;
  } else {
    container.clear();
    const inTeardown = globalForReg.__nextly_servicesInTeardown;
    if (inTeardown !== undefined) {
      inTeardown.restored = container.restore(inTeardown.cleared);
    }
  }
  // Synchronous here: the sweep stops, and one under way finishes on its own.
  void stopLimitStore();
  resetRegistrationGlobals();
  globalForReg.__nextly_isRegistered = false;
}

/** Strict plugin-target resolution — config flag OR env (CI/prod). */
/**
 * Whether a plugin may keep a permission that collides with an entity's own.
 *
 * Off by default: a collision is an authoring error, and honouring it takes a permission away
 * from the roles the presets grant it. The escape hatch is for an application already running
 * such a plugin, which would otherwise be unable to boot at all while it waits for a fix.
 */
function allowsPluginPermissionOverride(config: NextlyServiceConfig): boolean {
  return (
    (config as { allowPluginPermissionOverride?: boolean })
      .allowPluginPermissionOverride === true ||
    process.env.NEXTLY_ALLOW_PLUGIN_PERMISSION_OVERRIDE === "1"
  );
}

function isStrictPluginTargets(config: NextlyServiceConfig): boolean {
  return (
    config.strictPluginTargets === true ||
    process.env.NEXTLY_STRICT_PLUGIN_TARGETS === "1"
  );
}

/**
 * Handle plugin `extend` targets that resolve to NEITHER a code/plugin entity
 * NOR a Builder entity (a typo, or a removed/renamed Builder target). Graceful
 * by default — warn + skip that one contribution so the rest of the app still
 * boots (P8); strict mode (config flag or `NEXTLY_STRICT_PLUGIN_TARGETS=1`)
 * restores the fail-fast throw for CI/production (D7/D12).
 */
function handleUnresolvedExtends(
  unresolved: { target: string; owner: string }[],
  config: NextlyServiceConfig,
  logger: Logger
): void {
  const strict = isStrictPluginTargets(config);
  for (const u of unresolved) {
    if (strict) throw extendTargetUnknownError(u.target, u.owner);
    logger.warn?.(
      `[plugins] "${u.owner}" extends unknown entity "${u.target}" — skipping. ` +
        `It is neither a code/plugin entity nor a Builder collection/single/component. ` +
        `Fix the slug or remove the extend (set NEXTLY_STRICT_PLUGIN_TARGETS=1 to fail fast).`
    );
  }
}

/**
 * Of `entities`, those the layout refusal could find laid out the other way, for it to read.
 *
 * On SQLite each table's columns take a statement of their own to read, where PostgreSQL and MySQL
 * read every table's at once. With the setting off, the refusal can only find an entity whose
 * per-language table exists, so on SQLite the entities are first narrowed to those, from one
 * listing of the tables: a start then sends the same number of statements however many entities
 * the site has. With the setting on, any entity's main table may still hold the columns, so every
 * entity is read.
 */
async function entitiesTheLayoutCanRefuse<T extends { tableName: string }>(
  adapter: DrizzleAdapter,
  entities: T[],
  perLanguage: boolean
): Promise<T[]> {
  if (perLanguage || adapter.getCapabilities().dialect !== "sqlite") {
    return entities;
  }
  // SQLite compares table names without regard to case.
  const tables = new Set(
    (await listTablesAtStart(adapter)).map(name => name.toLowerCase())
  );
  return entities.filter(entity =>
    tables.has(`${entity.tableName}_locales`.toLowerCase())
  );
}

/**
 * For each configured code the configuration writes the earlier way, a warning naming the code it
 * is read as; and a refusal while the database still stores rows under an older spelling of a
 * configured language, since the site would read that language under the standard code and find
 * nothing. `nextly migrate` moves them. The older spellings are found from the rows as well as the
 * configuration, so a configuration already corrected to the standard code is still refused.
 *
 * The scan reads every translation table, so a start that finds nothing records it in `nextly_meta`
 * for the languages it was configured with (`OLDER_CODES_CHECKED_KEY`), and a later start with the
 * same languages does not scan again. Recording is an optimisation: a database it cannot be written
 * to is scanned at each start instead.
 */
async function refuseOlderCodesStillStored(
  adapter: DrizzleAdapter,
  config: NextlyServiceConfig,
  logger: Logger
): Promise<void> {
  const olderCodes = config.localization?.olderCodes ?? [];
  for (const { from, to } of olderCodes) {
    logger.warn(
      `localization names the language "${from}", which is read as "${to}". Write "${to}" in the ` +
        `configuration: the older spelling is accepted for one release.`
    );
  }
  const codes = (config.localization?.locales ?? []).map(locale =>
    typeof locale === "string" ? locale : locale.code
  );
  const {
    OLDER_CODES_CHECKED_KEY,
    olderCodesCheckedFor,
    olderSpellingsOf,
    storedOlderSpellings,
    tablesHoldingCode,
  } = await import("../domains/i18n/older-codes");
  // An older spelling is the underscore form of a configured code with a part after its language
  // (`olderSpellingsOf`, which the scan matches stored codes against). Where no configured code
  // has one, and the configuration names no older spelling, no row can be under one: nothing is
  // scanned for and nothing recorded, so the start reads and writes no `nextly_meta` row for it.
  if (olderCodes.length === 0 && olderSpellingsOf(codes).size === 0) return;
  const { MetaService } = await import("../domains/meta/services/meta-service");
  const meta = new MetaService(adapter, logger);
  const checked = olderCodesCheckedFor(codes);
  const recorded = await meta
    .get<string>(OLDER_CODES_CHECKED_KEY)
    .catch(() => null);
  if (olderCodes.length === 0 && recorded === checked) return;
  const declared = await declaredLaidOutEntitiesAsStored(
    adapter,
    config,
    startRegistryNow()
  );
  const entities = [
    ...declared,
    ...(await readLayoutScanEntities(
      adapter,
      new Set(declared.map(entity => entity.tableName)),
      startRegistryNow()
    )),
  ];
  const translationTables: string[] = [];
  for (const entity of entities) {
    const table = `${entity.tableName}_locales`;
    if (await adapter.tableExists(table)) translationTables.push(table);
  }
  const spellings = new Map(olderCodes.map(({ from, to }) => [from, to]));
  for (const { from, to } of await storedOlderSpellings(
    adapter,
    translationTables,
    codes
  )) {
    spellings.set(from, to);
  }
  for (const [from, to] of spellings) {
    const holding = await tablesHoldingCode(adapter, translationTables, from);
    if (holding.length === 0) continue;
    throw new NextlyError({
      code: "NEXTLY_LANGUAGE_CODES_NOT_UPGRADED",
      publicMessage:
        `This database still stores content under the language code "${from}", which the site now ` +
        `reads as "${to}". Run \`nextly migrate\` to move it, then restart.`,
      logContext: { from, to, tables: holding },
    });
  }
  await meta.set(OLDER_CODES_CHECKED_KEY, checked).catch((error: unknown) => {
    logger.debug(
      `Could not record that no older language code is stored: ${String(error)}`
    );
  });
}

/**
 * Refuses the boot of a site keeping every translatable field per language over a database whose
 * main tables still hold the translatable columns of an entity: one its configuration declares, or
 * one the Schema Builder made, read from the registries (`readLayoutScanEntities`).
 */
async function refuseMixedStorageInConfig(
  adapter: DrizzleAdapter,
  config: NextlyServiceConfig,
  // Which layout the setting chooses: a database laid out in the other is refused.
  perLanguage: boolean
): Promise<void> {
  const { refuseMixedStorage } = await import(
    "../domains/i18n/per-language-storage-layout"
  );
  // Each declared field group under its stored table, so it is matched with its own registry row
  // and the undeclared-languages check reads its real translation table.
  const entities = await declaredLaidOutEntitiesAsStored(
    adapter,
    config,
    startRegistryNow()
  );
  const declaredTables = new Set(entities.map(entity => entity.tableName));
  // At a development start, an entity whose declaration a start already brought in line under the
  // same settings is not read again: nothing about its layout can have changed since.
  const judged = entities.filter(
    entity =>
      !unchangedSinceLastStart(
        entity.kind === "component" ? "fieldGroup" : entity.kind,
        entity.slug
      )
  );
  // The Schema Builder's entities, by their registered tables; one the configuration also declares
  // is judged as the configuration describes it.
  const builderEntities = await readLayoutScanEntities(
    adapter,
    declaredTables,
    startRegistryNow()
  );
  judged.push(...builderEntities);
  await refuseMixedStorage(
    adapter,
    await entitiesTheLayoutCanRefuse(adapter, judged, perLanguage),
    perLanguage
  );
  // With no languages declared in the configuration or in Settings, the site would serve the
  // implicit language alone: refused where its per-language tables hold others, so translations
  // never read as gone after a `localization` block is removed.
  if (perLanguage && config.localization === undefined) {
    const [
      { refuseUndeclaredLanguages },
      { IMPLICIT_LANGUAGE, localizationFromStoredLanguages },
      { storedLanguageReader },
    ] = await Promise.all([
      import("../domains/i18n/per-language-storage-layout"),
      import("../domains/i18n/config/stored-languages"),
      import("../domains/i18n/stored-language-reader"),
    ]);
    const stored = localizationFromStoredLanguages(
      await storedLanguageReader(adapter).rows()
    );
    if (stored === undefined) {
      // Every entity the site holds, the Schema Builder's too: a translation kept by one known
      // only from its registry row reads as gone as surely as one the configuration declares.
      await refuseUndeclaredLanguages(
        adapter,
        [...entities, ...builderEntities],
        IMPLICIT_LANGUAGE.code
      );
    }
  }
}
