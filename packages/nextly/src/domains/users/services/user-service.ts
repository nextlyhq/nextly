/**
 * UserService - Unified service for user operations
 *
 * This service provides a clean API for user management operations following
 * the new service layer architecture with:
 *
 * - Exception-based error handling using NextlyError
 * - RequestContext for user/locale context
 * - PaginatedResult for list operations
 *
 * Internally delegates to UserQueryService, UserMutationService, and
 * UserAccountService for the actual implementation.
 *
 * @example
 * ```typescript
 * import { UserService, NextlyError } from 'nextly';
 *
 * const service = new UserService(queryService, mutationService, accountService);
 *
 * // Create a user
 * const user = await service.create({
 *   email: 'user@example.com',
 *   name: 'John Doe',
 *   password: 'securePassword123',
 * }, context);
 *
 * // Authenticate
 * const authenticatedUser = await service.authenticate('user@example.com', 'password');
 *
 * // Error handling
 * try {
 *   const user = await service.findById('nonexistent', context);
 * } catch (error) {
 *   if (NextlyError.isNotFound(error)) {
 *     console.log(error.code); // 'NOT_FOUND'
 *     console.log(error.statusCode); // 404
 *   }
 * }
 * ```
 */

// PR 4 of unified-error-system migration: ServiceError → NextlyError. The
// inner services now throw NextlyError directly and return data without an
// envelope, so this façade just propagates errors and shapes the response.
import {
  assertPasswordHasherContract,
  validatePasswordStrength,
  type PasswordHasher,
} from "../../../auth/password";
import {
  passwordDigester,
  type PasswordDigester,
} from "../../../auth/password/digester";
import { actorForWrite } from "../../../auth/request-actor";
import { appPasswordDigester } from "../../../di/password-digester";
import { NextlyError } from "../../../errors";
import type {
  RequestContext,
  PaginatedResult,
  Logger,
} from "../../../services/shared";
import { consoleLogger } from "../../../services/shared";
import type { UserFieldConfig } from "../../../users/config/types";
import { auditReason } from "../../audit/audit-reasons";
import type { SecurityActor } from "../../auth/services/api-key-service";

import type { TeamPeopleOptions, TeamPeoplePage } from "./team-people";
import type { UserAccountService } from "./user-account-service";
import type {
  UserMutationService,
  UserWriteCaller,
} from "./user-mutation-service";
import type { UserQueryService, ListUsersOptions } from "./user-query-service";

// ============================================================
// Types
// ============================================================

/**
 * User returned from operations (password hash never included)
 */
export interface User {
  id: string;
  email: string;
  name: string | null;
  image?: string | null;
  emailVerified: Date | null;
  isActive?: boolean;
  roles?: string[] | null;
  createdAt?: Date;
  updatedAt?: Date;
  /** Custom fields from user_ext table — present when user extension fields are configured */
  [key: string]: unknown;
}

/**
 * Input for creating a user
 */
export interface CreateUserInput {
  email: string;
  name: string;
  password?: string;
  image?: string | null;
  roles?: string[];
  isActive?: boolean;
  /**
   * Whether this address has been established out of band. This entry point is
   * the trusted server-side one, so it vouches unless told otherwise; pass
   * `"pending"` when the address came from whoever is getting the account.
   */
  emailVerification?: "admin-vouched" | "pending";
  /** Custom field values from user_ext */
  [key: string]: unknown;
}

/**
 * Input for updating a user
 */
export interface UpdateUserInput {
  email?: string;
  name?: string;
  image?: string;
  emailVerified?: Date | null;
  isActive?: boolean;
  /** Custom field values from user_ext */
  [key: string]: unknown;
}

/**
 * Options for listing users
 */
export interface ListUsersQueryOptions {
  pagination?: {
    limit?: number;
    offset?: number;
    page?: number;
  };
  search?: string;
  /** Custom fields the search does not match; see `ListUsersOptions`. */
  unsearchedFields?: ReadonlySet<string>;
  emailVerified?: boolean;
  hasPassword?: boolean;
  /** A built-in column, or a custom user field by its name. */
  sortBy?: "createdAt" | "name" | "email" | (string & {});
  sortOrder?: "asc" | "desc";
}

/**
 * The digester contract lives in the policy module — the leaf the password
 * checks read — and is re-exported here for the import paths this service's
 * consumers already hold.
 */
export type { PasswordHasher } from "../../../auth/password/policy";

// ============================================================
// UserService
// ============================================================

