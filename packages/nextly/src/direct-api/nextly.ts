/**
 * Nextly Direct API
 *
 * The Nextly class provides direct server-side access to database operations
 * without HTTP overhead. Use it in Server Components, API routes, Server Actions,
 * and hooks.
 *
 * The Direct API provides a clean, type-safe interface for all database operations.
 *
 * Implementation note: the per-domain method bodies live under
 * `./namespaces/`. This file contains the public class surface, lazy service
 * accessors, and thin delegations to the namespace modules — keeping the
 * public API 100% backward-compatible while each domain stays small and
 * self-contained.
 *
 * @example
 * ```typescript
 * import { requireNextly } from 'nextly/runtime';
 *
 * const nextly = requireNextly();
 *
 * // Find documents -> ListResult<T> = { items, meta }
 * const result = await nextly.find({
 *   collection: 'posts',
 *   where: { status: { equals: 'published' } },
 *   limit: 10,
 *   sort: '-createdAt',
 * });
 * result.items;       // Post[]
 * result.meta.total;  // number
 *
 * // Get single document -> bare doc or null
 * const post = await nextly.findByID({
 *   collection: 'posts',
 *   id: 'post-123',
 * });
 *
 * // Create document -> MutationResult<T> = { message, item }. Calls are
 * // checked by default, as a signed-out visitor where they name nobody;
 * // trusted server code asks with `overrideAccess: true`.
 * const created = await nextly.create({
 *   collection: 'posts',
 *   data: { title: 'Hello', content: 'World' },
 *   overrideAccess: true,
 * });
 * created.item;     // Post
 * created.message;  // string
 * ```
 *
 * @packageDocumentation
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { passwordCredentialDeps } from "../auth/credentials/credential-deps";
import type { CredentialDeps } from "../auth/credentials/verify-credentials";
import { readSessionRoles } from "../auth/session/read-session-roles";
import { boundedSurface } from "../database/transaction-bounds";
import { container } from "../di/container";
import { isServicesRegistered } from "../di/service-access";
import { onAIUsage } from "../domains/ai/ai-usage-events";
import { buildAuditLogWriter } from "../domains/audit/audit-log-writer";
import type { ApiKeyService } from "../domains/auth/services/api-key-service";
import { AuthService } from "../domains/auth/services/auth-service";
import type { IdentityService } from "../domains/auth/services/identity-service";
import { PermissionService } from "../domains/auth/services/permission-service";
import type { RBACAccessControlService } from "../domains/auth/services/rbac-access-control-service";
import { RolePermissionService } from "../domains/auth/services/role-permission-service";
import { RoleService } from "../domains/auth/services/role-service";
import { EmailDeliveryActivity } from "../domains/email/delivery-activity";
import type { EmailDeliveryService } from "../domains/email/services/email-delivery-service";
import type { FieldRewriteResult } from "../domains/versions/field-rewrite";
import { NextlyError } from "../errors/nextly-error";
import { assertBootMigrationsSettled } from "../init/boot-migrations-gate";
import { startInFlight } from "../init/start-in-flight";
import { createNextlyPrincipals } from "../plugins/principals/api";
import type { NextlyPrincipals } from "../plugins/principals/types";
import { buildPluginServicesNamespace } from "../plugins/services/plugin-services-registry";
import {
  publicSiteSettingsOf,
  type PublicSiteSettings,
} from "../runtime/site-settings-read";
import type { CollectionsHandler } from "../services/collections-handler";
import type { EmailProviderService } from "../services/email/email-provider-service";
import type { EmailService } from "../services/email/email-service";
import type { EmailTemplateService } from "../services/email/email-template-service";
import type { FieldGroupRegistryService } from "../services/field-groups/field-group-registry-service";
import type { GeneralSettingsService } from "../services/general-settings/general-settings-service";
import type { MediaService } from "../services/media/media-service";
import type { Logger } from "../services/shared";
import type { SingleEntryService } from "../services/singles/single-entry-service";
import type { SingleRegistryService } from "../services/singles/single-registry-service";
import { UserAccountService } from "../services/users/user-account-service";
import type { UserFieldDefinitionService } from "../services/users/user-field-definition-service";
import type { UserService } from "../services/users/user-service";
import { assertPaginationIsComplete } from "../shared/base-registry-service";
import { consoleLogger } from "../shared/types";

import { installLegacyFieldGroupsNamespaceGuard } from "./legacy-field-groups-namespace";
import * as authNs from "./namespaces/auth";
import * as collectionsNs from "./namespaces/collections";
import type { DirectLoginDeps, NextlyContext } from "./namespaces/context";
import { runAsCaller, withLanguagesPinned } from "./namespaces/helpers";
import {
  createAINamespace,
  createAccessNamespace,
  createApiKeysNamespace,
  createFilesNamespace,
  createContentEventsNamespace,
  createFieldsNamespace,
  createTrashNamespace,
  createJobsNamespace,
  createNoticesNamespace,
  createTranslationsNamespace,
  createVersionsNamespace,
  createWorkflowsNamespace,
  createReleasesNamespace,
  createFieldGroupsNamespace,
  createEmailDeliveriesNamespace,
  createEmailNamespace,
  createEmailProvidersNamespace,
  createEmailTemplatesNamespace,
  createFormsNamespace,
  createMediaNamespace,
  createPermissionsNamespace,
  createRolesNamespace,
  createUserFieldsNamespace,
  createUsersNamespace,
  createWebhooksNamespace,
  type AINamespace,
  type AccessNamespace,
  type ApiKeysNamespace,
  type FilesNamespace,
  type ContentEventsNamespace,
  type FieldsNamespace,
  type TrashNamespace,
  type TrashRestoreArgs,
  type JobsNamespace,
  type NoticesNamespace,
  type TranslationsNamespace,
  type VersionsNamespace,
  type WorkflowsNamespace,
  type ReleasesNamespace,
  type WebhooksNamespace,
  type FieldGroupsNamespace,
  type EmailDeliveriesNamespace,
  type EmailNamespace,
  type EmailProvidersNamespace,
  type EmailTemplatesNamespace,
  type FormsNamespace,
  type MediaNamespace,
  type PermissionsNamespace,
  type RolesNamespace,
  type UserFieldsNamespace,
  type UsersNamespace,
} from "./namespaces/index";
import {
  createRateLimitNamespace,
  type RateLimitNamespace,
} from "./namespaces/rate-limit";
import * as singlesNs from "./namespaces/singles";
import { guardPrincipalOperations } from "./principal-boundary";
import type {
  ApplyEmailTemplateUpdateArgs,
  CompareEmailTemplateArgs,
  OverrideEmailTemplateArgs,
  ResetEmailTemplateArgs,
  UndoEmailTemplateUpdateArgs,
} from "./types/email";
import type {
  AuthResult,
  BulkDeleteArgs,
  BulkOperationResult,
  ChangePasswordArgs,
  CollectionSlug,
  CountArgs,
  CountResult,
  GroupArgs,
  GroupResult,
  TimeseriesArgs,
  TimeseriesResult,
  CreateArgs,
  CreateFromSourceArgs,
  CollectionReadRow,
  StatusOption,
  RowFromCollectionSlug,
  RowFromSingleSlug,
  DeleteArgs,
  DeleteResult,
  DirectAPIConfig,
  DuplicateArgs,
  FindArgs,
  FindByIDArgs,
  FindSingleArgs,
  FoundSingle,
  FindSinglesArgs,
  ForgotPasswordArgs,
  ListResult,
  LoginArgs,
  LoginResult,
  MutationResult,
  RegisterArgs,
  ResetPasswordArgs,
  SingleListResult,
  SingleSlug,
  UpdateArgs,
  RewriteFieldArgs,
  RewriteSingleFieldArgs,
  PublishArgs,
  PublishResult,
  UpdateSingleArgs,
  UserContext,
  VerifyEmailArgs,
  CheckAccessArgs,
  CheckApiKeyArgs,
  CreateApiKeyArgs,
  CreateEmailProviderArgs,
  CreateEmailTemplateArgs,
  CreateFolderArgs,
  CreatePermissionArgs,
  CreateRoleArgs,
  CreateUserArgs,
  CreateUserFieldArgs,
  DeleteEmailProviderArgs,
  DeleteEmailTemplateArgs,
  DeleteMediaArgs,
  DeletePermissionArgs,
  DeleteRoleArgs,
  DeleteUserArgs,
  DeleteUserFieldArgs,
  FindApiKeyByIDArgs,
  FindFieldGroupBySlugArgs,
  FindFieldGroupsArgs,
  FindEmailProviderByIDArgs,
  FindEmailProvidersArgs,
  FindEmailTemplateByIDArgs,
  FindEmailTemplateBySlugArgs,
  FindEmailTemplatesArgs,
  FindEmailActivityArgs,
  FindEmailDeliveriesArgs,
  FindQueuedEmailsArgs,
  EmailLastSentArgs,
  EmailOverdueArgs,
  FindFormBySlugArgs,
  FindFormsArgs,
  FindMediaArgs,
  FindMediaByIDArgs,
  FindMediaByIDsArgs,
  MediaCopyArgs,
  MediaCopiesArgs,
  FindOneUserArgs,
  FindPermissionByIDArgs,
  FindPermissionsArgs,
  FindRoleByIDArgs,
  FindRolesArgs,
  FindUserByIDArgs,
  FindUserFieldByIDArgs,
  FindUserFieldsArgs,
  FindUsersArgs,
  FormSubmissionsArgs,
  GetRolePermissionsArgs,
  ListApiKeysArgs,
  ListFoldersArgs,
  ListUserIdentitiesArgs,
  BulkDeleteMediaArgs,
  PreviewEmailTemplateArgs,
  ReorderUserFieldsArgs,
  RevokeApiKeyArgs,
  SendEmailArgs,
  SendTemplateEmailArgs,
  QueueEmailArgs,
  QueueTemplateEmailArgs,
  SetDefaultProviderArgs,
  SetRolePermissionsArgs,
  SubmitFormArgs,
  TestEmailProviderArgs,
  UnlinkIdentityArgs,
  UpdateApiKeyArgs,
  UpdateEmailProviderArgs,
  UpdateEmailTemplateArgs,
  UpdateMediaArgs,
  UpdateRoleArgs,
  UpdateUserArgs,
  UpdateUserFieldArgs,
  UploadMediaArgs,
} from "./types/index";
import type { JobActionArgs, JobSlug, QueueJobArgs } from "./types/jobs";
import type { ListWebhooksArgs } from "./types/webhooks";

/**
 * Nextly Direct API class.
 *
 * Provides direct server-side access to database operations without HTTP overhead.
 * All methods bypass HTTP and call directly into the service layer.
 *
 * **Default Behavior:**
 * - Every call is checked against access rules unless it asks for trust in so
 *   many words with `overrideAccess: true`.
 * - A checked call that names no `user` is judged as a site visitor who is not
 *   signed in, as a REST request with no session is: it reads what the Public
 *   role may read, and is refused every write.
 *
 * @example
 * ```typescript
 * const nextly = requireNextly();
 *
 * // Default: checked, as a visitor. Returns ListResult<T> = { items, meta }.
 * const posts = await nextly.find({ collection: 'posts' });
 * posts.items;       // Post[] the Public role may read
 * posts.meta.total;  // number
 *
 * // Checked as a person
 * const userPosts = await nextly.find({
 *   collection: 'posts',
 *   user: { id: 'user-123', role: 'editor' },
 * });
 *
 * // Trusted server work (seeding, background jobs): ask for it explicitly
 * const allPosts = await nextly.find({ collection: 'posts', overrideAccess: true });
 * ```
 */