/**
 * UserService - Unified service for user management
 *
 * Provides user CRUD operations, authentication, and password management with:
 *
 * - Exception-based error handling (throws NextlyError)
 * - Type-safe RequestContext
 * - PaginatedResult for list operations
 * - Logging support
 */
export class UserService {
  /** The plugin-facing view, built once on first use. */
  private pluginView?: UserService;

  /**
   * @param caller - Who this instance writes for. `"plugin"` for the instance
   *   `ctx.services.users` hands a plugin (see {@link UserService.forPlugins}),
   *   `"app"` otherwise.
   */
  constructor(
    private readonly queryService: UserQueryService,
    private readonly mutationService: UserMutationService,
    private readonly accountService: UserAccountService,
    private readonly passwordHasher?: PasswordHasher,
    private readonly logger: Logger = consoleLogger,
    private readonly caller: UserWriteCaller = "app"
  ) {
    // The configured digester must declare its reach contract before anything
    // consults it.
    if (passwordHasher) assertPasswordHasherContract(passwordHasher);
  }

  /**
   * The digester this service hashes and checks passwords with: the hasher
   * it was given (the app's `passwordHasher`, as registration passes it), or
   * the app's own, core's bcrypt where the app configures none.
   */
  private get passwordDigester(): PasswordDigester {
    return this.passwordHasher
      ? passwordDigester(this.passwordHasher)
      : appPasswordDigester();
  }

  /**
   * @internal The same service as plugins receive it in `ctx.services.users`.
   *
   * Its writes are made for a plugin, which may create and update accounts
   * but not decide who administers the site: it refuses to create an
   * install's first account (core makes that one super-admin), to give a
   * role that reaches `super-admin`, and to change the password, email,
   * activation, verification or roles of an account that reaches it, or
   * delete one, with `NextlyError` code `FORBIDDEN`.
   * Every other method behaves as on the instance core holds, which the
   * admin, the Direct API and setup keep using unchanged.
   */
  forPlugins(): UserService {
    if (this.caller === "plugin") return this;
    this.pluginView ??= new UserService(
      this.queryService,
      this.mutationService,
      this.accountService,
      this.passwordHasher,
      this.logger,
      "plugin"
    );
    return this.pluginView;
  }

  // ============================================================
  // User CRUD Operations
  // ============================================================

  /**
   * Create a new user
   *
   * @param input - User creation data
   * @param context - Request context with user info
   * @returns Created user (without password hash)
   * @throws NextlyError if creation fails (e.g., duplicate email)
   *
   * @example
   * ```typescript
   * const user = await service.create({
   *   email: 'user@example.com',
   *   name: 'John Doe',
   *   password: 'securePassword123',
   * }, context);
   * ```
   */
  async create(input: CreateUserInput, context: RequestContext): Promise<User> {
    this.logger.debug("Creating user", {
      email: input.email,
      userId: context.user?.id,
    });

    // Extract known fields, pass rest as custom field values. `emailVerification`
    // is named here rather than left to the rest, or it would be offered to
    // user_ext as though it were a custom field.
    const {
      email,
      name,
      password,
      image,
      roles,
      isActive,
      emailVerification,
      ...customFields
    } = input;
    // mutationService.createLocalUser now returns the created user directly
    // and throws NextlyError on validation/duplicate/DB failures. The façade
    // just logs around the call and lets the error propagate to callers.
    try {
      const created = await this.mutationService.createLocalUser(
        {
          email,
          name,
          password: password ?? null,
          image,
          roles,
          isActive,
          // This entry point is the host app's own server-side code, which is
          // in the same position as an admin typing the details: it has
          // whatever established the address. A caller creating an account
          // from a self-supplied address passes "pending".
          emailVerification: emailVerification ?? "admin-vouched",
          ...customFields,
        },
        // Attribute the write to the authenticated caller so the emitted
        // `user.created` event records who created the account; falls back to
        // `system` only for a genuinely uninitiated write.
        actorForWrite(undefined, context.user),
        this.caller
      );

      this.logger.info("User created", {
        email: input.email,
        userId: created.id,
      });

      return this.mapToUser(created);
    } catch (err) {
      this.logger.warn("User creation failed", {
        email: input.email,
        code: NextlyError.is(err) ? err.code : "UNKNOWN",
      });
      throw err;
    }
  }