export class Nextly implements NextlyContext {
  /**
   * Default configuration applied to all operations.
   *
   * @internal
   */
  public readonly defaultConfig: DirectAPIConfig;

  public readonly users: UsersNamespace;
  public readonly media: MediaNamespace;
  public readonly forms: FormsNamespace;
  public readonly fieldGroups: FieldGroupsNamespace;
  public readonly email: EmailNamespace;
  public readonly emailProviders: EmailProvidersNamespace;
  public readonly emailTemplates: EmailTemplatesNamespace;
  /** @experimental The delivery log and queued email, read as the Email hub's Activity reads them. */
  public readonly emailDeliveries: EmailDeliveriesNamespace;
  public readonly userFields: UserFieldsNamespace;
  public readonly roles: RolesNamespace;
  public readonly permissions: PermissionsNamespace;
  public readonly access: AccessNamespace;
  public readonly apiKeys: ApiKeysNamespace;
  public readonly jobs: JobsNamespace;
  public readonly releases: ReleasesNamespace;
  /** @experimental The webhook endpoints, read as REST reads them. */
  public readonly webhooks: WebhooksNamespace;
  /** A person's own notices. */
  public readonly notices: NoticesNamespace;
  /** @experimental Housekeeping of the store rate limits count in. */
  public readonly rateLimit: RateLimitNamespace;
  /** @experimental AI: run, stream, embed, status, and the usage hook. */
  public readonly ai: AINamespace;
  /** @experimental A translated document's texts, their sources and their suggestions. */
  public readonly translations: TranslationsNamespace;
  /** A document's history: list, read, compare, name, restore. */
  public readonly versions: VersionsNamespace;
  /** A subject's content events: a document's or a release's. */
  public readonly contentEvents: ContentEventsNamespace;
  /** Review state under a workflow: read it, take steps, assign, what waits. */
  public readonly workflows: WorkflowsNamespace;
  /** @experimental Recognising a plugin's kind of signed-in person. */
  public readonly principals: NextlyPrincipals;
  /** @experimental A collection's private files: the checked download. */
  public readonly files: FilesNamespace;
  /** @experimental Deleted entries: list, restore, empty. */
  public readonly trash: TrashNamespace;
  /** @experimental What a collection or a Single is made of, as the caller may know it. */
  public readonly fields: FieldsNamespace;

  /**
   * Create a new Nextly instance.
   *
   * @param config - Default configuration for all operations
   */
  constructor(config: DirectAPIConfig = {}) {
    refusePrincipalDefault(config);
    // Checked unless the caller asks for trust: a call that says nothing about
    // access is judged by the rules, and one that names nobody as a visitor.
    // Only `true` is trust; an `undefined` forwarded from an optional is not.
    this.defaultConfig = {
      ...config,
      overrideAccess: config.overrideAccess === true,
    };

    // A namespace the access default judges is handed the instance's defaults,
    // so a refusal of a call that relied on the old trusted default says so.
    // The ones it does not judge (`forms`, `access`, `jobs`, `notices`, `ai`,
    // `files`) are not, since trust would change nothing there.
    this.users = withLanguagesPinned(
      createUsersNamespace(this),
      this.defaultConfig
    );
    this.media = withLanguagesPinned(
      createMediaNamespace(this),
      this.defaultConfig
    );
    // One language list per call, as the collection and Single methods have through
    // `runAsCaller`: a submission writes an entry, and a field group's change seeds its rows.
    // Every namespace runs each call that way, with the stored schema version checked first, as a
    // request does, so no namespace is a door around either.
    this.forms = withLanguagesPinned(createFormsNamespace(this));
    this.fieldGroups = withLanguagesPinned(
      createFieldGroupsNamespace(this),
      this.defaultConfig
    );
    this.email = withLanguagesPinned(
      createEmailNamespace(this),
      this.defaultConfig
    );
    this.emailProviders = withLanguagesPinned(
      createEmailProvidersNamespace(this),
      this.defaultConfig
    );
    this.emailTemplates = withLanguagesPinned(
      createEmailTemplatesNamespace(this),
      this.defaultConfig
    );
    this.emailDeliveries = withLanguagesPinned(
      createEmailDeliveriesNamespace(this),
      this.defaultConfig
    );
    this.userFields = withLanguagesPinned(
      createUserFieldsNamespace(this),
      this.defaultConfig
    );
    this.roles = withLanguagesPinned(
      createRolesNamespace(this),
      this.defaultConfig
    );
    this.permissions = withLanguagesPinned(
      createPermissionsNamespace(this),
      this.defaultConfig
    );
    this.access = withLanguagesPinned(createAccessNamespace(this));
    this.apiKeys = withLanguagesPinned(
      createApiKeysNamespace(this),
      this.defaultConfig
    );
    this.jobs = withLanguagesPinned(
      createJobsNamespace(this),
      this.defaultConfig
    );
    this.releases = withLanguagesPinned(
      createReleasesNamespace(this),
      this.defaultConfig
    );
    this.webhooks = withLanguagesPinned(
      createWebhooksNamespace(this),
      this.defaultConfig
    );
    this.notices = withLanguagesPinned(createNoticesNamespace());
    this.rateLimit = createRateLimitNamespace();
    // `onUsage` kept as it is: the pinning wraps a method's answer in a
    // promise, and this one answers with the function that stops listening.
    const ai = createAINamespace(this);
    this.ai = {
      ...withLanguagesPinned(ai),
      onUsage: listener => ai.onUsage(listener),
    };
    this.translations = withLanguagesPinned(
      createTranslationsNamespace(this),
      this.defaultConfig
    );
    this.versions = withLanguagesPinned(
      createVersionsNamespace(this),
      this.defaultConfig
    );
    this.contentEvents = withLanguagesPinned(
      createContentEventsNamespace(this),
      this.defaultConfig
    );
    this.workflows = withLanguagesPinned(
      createWorkflowsNamespace(this),
      this.defaultConfig
    );
    this.trash = withLanguagesPinned(
      createTrashNamespace(this),
      this.defaultConfig
    );
    // Not handed the defaults: trust changes nothing of what it answers.
    this.fields = withLanguagesPinned(createFieldsNamespace(this));
    this.principals = createNextlyPrincipals();
    this.files = withLanguagesPinned(createFilesNamespace());

    // The instance its callers reach: only the collection and Single
    // operations may be made as a plugin-defined person, and every other
    // method and namespace refuses `principal` rather than ignore it and run
    // as the server. And every call made through it, from a route, a server
    // action or a script, opens its transactions held to the site's
    // transaction bounds, so a save whose process stops part way never keeps
    // its collection's locks (`database/transaction-bounds`).
    // The instance's settings are not a namespace and are handed out as
    // they are, as the principal guard leaves them.
    return boundedSurface(
      guardPrincipalOperations(this),
      new Set(["defaultConfig"])
    );
  }