  /**
   * Find a user by ID.
   *
   * @param userId - User ID
   * @param context - Request context
   * @returns User data
   * @throws NextlyError(NOT_FOUND) if user doesn't exist
   */
  async findById(userId: string, _context: RequestContext): Promise<User> {
    this.logger.debug("Finding user by ID", { userId });

    // queryService.getUserById now throws NextlyError(NOT_FOUND) directly;
    // the §13.8-compliant logContext is set there. Just propagate.
    const user = await this.queryService.getUserById(userId);
    return this.mapToUser(user);
  }

  /**
   * @internal The custom user fields in effect, code-defined and
   * admin-defined merged, as the reads and writes use them. A read that
   * leaves hidden user fields out (`showHiddenFields: false`) derives their
   * paths from these.
   */
  customFieldConfigs(): readonly UserFieldConfig[] {
    return this.queryService.getEffectiveFields();
  }

  /**
   * Display names for a set of user ids, for surfaces that attribute an action
   * to a person.
   *
   * Takes no RequestContext because it exposes nothing beyond a name the
   * caller is already entitled to see alongside the record naming the id, and
   * unknown ids are simply omitted rather than raising.
   *
   * @param ids - User IDs to resolve
   * @returns One entry per id that still exists
   */
  async listUsersByIds(
    ids: string[]
  ): Promise<{ id: string; name: string | null }[]> {
    return this.queryService.listUsersByIds(ids);
  }

  /**
   * The people a dashboard's Team card lists: name, email, the role they hold
   * now and when they were last active, most recently active first, and how
   * many the filter matched. The caller decides who may be answered.
   */
  async listTeamPeople(options: TeamPeopleOptions): Promise<TeamPeoplePage> {
    return this.queryService.listTeamPeople(options);
  }

  /**
   * Find a user by email address
   *
   * @param email - Email address
   * @param context - Request context
   * @returns User data or null if not found
   */
  async findByEmail(
    email: string,
    _context: RequestContext
  ): Promise<User | null> {
    this.logger.debug("Finding user by email", { email });

    const user = await this.queryService.findByEmail(email);

    if (!user) {
      return null;
    }

    return this.mapToUser(user);
  }

  /**
   * List users with pagination and filtering
   *
   * @param options - Query options (pagination, search, filters)
   * @param context - Request context
   * @returns Paginated list of users
   */
  async listUsers(
    options: ListUsersQueryOptions = {},
    _context: RequestContext
  ): Promise<PaginatedResult<User>> {
    // Not the options themselves: they carry the request, whose headers hold
    // the caller's credentials.
    this.logger.debug("Listing users");

    const limit = options.pagination?.limit ?? 10;
    const page = options.pagination?.page ?? 1;

    const queryOptions: ListUsersOptions = {
      page,
      limit,
      search: options.search,
      unsearchedFields: options.unsearchedFields,
      emailVerified: options.emailVerified,
      hasPassword: options.hasPassword,
      sortBy: options.sortBy,
      sortOrder: options.sortOrder,
    };

    // queryService.listUsers throws NextlyError on DB failures and returns
    // `{ data, meta }` directly. We propagate errors and shape the
    // PaginatedResult below.
    const result = await this.queryService.listUsers(queryOptions);

    const users = result.data.map(u => this.mapToUser(u));
    const total = result.meta.total;

    // The EFFECTIVE page size, read back from the query rather than from what was asked for.
    // `listUsers` bounds the limit it will honour, so recomputing the offset from the request
    // would describe a different page than the one returned — a page-2 request for 1000 users
    // would report a 1000-item page while the rows came from offset 500.
    const effectiveLimit = result.meta.limit;
    const offset = (page - 1) * effectiveLimit;

    return {
      data: users,
      pagination: {
        total,
        limit: effectiveLimit,
        offset,
        hasMore: offset + users.length < total,
      },
    };
  }

  /**
   * Update a user
   *
   * @param userId - User ID to update
   * @param input - Update data
   * @param context - Request context
   * @param by - Who is making the update, for the security rows of the
   *   roles it gives or takes; when omitted, the context's user
   * @returns Updated user
   * @throws NextlyError if update fails
   */
  async update(
    userId: string,
    input: UpdateUserInput,
    context: RequestContext,
    by?: SecurityActor
  ): Promise<User> {
    this.logger.debug("Updating user", { userId, input });

    // Extract known fields, pass rest as custom field values
    const { email, name, image, emailVerified, isActive, ...customFields } =
      input;
    try {
      const updated = await this.mutationService.updateUser(
        userId,
        {
          email,
          name,
          image,
          emailVerified,
          isActive,
          ...customFields,
        },
        this.caller,
        // Who is making the update, named by the security rows of any role
        // it gives or takes: as given, else the context's user; none for
        // trusted server code.
        by ??
          (context.user?.id
            ? {
                userId: context.user.id,
                actor: actorForWrite(undefined, context.user),
              }
            : undefined)
      );

      this.logger.info("User updated", { userId });
      return this.mapToUser(updated);
    } catch (err) {
      this.logger.warn("User update failed", {
        userId,
        code: NextlyError.is(err) ? err.code : "UNKNOWN",
      });
      throw err;
    }
  }