  /**
   * @experimental In-process access to plugin-contributed services (D66), keyed
   * by plugin name then service name — the same registry exposed to plugins as
   * `ctx.services.plugins`. Lazily resolved (instantiated on first access). Cast
   * to your service's type, or import it from the providing plugin.
   */
  public get plugins(): Record<string, Record<string, unknown>> {
    return buildPluginServicesNamespace();
  }

  /**
   * Get the forms collection slug.
   * Defaults to "forms" (matching the form builder plugin default).
   *
   * @internal
   */
  public get formsCollectionSlug(): string {
    return this.defaultConfig.forms?.collectionSlug ?? "forms";
  }

  /**
   * Get the form submissions collection slug.
   * Defaults to "form-submissions" (matching the form builder plugin default).
   *
   * @internal
   */
  public get submissionsCollectionSlug(): string {
    return (
      this.defaultConfig.forms?.submissionCollectionSlug ?? "form-submissions"
    );
  }

  /** @internal */
  public get collectionsHandler(): CollectionsHandler {
    return container.get<CollectionsHandler>("collectionsHandler");
  }

  /** @internal */
  public get singleEntryService(): SingleEntryService {
    return container.get<SingleEntryService>("singleEntryService");
  }

  /** @internal */
  public get singleRegistryService(): SingleRegistryService {
    return container.get<SingleRegistryService>("singleRegistryService");
  }

  /** Cached AuthService — not registered in the DI container. */
  private _authService: AuthService | null = null;

  /** @internal */
  public get authService(): AuthService {
    if (!this._authService) {
      const adapter = container.get<DrizzleAdapter>("adapter");
      const logger = container.has("logger")
        ? container.get<Logger>("logger")
        : consoleLogger;

      const emailService = container.has("emailService")
        ? container.get<EmailService>("emailService")
        : undefined;

      this._authService = new AuthService(adapter, logger, emailService);
    }
    return this._authService;
  }

  /** Cached password sign-in dependencies, shared with the auth router. */
  private _passwordCredentialDeps: CredentialDeps | null = null;

  /** @internal */
  public get passwordCredentialDeps(): CredentialDeps {
    this._passwordCredentialDeps ??= passwordCredentialDeps(() =>
      container.get<DrizzleAdapter>("adapter")
    );
    return this._passwordCredentialDeps;
  }

  /** Cached Direct API login dependencies, read through the container. */
  private _directLoginDeps: DirectLoginDeps | null = null;

  /** @internal */
  public get directLoginDeps(): DirectLoginDeps {
    // Resolved per call through the container, as the auth router resolves
    // them, so a login made before the services finish registering reads the
    // adapter that is registered when it runs, not one captured here.
    this._directLoginDeps ??= {
      fetchSessionRoles: userId =>
        readSessionRoles(container.get<DrizzleAdapter>("adapter"), userId),
      auditLog: buildAuditLogWriter(name => container.get(name)),
    };
    return this._directLoginDeps;
  }

  /** Cached UserAccountService — not registered in the DI container. */
  private _userAccountService: UserAccountService | null = null;

  /** @internal */
  public get userAccountService(): UserAccountService {
    if (!this._userAccountService) {
      const adapter = container.get<DrizzleAdapter>("adapter");
      const logger = container.has("logger")
        ? container.get<Logger>("logger")
        : consoleLogger;
      this._userAccountService = new UserAccountService(adapter, logger);
    }
    return this._userAccountService;
  }

  /** @internal */
  public get userService(): UserService {
    return container.get<UserService>("userService");
  }

  /** @internal */
  public get mediaService(): MediaService {
    return container.get<MediaService>("mediaService");
  }

  /** @internal */
  public get fieldGroupRegistryService(): FieldGroupRegistryService {
    return container.get<FieldGroupRegistryService>(
      "fieldGroupRegistryService"
    );
  }

  /** @internal */
  public get emailProviderService(): EmailProviderService {
    return container.get<EmailProviderService>("emailProviderService");
  }

  /** @internal */
  public get emailTemplateService(): EmailTemplateService {
    return container.get<EmailTemplateService>("emailTemplateService");
  }

  /** @internal */
  public get userFieldDefinitionService(): UserFieldDefinitionService {
    return container.get<UserFieldDefinitionService>(
      "userFieldDefinitionService"
    );
  }

  /** @internal */
  public get emailSendService(): EmailService {
    return container.get<EmailService>("emailService");
  }

  /** @internal The Activity reads, over the adapter registered when called. */
  public get emailDeliveryActivity(): EmailDeliveryActivity {
    return new EmailDeliveryActivity(
      container.get<DrizzleAdapter>("adapter"),
      container.get<EmailDeliveryService>("emailDeliveryService")
    );
  }

  /** Cached RoleService — not registered in the DI container. */
  private _rbacRoleService: RoleService | null = null;

  /** @internal */
  public get rbacRoleService(): RoleService {
    if (!this._rbacRoleService) {
      const adapter = container.get<DrizzleAdapter>("adapter");
      const logger = container.has("logger")
        ? container.get<Logger>("logger")
        : consoleLogger;
      this._rbacRoleService = new RoleService(adapter, logger);
    }
    return this._rbacRoleService;
  }

  /** Cached PermissionService — not registered in the DI container. */
  private _rbacPermissionService: PermissionService | null = null;

  /** @internal */
  public get rbacPermissionService(): PermissionService {
    if (!this._rbacPermissionService) {
      const adapter = container.get<DrizzleAdapter>("adapter");
      const logger = container.has("logger")
        ? container.get<Logger>("logger")
        : consoleLogger;
      this._rbacPermissionService = new PermissionService(adapter, logger);
    }
    return this._rbacPermissionService;
  }

  /** Cached RolePermissionService — not registered in the DI container. */
  private _rbacRolePermissionService: RolePermissionService | null = null;

  /** @internal */
  public get rbacRolePermissionService(): RolePermissionService {
    if (!this._rbacRolePermissionService) {
      const adapter = container.get<DrizzleAdapter>("adapter");
      const logger = container.has("logger")
        ? container.get<Logger>("logger")
        : consoleLogger;
      this._rbacRolePermissionService = new RolePermissionService(
        adapter,
        logger
      );
    }
    return this._rbacRolePermissionService;
  }

  /** @internal */
  public get rbacAccessControlService(): RBACAccessControlService {
    return container.get<RBACAccessControlService>("rbacAccessControlService");
  }

  /** @internal */
  public get apiKeyService(): ApiKeyService {
    return container.get<ApiKeyService>("apiKeyService");
  }

  /** @internal */
  public get identityService(): IdentityService {
    return container.get<IdentityService>("identityService");
  }

  /**
   * Find multiple documents in a collection.
   *
   * (`{ items, meta }`). Callers migrating from `{ docs, totalDocs, ... }`:
   * `result.docs` -> `result.items`, `result.totalDocs` -> `result.meta.total`.
   *
   * @throws {NextlyError} If the operation fails
   */
  find<
    TSlug extends CollectionSlug,
    TStatus extends StatusOption | undefined = undefined,
  >(
    args: FindArgs<TSlug> & { status?: TStatus }
  ): Promise<ListResult<CollectionReadRow<TSlug, TStatus>>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.find(this, callArgs)
    );
  }

  /**
   * Find a single document by ID. Returns `null` when not found and
   * `disableErrors` is `true`; otherwise throws.
   */
  findByID<
    TSlug extends CollectionSlug,
    TStatus extends StatusOption | undefined = undefined,
    TDraft extends boolean | undefined = undefined,
  >(
    args: FindByIDArgs<TSlug> & { status?: TStatus; draft?: TDraft }
  ): Promise<CollectionReadRow<TSlug, TStatus, TDraft> | null> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.findByID(this, callArgs)
    );
  }

  /**
   * Create a new document in a collection.
   *
   * created doc must read `result.item` (was a bare `T`).
   */
  create<TSlug extends CollectionSlug>(
    args: CreateArgs<TSlug>
  ): Promise<MutationResult<RowFromCollectionSlug<TSlug>>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.create(this, callArgs)
    );
  }

  /**
   * Update a document by ID or by `where` clause (returns the first match).
   *
   * updated doc must read `result.item` (was a bare `T`).
   */
  update<TSlug extends CollectionSlug>(
    args: UpdateArgs<TSlug>
  ): Promise<MutationResult<RowFromCollectionSlug<TSlug>>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.update(this, callArgs)
    );
  }

  /**
   * @experimental Rewrite one field of an entry or a Single on its live copy
   * and on every pending draft that holds it, without publishing, from the
   * version the caller read. See `RewriteFieldArgs`.
   */
  rewriteField(
    args: RewriteFieldArgs | RewriteSingleFieldArgs
  ): Promise<MutationResult<FieldRewriteResult>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.rewriteField(this, callArgs)
    );
  }

  /**
   * Publish the parts of one entry `args` chooses: some of its languages, or every one, and its
   * shared part. With `describe`, say what publishing them would do, and change nothing.
   *
   * @experimental Until publishing per language is complete.
   */
  publish(args: PublishArgs): Promise<MutationResult<PublishResult>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.publish(this, callArgs)
    );
  }

  /**
   * Unpublish the parts of one entry `args` chooses, or say what doing so would do.
   *
   * @experimental Until publishing per language is complete.
   */
  unpublish(args: PublishArgs): Promise<MutationResult<PublishResult>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.unpublish(this, callArgs)
    );
  }

  /**
   * Delete a document by ID or by `where` clause.
   *
   * where `item` carries the deleted `id`. The bulk-by-where path still
   * returns the legacy `DeleteResult` shape (`{ deleted, ids }`) because
   * a multi-row delete cannot collapse to a single mutation envelope.
   */
  delete<TSlug extends CollectionSlug = CollectionSlug>(
    args: DeleteArgs<TSlug>
  ): Promise<MutationResult<{ id: string }> | DeleteResult> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.deleteEntry(this, callArgs)
    );
  }

  /**
   * Count documents matching a query.
   *
   */
  count(args: CountArgs): Promise<CountResult> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.count(this, callArgs)
    );
  }

  /**
   * How many documents carry each distinct value of one field.
   *
   * Answers over the rows a `count` with the same arguments would have
   * counted, because both resolve that row set through one pipeline.
   */
  group(args: GroupArgs): Promise<GroupResult> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.group(this, callArgs)
    );
  }

  /** How many documents fall in each interval of a recent window. */
  timeseries(args: TimeseriesArgs): Promise<TimeseriesResult> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.timeseries(this, callArgs)
    );
  }

  /** Bulk-delete multiple documents by IDs (partial success pattern). */
  bulkDelete(args: BulkDeleteArgs): Promise<BulkOperationResult> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.bulkDelete(this, callArgs)
    );
  }

  /**
   * @experimental Create a document that copies a stored one, reading the
   * source as the caller first; nothing is created where that read is
   * refused. The new document's field validators are told what it copies,
   * so a value the source already holds may count as no change. Intended to
   * become stable, since plugins call it. Not reachable over REST.
   */
  createFromSource<TSlug extends CollectionSlug>(
    args: CreateFromSourceArgs<TSlug>
  ): Promise<MutationResult<RowFromCollectionSlug<TSlug>>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.createFromSource(this, callArgs)
    );
  }

  /**
   * Duplicate a document (optionally applying field overrides).
   *
   * duplicated doc must read `result.item` (was a bare `T`).
   */
  duplicate<TSlug extends CollectionSlug>(
    args: DuplicateArgs<TSlug>
  ): Promise<MutationResult<RowFromCollectionSlug<TSlug>>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      collectionsNs.duplicate(this, callArgs)
    );
  }

  /**
   * Get a Single (global) document by slug. With `createIfMissing: false`, a
   * Single that has no stored document answers `null` and nothing is created;
   * `FoundSingle` adds `null` to the type only for such a call.
   */
  findSingle<
    TSlug extends SingleSlug,
    TCreate extends boolean | undefined = undefined,
  >(
    args: FindSingleArgs<TSlug> & { createIfMissing?: TCreate }
  ): Promise<FoundSingle<TSlug, TCreate>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      singlesNs.findSingle(this, callArgs)
    );
  }

  /**
   * Update a Single (global) document by slug.
   *
   * Returns the same `{ message, item }` envelope the collection mutations do,
   * so every mutation reports its outcome the same way and a post-commit hook
   * failure has somewhere to be reported.
   */
  updateSingle<TSlug extends SingleSlug>(
    args: UpdateSingleArgs<TSlug>
  ): Promise<MutationResult<RowFromSingleSlug<TSlug>>> {
    return runAsCaller(this.defaultConfig, args, callArgs =>
      singlesNs.updateSingle(this, callArgs)
    );
  }

  /** Fetch the content of every registered Single. */
  async findSingles(args: FindSinglesArgs = {}): Promise<SingleListResult> {
    // Refused before the call's own work, the schema follow included: a call this refuses must not
    // read the stored version or reload a definition first. A precondition, so it comes first.
    assertPaginationIsComplete({ limit: args.limit, offset: args.offset });
    return runAsCaller(this.defaultConfig, args, callArgs =>
      singlesNs.findSingles(this, callArgs)
    );
  }

  /**
   * The site's general settings a published page may show: its name, its
   * address, its logo and its time zone, each `null` until the site sets it.
   * Nothing else the settings hold comes back, the administrator's email
   * among it, since the answer is the public allowlist's.
   *
   * A method of the instance so a page served by an instance of its own reads
   * that instance's site, as it reads its content: `readPublicSiteSettings`
   * from `nextly/runtime`, and the block page routes, read it through here.
   *
   * Read from the row, never this process's kept copy: what this answers is
   * cached outside the process, under the tag a settings save expires
   * (`nextlySiteSettingsTags()`). When another instance saves, the refill
   * after that expiry may be made here, and a copy read a moment before the
   * save would be cached again until the next save. A page render asks once
   * per request (the block renderer shares the read), as it always did.
   *
   * @experimental
   */
  async publicSiteSettings(): Promise<PublicSiteSettings> {
    const settings = await container
      .get<GeneralSettingsService>("generalSettingsService")
      .getSettings({ fresh: true });
    return publicSiteSettingsOf(settings);
  }

  /** Verify credentials and return a signed session token. */
  login(args: LoginArgs): Promise<LoginResult> {
    return authNs.login(this, args);
  }

  /** Logout — no-op for the Direct API (session lives in the app). */
  logout(): Promise<void> {
    return authNs.logout();
  }

  /** Fetch the current user's profile (requires explicit `user.id`). */
  me(args: { user: UserContext }): Promise<AuthResult> {
    return authNs.me(this, args);
  }

  /** Update the current user's profile (name/image only). */
  updateMe(args: {
    user: UserContext;
    data: {
      name?: string;
      image?: string;
      /** A language tag (`fr`, `pt-BR`), or null to follow the browser. */
      interfaceLanguage?: string | null;
    };
  }): Promise<AuthResult> {
    return authNs.updateMe(this, args);
  }

  /** Register a new user with email + password. */
  register(args: RegisterArgs): Promise<{ user: Record<string, unknown> }> {
    return authNs.register(this, args);
  }

  /** Change the current user's password (requires the current password). */
  changePassword(
    args: ChangePasswordArgs & { user: UserContext }
  ): Promise<{ success: true }> {
    return authNs.changePassword(this, args);
  }

  /** Initiate password reset (always returns success to avoid leaking emails). */
  forgotPassword(
    args: ForgotPasswordArgs
  ): Promise<{ success: true; token?: string }> {
    return authNs.forgotPassword(this, args);
  }

  /** Reset a user's password using a token from `forgotPassword`. */
  resetPassword(
    args: ResetPasswordArgs
  ): Promise<{ success: true; email?: string }> {
    return authNs.resetPassword(this, args);
  }

  /** Verify a user's email using a verification token. */
  verifyEmail(
    args: VerifyEmailArgs
  ): Promise<{ success: true; email?: string }> {
    return authNs.verifyEmail(this, args);
  }
}