  /**
   * Delete a user
   *
   * @param userId - User ID to delete
   * @param context - Request context
   * @param by - Who the deletion's security row names; omitted, the
   *   context's user
   * @throws NextlyError if deletion fails
   */
  async delete(
    userId: string,
    context: RequestContext,
    by?: SecurityActor
  ): Promise<void> {
    this.logger.debug("Deleting user", { userId });

    // mutationService.deleteUser now returns void and throws NextlyError on
    // not-found / DB errors. The authenticated caller is threaded through so the
    // emitted `user.deleted` event records who removed the account.
    await this.mutationService.deleteUser(
      userId,
      actorForWrite(undefined, context.user),
      this.caller,
      by
    );
    this.logger.info("User deleted", { userId });
  }

  // ============================================================
  // Authentication Operations
  // ============================================================

  /**
   * Authenticate a user with email and password
   *
   * Verifies credentials only - does NOT create a session.
   * Use the returned user to create a session via your auth system.
   *
   * §13.8: every failure path uses the same generic
   * `NextlyError.invalidCredentials()` so an attacker cannot distinguish
   * "no such user" from "wrong password" — the email goes only to logContext.
   *
   * @param email - User email
   * @param password - User password
   * @returns Authenticated user (without password hash)
   * @throws NextlyError(AUTH_INVALID_CREDENTIALS) if authentication fails.
   *
   * @example
   * ```typescript
   * try {
   *   const user = await service.authenticate('user@example.com', 'password');
   *   // Create session with your auth system
   *   await createSession(user.id);
   * } catch (error) {
   *   if (NextlyError.isCode(error, 'AUTH_INVALID_CREDENTIALS')) {
   *     return { error: 'Invalid email or password' };
   *   }
   * }
   * ```
   */
  async authenticate(email: string, password: string): Promise<User> {
    this.logger.debug("Authenticating user", { email });

    // Get user with password hash via account service
    const passwordHash = await this.getPasswordHashByEmail(email);

    // Verify password, with the app's digester. With no stored hash (no such
    // user, or one without a password) a decoy comparison runs instead, so the
    // refusal takes as long as a wrong password does.
    const digester = this.passwordDigester;
    const verdict = passwordHash
      ? await digester.verify(password, passwordHash)
      : await digester.decoy(password).then(() => ({ ok: false as const }));

    if (!passwordHash) {
      this.logger.warn(
        "Authentication failed - user not found or no password",
        {
          email,
        }
      );
      throw NextlyError.invalidCredentials({
        logContext: { email, reason: "user-not-found-or-no-password" },
      });
    }

    if (!verdict.ok) {
      this.logger.warn("Authentication failed - invalid password", { email });
      throw NextlyError.invalidCredentials({
        logContext: { email, reason: "wrong-password" },
      });
    }

    // Get full user data
    const user = await this.queryService.findByEmail(email);

    if (!user) {
      throw NextlyError.invalidCredentials({
        logContext: { email, reason: "user-disappeared-after-verify" },
      });
    }

    // A bcrypt value core stored before the app configured its hasher is
    // stored again with the hasher, now that the password is proven: only
    // while it is still the value checked, and only the hash, so the sessions
    // it signed stand.
    if (verdict.rehash) {
      await this.accountService.storeRehashedPassword(
        String(user.id),
        passwordHash,
        await digester.hash(password)
      );
    }

    this.logger.info("User authenticated", { userId: user.id, email });

    return this.mapToUser(user);
  }

  // ============================================================
  // Password Operations
  // ============================================================