/**
 * Singleton Nextly instance.
 * Stored on globalThis to survive ESM module duplication in Next.js/Turbopack.
 */
const globalForDirectApi = globalThis as unknown as {
  __nextly_directApiInstance?: Nextly | null;
};

/**
 * The Nextly instance this process has already registered.
 *
 * Named for what it demands rather than what it returns. It does NOT
 * initialise: it reads the singleton and throws when there is none, so it is
 * only correct where something else has provably booted the runtime. Where you
 * are not sure, `getNextly({ config })` from `nextly` initialises and is
 * correct in both cases.
 *
 * That difference is why the two no longer share a name. Both were called
 * `getNextly`, one exported from `nextly` and one from `nextly/runtime`, with
 * different arities, different return types and opposite tolerance for an
 * uninitialised process. The example on this function even told readers to
 * import it from `nextly`, where the name resolves to the other one, so the
 * snippet could not compile.
 *
 * **Important:** `registerServices()` must have run before this is called.
 *
 * @param config - Optional configuration to apply to new instance
 * @returns Nextly instance
 * @throws {NextlyError} If services are not registered
 *
 * @example
 * ```typescript
 * import { requireNextly } from 'nextly/runtime';
 *
 * const nextly = requireNextly();
 *
 * // Find posts. Returns ListResult<T> = { items, meta }.
 * const result = await nextly.find({
 *   collection: 'posts',
 *   where: { status: { equals: 'published' } },
 * });
 * result.items;       // Post[]
 * result.meta.total;  // number
 * ```
 */
/**
 * Refuse a person named as a Direct API default. A person is named per call:
 * each operation reads `principal` off its own arguments only, so a default
 * one would be ignored, and every call would run as whoever the instance's
 * other defaults name instead of as the person.
 */
function refusePrincipalDefault(config: DirectAPIConfig | undefined): void {
  if (
    (config as { principal?: unknown } | undefined)?.principal === undefined
  ) {
    return;
  }
  throw NextlyError.invalidInput({
    message:
      "principal cannot be a Direct API default: pass it on each collection or Single operation made as the person.",
    logContext: { reason: "principal-default-refused" },
  });
}

/**
 * Refuse trust as a default of the shared instance. The first call to
 * `requireNextly` builds the instance every caller shares, a hook's
 * `req.nextly` and the `nextly` import among them, so a default of
 * `overrideAccess: true` given there would skip the rules for all of them,
 * whichever code ran first. Trust is asked for per call; an instance of
 * one's own (`new Nextly({ overrideAccess: true })`) reaches no one else.
 */
function refuseSharedTrust(config: DirectAPIConfig | undefined): void {
  if (config?.overrideAccess !== true) return;
  throw NextlyError.invalidInput({
    message:
      "overrideAccess: true cannot be a default of the shared Direct API instance: pass it on each call that must skip the access rules.",
    logContext: { reason: "shared-trust-default-refused" },
  });
}

/**
 * Refuse a person or a key's scope as a default of the shared instance. As
 * with trust ({@link refuseSharedTrust}), the first call to `requireNextly`
 * sets the defaults every caller shares, so a default `user` or `actor` there
 * would make every call naming nobody, a hook's `req.nextly` among them, run
 * with that person's or key's grants, whichever code ran first. A person is
 * named per call, or on an instance of one's own, which reaches no one else.
 */
function refuseSharedPerson(config: DirectAPIConfig | undefined): void {
  if (config?.user === undefined && config?.actor === undefined) return;
  throw NextlyError.invalidInput({
    message:
      "user and actor cannot be defaults of the shared Direct API instance: pass user on each call made as the person, or make an instance of your own with new Nextly({ user }).",
    logContext: { reason: "shared-person-default-refused" },
  });
}

export function requireNextly(config?: DirectAPIConfig): Nextly {
  // Before the singleton is reused, whose construction would otherwise be
  // the only place a default person is refused.
  refusePrincipalDefault(config);
  refuseSharedTrust(config);
  refuseSharedPerson(config);
  // Registered is not the same as allowed to serve: a process whose boot
  // migrations refused must not serve, and a boot still migrating has not
  // answered yet. This getter is synchronous, so it cannot wait for that
  // answer the way the async surfaces do; it refuses instead.
  assertBootMigrationsSettled();

  if (!isServicesRegistered()) {
    throw new NextlyError({
      code: "INTERNAL_ERROR",
      publicMessage:
        "Nextly services not initialized. Call registerServices() before using the Direct API.",
      statusCode: 500,
      // The start-up hook no longer holds requests until Nextly has started,
      // so code that reads synchronously can now run while a start is under
      // way: said apart from nothing having started, with the way to wait.
      ...(startInFlight()
        ? {
            logMessage:
              "requireNextly() was called while Nextly is still starting. " +
              "Await `getNextly({ config })` or `getCachedNextly()`, which " +
              "wait for the start, before reading synchronously.",
          }
        : {}),
    });
  }

  if (!globalForDirectApi.__nextly_directApiInstance) {
    globalForDirectApi.__nextly_directApiInstance = new Nextly(config);
    // Uses register() (not registerSingleton) so the factory always returns the current
    // globalThis instance — important for resetNextlyInstance() in testing.
    if (!container.has("nextlyDirectAPI")) {
      container.register(
        "nextlyDirectAPI",
        () => globalForDirectApi.__nextly_directApiInstance!
      );
    }
  }

  return globalForDirectApi.__nextly_directApiInstance;
}

/**
 * `requireNextly()`, once any start in flight has finished, or a failed one
 * has been made again.
 *
 * The start-up hook begins Nextly's start without waiting for it, so a request
 * can reach a reader while the start is under way. A reader that can wait
 * (the module-level `nextly` object below, a content route's default reader)
 * waits here for that one start, then reads as `requireNextly()` does. A start
 * that failed is made again first (`awaitStartOrRetry`), so the worker recovers
 * once the database is back. Where nothing is starting it reads at once, and
 * where nothing has started it refuses exactly as `requireNextly()` does.
 */
export async function requireNextlyOnceStarted(): Promise<Nextly> {
  // Loaded when a reader first waits: the start imports this module, so a
  // static import here would be a cycle.
  const { awaitStartOrRetry } = await import("../init");
  await awaitStartOrRetry();
  return requireNextly();
}

/**
 * Reset the Nextly singleton instance.
 *
 * Primarily used for testing to ensure a fresh instance.
 *
 * @internal
 */
export function resetNextlyInstance(): void {
  globalForDirectApi.__nextly_directApiInstance = null;
}

/**
 * Whether the Direct API singleton has been built in this process.
 *
 * Answers the question without building it, which `requireNextly()` cannot: asking
 * it constructs the instance and registers the container binding. That makes
 * "was the Direct API resolved?" unobservable through the ordinary surface, so
 * a test cannot tell a caller that resolved it lazily from one that never
 * touched it at all.
 *
 * @internal
 */
export function isNextlyInstantiated(): boolean {
  return Boolean(globalForDirectApi.__nextly_directApiInstance);
}

/**
 * Module-level convenience object for Direct API operations.
 *
 * Each method lazily resolves the Nextly singleton on first call,
 * so it's safe to import at module scope. All methods delegate to
 * `requireNextly()` internally.
 *
 * **Important:** the runtime must already be initialised, or starting, before
 * any method on this object is called. Each one waits for a start in flight
 * and then resolves through `requireNextly()`, which throws when nothing has
 * registered services. `getNextly({ config })` from `nextly` is what
 * initialises.
 *
 * @example
 * ```typescript
 * import { nextly } from 'nextly';
 *
 * // Returns ListResult<T> = { items, meta }.
 * const result = await nextly.find({
 *   collection: 'posts',
 *   where: { status: { equals: 'published' } },
 *   limit: 10,
 *   sort: '-createdAt',
 * });
 * result.items;       // Post[]
 * result.meta.total;  // number
 * ```
 */
export const nextly = {
  // Generic in what the read asks for, as the methods are, so a read here is
  // typed as the same read made on the instance: a draft read returns draft
  // rows, and any other read the rows it always did.
  find: async <
    TSlug extends CollectionSlug,
    TStatus extends StatusOption | undefined = undefined,
  >(
    args: FindArgs<TSlug> & { status?: TStatus }
  ) => (await requireNextlyOnceStarted()).find<TSlug, TStatus>(args),
  findByID: async <
    TSlug extends CollectionSlug,
    TStatus extends StatusOption | undefined = undefined,
    TDraft extends boolean | undefined = undefined,
  >(
    args: FindByIDArgs<TSlug> & { status?: TStatus; draft?: TDraft }
  ) =>
    (await requireNextlyOnceStarted()).findByID<TSlug, TStatus, TDraft>(args),
  create: async <TSlug extends CollectionSlug>(args: CreateArgs<TSlug>) =>
    (await requireNextlyOnceStarted()).create(args),
  update: async <TSlug extends CollectionSlug>(args: UpdateArgs<TSlug>) =>
    (await requireNextlyOnceStarted()).update(args),
  /** Rewrite one field on an entry's or a Single's live copy and drafts. @experimental */
  rewriteField: async (args: RewriteFieldArgs | RewriteSingleFieldArgs) =>
    (await requireNextlyOnceStarted()).rewriteField(args),
  /** Publish the chosen parts of one entry. @experimental */
  publish: async (args: PublishArgs) =>
    (await requireNextlyOnceStarted()).publish(args),
  /** Unpublish the chosen parts of one entry. @experimental */
  unpublish: async (args: PublishArgs) =>
    (await requireNextlyOnceStarted()).unpublish(args),
  delete: async (args: DeleteArgs) =>
    (await requireNextlyOnceStarted()).delete(args),
  count: async (args: CountArgs) =>
    (await requireNextlyOnceStarted()).count(args),
  group: async (args: GroupArgs) =>
    (await requireNextlyOnceStarted()).group(args),
  timeseries: async (args: TimeseriesArgs) =>
    (await requireNextlyOnceStarted()).timeseries(args),
  bulkDelete: async (args: BulkDeleteArgs) =>
    (await requireNextlyOnceStarted()).bulkDelete(args),
  duplicate: async <TSlug extends CollectionSlug>(args: DuplicateArgs<TSlug>) =>
    (await requireNextlyOnceStarted()).duplicate(args),
  /** Create a document that copies a stored one, read as the caller first. @experimental */
  createFromSource: async <TSlug extends CollectionSlug>(
    args: CreateFromSourceArgs<TSlug>
  ) => (await requireNextlyOnceStarted()).createFromSource(args),

  // Generic in `TCreate` as the method is, so this delegate answers the same
  // type for the same call. The answer type and the inner call's type
  // arguments are stated rather than inferred: inferred, a call that left
  // `createIfMissing` out resolved the inner `TCreate` to nothing and answered
  // `never`.
  findSingle: async <
    TSlug extends SingleSlug,
    TCreate extends boolean | undefined = undefined,
  >(
    args: FindSingleArgs<TSlug> & { createIfMissing?: TCreate }
  ): Promise<FoundSingle<TSlug, TCreate>> =>
    (await requireNextlyOnceStarted()).findSingle<TSlug, TCreate>(args),
  updateSingle: async <TSlug extends SingleSlug>(
    args: UpdateSingleArgs<TSlug>
  ) => (await requireNextlyOnceStarted()).updateSingle(args),
  findSingles: async (args?: FindSinglesArgs) =>
    (await requireNextlyOnceStarted()).findSingles(args ?? {}),
  // Delegated like the reads above, so this object handed to a page route as
  // its reader still shows the site's settings.
  publicSiteSettings: async (): Promise<PublicSiteSettings> =>
    (await requireNextlyOnceStarted()).publicSiteSettings(),

  login: async (args: LoginArgs) =>
    (await requireNextlyOnceStarted()).login(args),
  logout: async () => (await requireNextlyOnceStarted()).logout(),
  me: async (args: { user: UserContext }) =>
    (await requireNextlyOnceStarted()).me(args),
  updateMe: async (args: {
    user: UserContext;
    data: {
      name?: string;
      image?: string;
      /** A language tag (`fr`, `pt-BR`), or null to follow the browser. */
      interfaceLanguage?: string | null;
    };
  }) => (await requireNextlyOnceStarted()).updateMe(args),
  register: async (args: RegisterArgs) =>
    (await requireNextlyOnceStarted()).register(args),
  changePassword: async (args: ChangePasswordArgs & { user: UserContext }) =>
    (await requireNextlyOnceStarted()).changePassword(args),
  forgotPassword: async (args: ForgotPasswordArgs) =>
    (await requireNextlyOnceStarted()).forgotPassword(args),
  resetPassword: async (args: ResetPasswordArgs) =>
    (await requireNextlyOnceStarted()).resetPassword(args),
  verifyEmail: async (args: VerifyEmailArgs) =>
    (await requireNextlyOnceStarted()).verifyEmail(args),

  jobs: {
    queue: async <TTask extends JobSlug>(args: QueueJobArgs<TTask>) =>
      (await requireNextlyOnceStarted()).jobs.queue(args),
    retry: async (args: JobActionArgs) =>
      (await requireNextlyOnceStarted()).jobs.retry(args),
    cancel: async (args: JobActionArgs) =>
      (await requireNextlyOnceStarted()).jobs.cancel(args),
  },

  files: {
    download: async args =>
      (await requireNextlyOnceStarted()).files.download(args),
  } satisfies FilesNamespace,

  principals: {
    fromRequest: async (request: Request, kind: string) =>
      (await requireNextlyOnceStarted()).principals.fromRequest(request, kind),
    byId: async (kind: string, id: string) =>
      (await requireNextlyOnceStarted()).principals.byId(kind, id),
  },

  // Checked against the namespace's own type, like releases. Listening needs
  // no started instance: the hook is process-wide.
  ai: {
    status: async (args?) => (await requireNextlyOnceStarted()).ai.status(args),
    tasks: async (args?) => (await requireNextlyOnceStarted()).ai.tasks(args),
    run: async args => (await requireNextlyOnceStarted()).ai.run(args),
    stream: async args => (await requireNextlyOnceStarted()).ai.stream(args),
    embed: async args => (await requireNextlyOnceStarted()).ai.embed(args),
    checkBulkJob: async (args?) =>
      (await requireNextlyOnceStarted()).ai.checkBulkJob(args),
    test: async (args?) => (await requireNextlyOnceStarted()).ai.test(args),
    onUsage: listener => onAIUsage(listener),
  } satisfies AINamespace,

  rateLimit: {
    sweep: async () => (await requireNextlyOnceStarted()).rateLimit.sweep(),
  } satisfies RateLimitNamespace,

  notices: {
    find: async (args: Parameters<NoticesNamespace["find"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.find(args),
    count: async (args: Parameters<NoticesNamespace["count"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.count(args),
    kinds: async (args: Parameters<NoticesNamespace["kinds"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.kinds(args),
    settings: {
      get: async (args: Parameters<NoticesNamespace["settings"]["get"]>[0]) =>
        (await requireNextlyOnceStarted()).notices.settings.get(args),
      update: async (
        args: Parameters<NoticesNamespace["settings"]["update"]>[0]
      ) => (await requireNextlyOnceStarted()).notices.settings.update(args),
      reset: async (
        args: Parameters<NoticesNamespace["settings"]["reset"]>[0]
      ) => (await requireNextlyOnceStarted()).notices.settings.reset(args),
    },
    markRead: async (args: Parameters<NoticesNamespace["markRead"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.markRead(args),
    markUnread: async (args: Parameters<NoticesNamespace["markUnread"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.markUnread(args),
    counts: async (args: Parameters<NoticesNamespace["counts"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.counts(args),
    markDone: async (args: Parameters<NoticesNamespace["markDone"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.markDone(args),
    markUndone: async (args: Parameters<NoticesNamespace["markUndone"]>[0]) =>
      (await requireNextlyOnceStarted()).notices.markUndone(args),
    // `satisfies`, as the other namespaces here: a call the namespace adds
    // fails to compile until it is delegated too.
  } satisfies NoticesNamespace,

  translations: {
    sourceChange: async args =>
      (await requireNextlyOnceStarted()).translations.sourceChange(args),
    keepCurrent: async args =>
      (await requireNextlyOnceStarted()).translations.keepCurrent(args),
    units: async args =>
      (await requireNextlyOnceStarted()).translations.units(args),
    acceptSuggestion: async args =>
      (await requireNextlyOnceStarted()).translations.acceptSuggestion(args),
    dismissSuggestion: async args =>
      (await requireNextlyOnceStarted()).translations.dismissSuggestion(args),
  } satisfies TranslationsNamespace,

  contentEvents: {
    list: async args =>
      (await requireNextlyOnceStarted()).contentEvents.list(args),
  } satisfies ContentEventsNamespace,

  trash: {
    list: async args => (await requireNextlyOnceStarted()).trash.list(args),
    restore: async <A extends TrashRestoreArgs>(args: A) =>
      (await requireNextlyOnceStarted()).trash.restore(args),
    empty: async args => (await requireNextlyOnceStarted()).trash.empty(args),
  } satisfies TrashNamespace,

  fields: {
    describe: async args =>
      (await requireNextlyOnceStarted()).fields.describe(args),
    check: async args => (await requireNextlyOnceStarted()).fields.check(args),
  } satisfies FieldsNamespace,

  // Checked against the namespace's own type, so a method added there and
  // not delegated here is a compile error rather than a gap a caller finds.
  releases: {
    create: async args =>
      (await requireNextlyOnceStarted()).releases.create(args),
    // Optional, as the namespace declares them: `satisfies` keeps an arrow's
    // own parameter list, so a bare `args =>` would require an argument.
    find: async (args?) =>
      (await requireNextlyOnceStarted()).releases.find(args),
    count: async (args?) =>
      (await requireNextlyOnceStarted()).releases.count(args),
    calendar: async args =>
      (await requireNextlyOnceStarted()).releases.calendar(args),
    findByID: async args =>
      (await requireNextlyOnceStarted()).releases.findByID(args),
    capabilities: async args =>
      (await requireNextlyOnceStarted()).releases.capabilities(args),
    blockingReasons: async args =>
      (await requireNextlyOnceStarted()).releases.blockingReasons(args),
    blockersOf: async args =>
      (await requireNextlyOnceStarted()).releases.blockersOf(args),
    readiness: async args =>
      (await requireNextlyOnceStarted()).releases.readiness(args),
    readinessOf: async args =>
      (await requireNextlyOnceStarted()).releases.readinessOf(args),
    memberCounts: async args =>
      (await requireNextlyOnceStarted()).releases.memberCounts(args),
    addMember: async args =>
      (await requireNextlyOnceStarted()).releases.addMember(args),
    addMembers: async args =>
      (await requireNextlyOnceStarted()).releases.addMembers(args),
    scheduleDocument: async args =>
      (await requireNextlyOnceStarted()).releases.scheduleDocument(args),
    removeMember: async args =>
      (await requireNextlyOnceStarted()).releases.removeMember(args),
    changeMemberAction: async args =>
      (await requireNextlyOnceStarted()).releases.changeMemberAction(args),
    listMembers: async args =>
      (await requireNextlyOnceStarted()).releases.listMembers(args),
    membersOf: async args =>
      (await requireNextlyOnceStarted()).releases.membersOf(args),
    schedule: async args =>
      (await requireNextlyOnceStarted()).releases.schedule(args),
    cancel: async args =>
      (await requireNextlyOnceStarted()).releases.cancel(args),
    publishNow: async args =>
      (await requireNextlyOnceStarted()).releases.publishNow(args),
    update: async args =>
      (await requireNextlyOnceStarted()).releases.update(args),
    delete: async args =>
      (await requireNextlyOnceStarted()).releases.delete(args),
  } satisfies ReleasesNamespace,

  workflows: {
    reviewState: async args =>
      (await requireNextlyOnceStarted()).workflows.reviewState(args),
    definitionOf: async args =>
      (await requireNextlyOnceStarted()).workflows.definitionOf(args),
    takeStep: async args =>
      (await requireNextlyOnceStarted()).workflows.takeStep(args),
    assign: async args =>
      (await requireNextlyOnceStarted()).workflows.assign(args),
    stepMany: async args =>
      (await requireNextlyOnceStarted()).workflows.stepMany(args),
    assignMany: async args =>
      (await requireNextlyOnceStarted()).workflows.assignMany(args),
    waiting: async args =>
      (await requireNextlyOnceStarted()).workflows.waiting(args),
    // Optional, as the namespace declares it (see `releases` above).
    list: async (args?) =>
      (await requireNextlyOnceStarted()).workflows.list(args),
    candidates: async (args?) =>
      (await requireNextlyOnceStarted()).workflows.candidates(args),
    fallbacks: async (args?) =>
      (await requireNextlyOnceStarted()).workflows.fallbacks(args),
    settings: {
      read: async args =>
        (await requireNextlyOnceStarted()).workflows.settings.read(args),
      update: async args =>
        (await requireNextlyOnceStarted()).workflows.settings.update(args),
    },
  } satisfies WorkflowsNamespace,

  users: {
    find: async (args?: FindUsersArgs) =>
      (await requireNextlyOnceStarted()).users.find(args),
    findOne: async (args?: FindOneUserArgs) =>
      (await requireNextlyOnceStarted()).users.findOne(args),
    findByID: async (args: FindUserByIDArgs) =>
      (await requireNextlyOnceStarted()).users.findByID(args),
    create: async (args: CreateUserArgs) =>
      (await requireNextlyOnceStarted()).users.create(args),
    update: async (args: UpdateUserArgs) =>
      (await requireNextlyOnceStarted()).users.update(args),
    delete: async (args: DeleteUserArgs) =>
      (await requireNextlyOnceStarted()).users.delete(args),
    listIdentities: async (args: ListUserIdentitiesArgs) =>
      (await requireNextlyOnceStarted()).users.listIdentities(args),
    unlinkIdentity: async (args: UnlinkIdentityArgs) =>
      (await requireNextlyOnceStarted()).users.unlinkIdentity(args),
  } satisfies UsersNamespace,

  media: {
    upload: async (args: UploadMediaArgs) =>
      (await requireNextlyOnceStarted()).media.upload(args),
    find: async (args?: FindMediaArgs) =>
      (await requireNextlyOnceStarted()).media.find(args),
    findByID: async (args: FindMediaByIDArgs) =>
      (await requireNextlyOnceStarted()).media.findByID(args),
    findByIDs: async (args: FindMediaByIDsArgs) =>
      (await requireNextlyOnceStarted()).media.findByIDs(args),
    /**
     * A resized copy of an image, or `null` where the image is used as it is,
     * as the instance's `media.copyOf` answers it.
     *
     * @experimental
     */
    copyOf: async (args: MediaCopyArgs) =>
      (await requireNextlyOnceStarted()).media.copyOf(args),
    /**
     * Every resized copy of an image up to a width, or `[]`, as the
     * instance's `media.copiesOf` answers it.
     *
     * @experimental
     */
    copiesOf: async (args: MediaCopiesArgs) =>
      (await requireNextlyOnceStarted()).media.copiesOf(args),
    update: async (args: UpdateMediaArgs) =>
      (await requireNextlyOnceStarted()).media.update(args),
    delete: async (args: DeleteMediaArgs) =>
      (await requireNextlyOnceStarted()).media.delete(args),
    bulkDelete: async (args: BulkDeleteMediaArgs) =>
      (await requireNextlyOnceStarted()).media.bulkDelete(args),
    folders: {
      list: async (args?: ListFoldersArgs) =>
        (await requireNextlyOnceStarted()).media.folders.list(args),
      create: async (args: CreateFolderArgs) =>
        (await requireNextlyOnceStarted()).media.folders.create(args),
    },
  },

  forms: {
    find: async (args?: FindFormsArgs) =>
      (await requireNextlyOnceStarted()).forms.find(args),
    findBySlug: async (args: FindFormBySlugArgs) =>
      (await requireNextlyOnceStarted()).forms.findBySlug(args),
    submit: async (args: SubmitFormArgs) =>
      (await requireNextlyOnceStarted()).forms.submit(args),
    submissions: async (args: FormSubmissionsArgs) =>
      (await requireNextlyOnceStarted()).forms.submissions(args),
  },

  fieldGroups: {
    find: async (args?: FindFieldGroupsArgs) =>
      (await requireNextlyOnceStarted()).fieldGroups.find(args),
    findBySlug: async (args: FindFieldGroupBySlugArgs) =>
      (await requireNextlyOnceStarted()).fieldGroups.findBySlug(args),
  },

  email: {
    send: async (args: SendEmailArgs) =>
      (await requireNextlyOnceStarted()).email.send(args),
    sendWithTemplate: async (args: SendTemplateEmailArgs) =>
      (await requireNextlyOnceStarted()).email.sendWithTemplate(args),
    queue: async (args: QueueEmailArgs) =>
      (await requireNextlyOnceStarted()).email.queue(args),
    queueWithTemplate: async (args: QueueTemplateEmailArgs) =>
      (await requireNextlyOnceStarted()).email.queueWithTemplate(args),
  },

  emailProviders: {
    find: async (args?: FindEmailProvidersArgs) =>
      (await requireNextlyOnceStarted()).emailProviders.find(args),
    findByID: async (args: FindEmailProviderByIDArgs) =>
      (await requireNextlyOnceStarted()).emailProviders.findByID(args),
    create: async (args: CreateEmailProviderArgs) =>
      (await requireNextlyOnceStarted()).emailProviders.create(args),
    update: async (args: UpdateEmailProviderArgs) =>
      (await requireNextlyOnceStarted()).emailProviders.update(args),
    delete: async (args: DeleteEmailProviderArgs) =>
      (await requireNextlyOnceStarted()).emailProviders.delete(args),
    setDefault: async (args: SetDefaultProviderArgs) =>
      (await requireNextlyOnceStarted()).emailProviders.setDefault(args),
    test: async (args: TestEmailProviderArgs) =>
      (await requireNextlyOnceStarted()).emailProviders.test(args),
  },

  emailTemplates: {
    find: async (args?: FindEmailTemplatesArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.find(args),
    findByID: async (args: FindEmailTemplateByIDArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.findByID(args),
    findBySlug: async (args: FindEmailTemplateBySlugArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.findBySlug(args),
    create: async (args: CreateEmailTemplateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.create(args),
    update: async (args: UpdateEmailTemplateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.update(args),
    delete: async (args: DeleteEmailTemplateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.delete(args),
    preview: async (args: PreviewEmailTemplateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.preview(args),
    /** @experimental */
    override: async (args: OverrideEmailTemplateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.override(args),
    /** @experimental */
    reset: async (args: ResetEmailTemplateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.reset(args),
    /** @experimental */
    compare: async (args: CompareEmailTemplateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.compare(args),
    /** @experimental */
    applyUpdate: async (args: ApplyEmailTemplateUpdateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.applyUpdate(args),
    /** @experimental */
    undoUpdate: async (args: UndoEmailTemplateUpdateArgs) =>
      (await requireNextlyOnceStarted()).emailTemplates.undoUpdate(args),
  },

  /** @experimental */
  webhooks: {
    // Optional, as the namespace declares it: `satisfies` alone would infer
    // a required parameter that merely accepts undefined.
    list: async (args?: ListWebhooksArgs) =>
      (await requireNextlyOnceStarted()).webhooks.list(args),
    get: async args => (await requireNextlyOnceStarted()).webhooks.get(args),
  } satisfies WebhooksNamespace,

  /** @experimental */
  emailDeliveries: {
    // Optional, as the namespace declares them: `satisfies` alone would
    // infer required parameters that merely accept undefined.
    activity: async (args?: FindEmailActivityArgs) =>
      (await requireNextlyOnceStarted()).emailDeliveries.activity(args),
    search: async args =>
      (await requireNextlyOnceStarted()).emailDeliveries.search(args),
    find: async (args?: FindEmailDeliveriesArgs) =>
      (await requireNextlyOnceStarted()).emailDeliveries.find(args),
    findQueued: async (args?: FindQueuedEmailsArgs) =>
      (await requireNextlyOnceStarted()).emailDeliveries.findQueued(args),
    lastSent: async (args?: EmailLastSentArgs) =>
      (await requireNextlyOnceStarted()).emailDeliveries.lastSent(args),
    overdue: async (args?: EmailOverdueArgs) =>
      (await requireNextlyOnceStarted()).emailDeliveries.overdue(args),
    findByID: async args =>
      (await requireNextlyOnceStarted()).emailDeliveries.findByID(args),
    findQueuedByID: async args =>
      (await requireNextlyOnceStarted()).emailDeliveries.findQueuedByID(args),
  } satisfies EmailDeliveriesNamespace,

  userFields: {
    find: async (args?: FindUserFieldsArgs) =>
      (await requireNextlyOnceStarted()).userFields.find(args),
    findByID: async (args: FindUserFieldByIDArgs) =>
      (await requireNextlyOnceStarted()).userFields.findByID(args),
    create: async (args: CreateUserFieldArgs) =>
      (await requireNextlyOnceStarted()).userFields.create(args),
    update: async (args: UpdateUserFieldArgs) =>
      (await requireNextlyOnceStarted()).userFields.update(args),
    delete: async (args: DeleteUserFieldArgs) =>
      (await requireNextlyOnceStarted()).userFields.delete(args),
    reorder: async (args: ReorderUserFieldsArgs) =>
      (await requireNextlyOnceStarted()).userFields.reorder(args),
  },

  roles: {
    find: async (args?: FindRolesArgs) =>
      (await requireNextlyOnceStarted()).roles.find(args),
    findByID: async (args: FindRoleByIDArgs) =>
      (await requireNextlyOnceStarted()).roles.findByID(args),
    create: async (args: CreateRoleArgs) =>
      (await requireNextlyOnceStarted()).roles.create(args),
    update: async (args: UpdateRoleArgs) =>
      (await requireNextlyOnceStarted()).roles.update(args),
    delete: async (args: DeleteRoleArgs) =>
      (await requireNextlyOnceStarted()).roles.delete(args),
    getPermissions: async (args: GetRolePermissionsArgs) =>
      (await requireNextlyOnceStarted()).roles.getPermissions(args),
    setPermissions: async (args: SetRolePermissionsArgs) =>
      (await requireNextlyOnceStarted()).roles.setPermissions(args),
  },

  permissions: {
    find: async (args?: FindPermissionsArgs) =>
      (await requireNextlyOnceStarted()).permissions.find(args),
    findByID: async (args: FindPermissionByIDArgs) =>
      (await requireNextlyOnceStarted()).permissions.findByID(args),
    create: async (args: CreatePermissionArgs) =>
      (await requireNextlyOnceStarted()).permissions.create(args),
    delete: async (args: DeletePermissionArgs) =>
      (await requireNextlyOnceStarted()).permissions.delete(args),
  },

  apiKeys: {
    list: async (args?: ListApiKeysArgs) =>
      (await requireNextlyOnceStarted()).apiKeys.list(args),
    findByID: async (args: FindApiKeyByIDArgs) =>
      (await requireNextlyOnceStarted()).apiKeys.findByID(args),
    create: async (args: CreateApiKeyArgs) =>
      (await requireNextlyOnceStarted()).apiKeys.create(args),
    update: async (args: UpdateApiKeyArgs) =>
      (await requireNextlyOnceStarted()).apiKeys.update(args),
    revoke: async (args: RevokeApiKeyArgs) =>
      (await requireNextlyOnceStarted()).apiKeys.revoke(args),
  },

  access: {
    check: async (args: CheckAccessArgs) =>
      (await requireNextlyOnceStarted()).access.check(args),
    checkApiKey: async (args: CheckApiKeyArgs) =>
      (await requireNextlyOnceStarted()).access.checkApiKey(args),
  },
};

// Both Direct API entry points answer for the pre-rename namespace: callers
// reach field groups either through an instance or through the `nextly` facade,
// and an untyped caller upgrading from `components` can arrive at either one.
installLegacyFieldGroupsNamespaceGuard(Nextly.prototype);
installLegacyFieldGroupsNamespaceGuard(nextly);