  /**
   * Change a user's password
   *
   * @param userId - User ID
   * @param currentPassword - Current password for verification
   * @param newPassword - New password to set
   * @throws NextlyError if password change fails
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string
  ): Promise<void> {
    this.logger.debug("Changing password", { userId });

    // Verify current password. §13.8 + spec note: user existence + the
    // "has-password" bit are sensitive, so the public message stays generic
    // ("Not found.") with the user id captured only in logContext.
    const currentHash =
      await this.accountService.getUserPasswordHashById(userId);

    if (!currentHash) {
      throw NextlyError.notFound({
        logContext: { entity: "user", id: userId, reason: "no-password-set" },
      });
    }

    const isValid = (
      await this.passwordDigester.verify(currentPassword, currentHash)
    ).ok;

    if (!isValid) {
      throw NextlyError.invalidCredentials({
        logContext: {
          userId,
          reason: auditReason("current-password-mismatch"),
        },
      });
    }

    // R-5: the rule binds whenever a password is set, a change included. The
    // digester in hand answers the reach too — a custom digester's own
    // contract, not the default 72 bytes.
    const passwordStrength = validatePasswordStrength(newPassword, {
      hasher: this.passwordDigester.hasher,
    });
    if (!passwordStrength.ok) {
      throw NextlyError.validation({
        errors: passwordStrength.errors.map(message => ({
          path: "newPassword",
          code: "WEAK_PASSWORD",
          message,
        })),
      });
    }

    // The user's own-password write the auth service makes too: refused for
    // a deactivated account in the same statement, and ending every session
    // the account holds. The administrator's write would set a password on a
    // deactivated account, for a later reactivation to switch on.
    const newHash = await this.passwordDigester.hash(newPassword);
    if (!(await this.accountService.changeOwnPasswordHash(userId, newHash))) {
      throw NextlyError.invalidCredentials({
        logContext: { userId, reason: auditReason("inactive") },
      });
    }

    this.logger.info("Password changed", { userId });
  }

  /**
   * Check if a user has a password set
   *
   * @param userId - User ID
   * @returns True if user has a password
   */
  async hasPassword(userId: string): Promise<boolean> {
    return this.accountService.hasPassword(userId);
  }

  // ============================================================
  // Profile Operations
  // ============================================================

  /**
   * Update the current user's profile (name and image only)
   *
   * Use this for self-service profile updates where users can only
   * change their own name and image.
   *
   * @param userId - User ID
   * @param changes - Profile changes (name, image)
   * @param context - Request context
   * @returns Updated user
   */
  async updateProfile(
    userId: string,
    changes: {
      name?: string;
      image?: string;
      interfaceLanguage?: string | null;
    },
    _context: RequestContext
  ): Promise<User> {
    this.logger.debug("Updating user profile", { userId, changes });

    // accountService.updateCurrentUser now returns the updated user directly
    // and throws NextlyError on not-found / duplicate / DB errors.
    const updated = await this.accountService.updateCurrentUser(
      userId,
      changes
    );
    this.logger.info("User profile updated", { userId });
    return this.mapToUser(updated);
  }

  // ============================================================
  // Private Helpers
  // ============================================================

  /**
   * Get password hash by email (for authentication)
   */
  private async getPasswordHashByEmail(email: string): Promise<string | null> {
    // Find user first to get ID
    const user = await this.queryService.findByEmail(email);
    if (!user) {
      return null;
    }

    return this.accountService.getUserPasswordHashById(user.id);
  }

  /**
   * Map legacy user data to User type
   * Converts id to string since legacy services may return number | string
   */
  private mapToUser(data: {
    id: string | number;
    email: string;
    name?: string | null;
    image?: string | null;
    emailVerified?: Date | string | null;
    isActive?: boolean | null;
    roles?: string[] | null;
    createdAt?: Date | string | null;
    updatedAt?: Date | string | null;
    [key: string]: unknown;
  }): User {
    // Extract known fields explicitly, then spread the rest as custom fields
    const {
      id,
      email,
      name,
      image,
      emailVerified,
      isActive,
      roles,
      createdAt,
      updatedAt,
      passwordHash: _passwordHash, // always strip — never expose hashes
      ...customFields
    } = data;

    return {
      ...customFields,
      id: String(id),
      email,
      name: name ?? null,
      image,
      emailVerified: emailVerified
        ? emailVerified instanceof Date
          ? emailVerified
          : new Date(emailVerified)
        : null,
      isActive: isActive ?? undefined,
      roles,
      createdAt: createdAt
        ? createdAt instanceof Date
          ? createdAt
          : new Date(createdAt)
        : undefined,
      updatedAt: updatedAt
        ? updatedAt instanceof Date
          ? updatedAt
          : new Date(updatedAt)
        : undefined,
    };
  }

  // mapLegacyErrorToServiceError removed in PR 4 — inner services now throw
  // NextlyError directly so the façade no longer needs to translate
  // {success, statusCode, message} envelopes.
}
