/**
 * UserQueryService - Read operations for users
 *
 * Handles user listing, retrieval, and search operations with
 * filtering, pagination, and sorting capabilities.
 *
 * This service uses the database adapter pattern for multi-database support
 * (PostgreSQL, MySQL, SQLite). For complex queries like JOINs and relational
 * lookups, it uses direct Drizzle access via the compatibility layer until
 * the adapter is enhanced to support these features.
 *
 * When `UserConfig.fields` is configured, the service automatically LEFT JOINs
 * the `user_ext` table to include custom fields in user responses. Custom fields
 * appear as top-level properties in the response (transparent to consumers).
 *
 * @example
 * ```typescript
 * const queryService = new UserQueryService(adapter, logger);
 *
 * const users = await queryService.listUsers({ page: 1, limit: 10 });
 * const user = await queryService.getUserById('user-id');
 * ```
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { caseInsensitiveContains } from "@nextlyhq/adapter-drizzle/text-match";
import type { SQL, Table } from "drizzle-orm";
import {
  and,
  eq,
  ne,
  or,
  asc,
  desc,
  count,
  inArray,
  is,
  Column,
} from "drizzle-orm";

import { GetUserByIdSchema } from "@nextly/schemas/_zod/user";
import { EmailSchema } from "@nextly/schemas/_zod/validation";
import type { MinimalUser } from "@nextly/types/auth";
import { clampLimit } from "@nextly/types/pagination";

import { toDbError } from "../../../database/errors";
import { container } from "../../../di/container";
// PR 4 of unified-error-system migration: ServiceError result-shapes →
// NextlyError throws. Service methods now return the data type directly
// or throw a NextlyError on failure (no more `{ success, data, ... }`).
import { NextlyError } from "../../../errors";
import { BaseService } from "../../../services/base-service";
// Built per call, and loaded then: the container imports every core service.
import { serviceContainerFor } from "../../../services/service-container-for";
import type { Logger } from "../../../services/shared";
import type { UserConfig, UserFieldConfig } from "../../../users/config/types";

import {
  readTeamPeople,
  type TeamPeopleOptions,
  type TeamPeoplePage,
} from "./team-people";
import type { UserExtSchemaService } from "./user-ext-schema-service";

// ============================================================
// Drizzle Runtime Types
// ============================================================

/**
 * Runtime-generated Drizzle table object (e.g., from `pgTable()` / `mysqlTable()` / `sqliteTable()`).
 * The exact type depends on the dialect; property access (e.g., `table.user_id`) is needed,
 * so we use `Record<string, unknown>` with an intersection of `Table` for Drizzle API compat.
 */
type DrizzleRuntimeTable = Table & Record<string, unknown>;

/**
 * Lint-safe replacement for the unsafe built-in `Function` type used as a
 * callable property holder. The Drizzle query builder methods we access
 * (select/from/leftJoin/where/...) return chainable thenables whose static
 * types we deliberately drop. The method type returns the same chainable
 * shape so dot-chaining (e.g., `.select(...).from(...)`) keeps typing,
 * and awaits resolve to `Record<string, unknown>[]` (a row list) since
 * that is the only shape we ever consume here.
 */
interface DrizzleChain {
  [key: string]: DrizzleChainMethod;
}
type DrizzleChainMethod = (
  ...args: unknown[]
) => DrizzleChain & PromiseLike<Record<string, unknown>[]>;

// ============================================================
// Text-like field types for search matching
// ============================================================

/** Field types that should be included in text search (LIKE matching) */
const SEARCHABLE_FIELD_TYPES = new Set(["text", "textarea", "email"]);

/**
 * Options for listing users with pagination, filtering, and sorting
 */
export interface ListUsersOptions {
  // Pagination
  page?: number;
  limit?: number;
  // Search
  search?: string;
  /**
   * Custom fields the search does not match: those a read leaves out of the
   * users it returns, whose values which users match would otherwise reveal.
   */
  unsearchedFields?: ReadonlySet<string>;
  // Filters
  emailVerified?: boolean;
  hasPassword?: boolean;
  createdAtFrom?: Date;
  createdAtTo?: Date;
  // Sorting — built-in fields have autocomplete, custom field names also accepted
  sortBy?: "createdAt" | "name" | "email" | (string & {});
  sortOrder?: "asc" | "desc";
}

/**
 * Response type for paginated user lists.
 *
 * Post-migration (PR 4): no `success`/`statusCode`/`message` envelope —
 * methods throw NextlyError on failure and return data directly on success.
 */
export interface ListUsersResponse {
  data: MinimalUser[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

/**
 * Response type for single user operations.
 *
 * Post-migration (PR 4): callers receive the user directly; missing users
 * surface via thrown NextlyError(NOT_FOUND) rather than a null `data`.
 */
export type GetUserResponse = MinimalUser;

/**
 * One read of a user: the user, and whether the account has a password (false
 * unless the read was asked to look).
 */
interface UserRead {
  user: MinimalUser;
  hasPassword: boolean;
}

export class UserQueryService extends BaseService {
  private readonly userConfig?: UserConfig;
  private readonly userExtSchemaService?: UserExtSchemaService;
  private readonly _dialect: string;

  /** Last known merged field count — used to detect stale caches */
  private lastMergedFieldCount = -1;

  /** Cached runtime Drizzle table object for user_ext (regenerated when fields change) */
  private userExtTable: DrizzleRuntimeTable | null = null;

  /** Cached map of custom field names for quick lookup (regenerated when fields change) */
  private customFieldNames: Set<string> | null = null;

  /** Set to true when a user_ext query fails, disabling ext joins until fields change */
  private userExtDisabled = false;

  /**
   * Creates a new UserQueryService instance.
   *
   * @param adapter - Database adapter
   * @param logger - Logger instance
   * @param userConfig - Optional user extension configuration
   * @param userExtSchemaService - Optional schema service for generating runtime user_ext table
   */
  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    userConfig?: UserConfig,
    userExtSchemaService?: UserExtSchemaService
  ) {
    super(adapter, logger);
    this.userConfig = userConfig;
    this.userExtSchemaService = userExtSchemaService;

    // Resolve dialect for case-sensitivity handling (e.g. ILIKE on PG vs LIKE LOWER on others)
    this._dialect = adapter.getCapabilities().dialect;
  }

  // ============================================================
  // User Extension Helpers
  // ============================================================

  /**
   * Get the effective custom fields for this service.
   *
   * Prefers merged fields from `UserExtSchemaService` (code + UI sources,
   * loaded via `loadMergedFields()` at startup) and falls back to
   * `userConfig.fields` (code-only from `defineConfig()`).
   *
   * Public so a read that leaves hidden user fields out judges them by the
   * same fields this service reads and writes.
   */
  getEffectiveFields(): UserFieldConfig[] {
    if (this.userExtSchemaService?.hasMergedFields()) {
      return this.userExtSchemaService.getMergedFieldConfigs();
    }
    return this.userConfig?.fields ?? [];
  }

  /**
   * Check if custom user fields are configured (from either source).
   */
  private hasCustomFields(): boolean {
    return this.getEffectiveFields().length > 0;
  }

  /**
   * Check if cached ext data is stale (merged fields changed since last cache).
   * If stale, clear caches so they are regenerated on next access.
   */
  private ensureCachesFresh(): void {
    const currentCount = this.getEffectiveFields().length;
    if (currentCount !== this.lastMergedFieldCount) {
      this.userExtTable = null;
      this.customFieldNames = null;
      this.userExtDisabled = false;
      this.lastMergedFieldCount = currentCount;
    }
  }

  /**
   * Get or lazily create the runtime Drizzle table object for user_ext.
   * Automatically invalidated when merged fields change.
   */
  private getUserExtTable(): DrizzleRuntimeTable | null {
    this.ensureCachesFresh();
    if (this.userExtDisabled) return null;
    if (this.userExtTable) return this.userExtTable;
    if (!this.hasCustomFields() || !this.userExtSchemaService) return null;

    this.userExtTable = this.userExtSchemaService.generateRuntimeSchema(
      this.getEffectiveFields()
    );
    return this.userExtTable;
  }

  /**
   * Get the set of custom field names for quick lookup.
   * Automatically invalidated when merged fields change.
   */
  private getCustomFieldNames(): Set<string> {
    this.ensureCachesFresh();
    if (this.customFieldNames) return this.customFieldNames;

    this.customFieldNames = new Set<string>();
    for (const field of this.getEffectiveFields()) {
      if ("name" in field && field.name) {
        this.customFieldNames.add(field.name);
      }
    }
    return this.customFieldNames;
  }

  /**
   * Build the select columns object for custom fields from user_ext.
   * Maps each custom field to its Drizzle column reference.
   */
  /**
   * One user's custom fields, read in a separate query: the runtime-generated
   * table is used only as a JOIN target against the static users table, which
   * keeps column resolution reliable. A failure is logged through the service
   * logger, which masks it, and leaves the user without custom fields rather
   * than failing the read.
   */
  private async readCustomFields(
    userId: string,
    userExtTable: DrizzleRuntimeTable,
    failure: string
  ): Promise<Record<string, unknown>> {
    const { users } = this.tables;
    try {
      // Required by Drizzle ORM — runtime-generated tables need untyped
      // db access. Await of DrizzleChain resolves to row list directly.
      const extRows = await (this.db as unknown as DrizzleChain)
        .select({
          extUserId: users.id,
          ...this.buildCustomFieldSelect(userExtTable),
        })
        .from(users)
        .leftJoin(userExtTable, eq(users.id, userExtTable.user_id))
        .where(eq(users.id, userId))
        .limit(1);
      return extRows.length > 0 ? this.extractCustomFields(extRows[0]) : {};
    } catch (error) {
      // A failed query's error quotes the values it was given.
      this.logger.error(failure, { error });
      return {};
    }
  }

  private buildCustomFieldSelect(
    userExtTable: DrizzleRuntimeTable
  ): Record<string, unknown> {
    const select: Record<string, unknown> = {};
    for (const fieldName of this.getCustomFieldNames()) {
      if (userExtTable[fieldName]) {
        select[fieldName] = userExtTable[fieldName];
      }
    }
    return select;
  }

  /**
   * Build search conditions for custom text-type fields.
   * Only text, textarea, and email fields are included in LIKE search, and
   * none of `unsearched`.
   */
  private buildCustomSearchConditions(
    userExtTable: DrizzleRuntimeTable,
    searchTerm: string,
    unsearched: ReadonlySet<string> | undefined
  ): SQL[] {
    const conditions: SQL[] = [];
    const fields = this.getEffectiveFields();
    if (fields.length === 0) return conditions;

    for (const field of fields) {
      if (!("name" in field) || !field.name) continue;
      if (!SEARCHABLE_FIELD_TYPES.has(field.type)) continue;
      if (unsearched?.has(field.name) === true) continue;

      // Only a column of the table: a field the table does not carry has nothing to search.
      const column = userExtTable[field.name];
      if (is(column, Column)) {
        // The text as typed, ignoring case on every dialect, as the name and email are searched.
        conditions.push(
          caseInsensitiveContains(this.dialect, column, searchTerm)
        );
      }
    }
    return conditions;
  }

  /**
   * Resolve the order-by clause, supporting both built-in and custom field names.
   */
  private resolveOrderByClause(
    sortBy: string,
    sortOrder: "asc" | "desc",
    usersTable: Record<string, unknown>,
    userExtTable: DrizzleRuntimeTable | null
  ): unknown {
    const orderFn = sortOrder === "asc" ? asc : desc;

    // Built-in fields — cast to Column since these are known Drizzle table columns
    switch (sortBy) {
      case "name":
        return orderFn(usersTable.name as Column);
      case "email":
        return orderFn(usersTable.email as Column);
      case "createdAt":
        return orderFn(usersTable.createdAt as Column);
    }

    // Custom field sorting — check if sortBy matches a custom field name
    if (userExtTable && this.getCustomFieldNames().has(sortBy)) {
      const column = userExtTable[sortBy] as Column | undefined;
      if (column) {
        return orderFn(column);
      }
    }

    // Fallback to email
    return orderFn(usersTable.email as Column);
  }

  /**
   * Extract custom field values from a query result row and return as flat object.
   */
  private extractCustomFields(
    row: Record<string, unknown>
  ): Record<string, unknown> {
    const customFields: Record<string, unknown> = {};
    for (const fieldName of this.getCustomFieldNames()) {
      if (fieldName in row && row[fieldName] !== undefined) {
        customFields[fieldName] = row[fieldName];
      }
    }
    return customFields;
  }

  // ============================================================
  // Query Methods
  // ============================================================

  /**
   * List users with pagination, filtering, and sorting.
   *
   * @throws NextlyError on database errors (mapped via fromDatabaseError).
   */
  async listUsers(options?: ListUsersOptions): Promise<ListUsersResponse> {
    const extTable = this.getUserExtTable();
    try {
      return await this._listUsersInternal(options, extTable);
    } catch (err) {
      // If the query failed and user_ext was involved, retry without it.
      // This handles cases where user_ext table or columns don't exist yet.
      // NOTE: We do NOT set userExtDisabled=true here; that would permanently
      // suppress ext queries for transient failures or race conditions at startup.
      if (extTable) {
        try {
          return await this._listUsersInternal(options, null);
        } catch (retryErr) {
          if (NextlyError.is(retryErr)) throw retryErr;
          // Normalise raw driver errors so the kind is preserved.
          throw NextlyError.fromDatabaseError(
            toDbError(this.dialect, retryErr)
          );
        }
      }
      if (NextlyError.is(err)) throw err;
      // Normalise raw driver errors so the DB kind is preserved.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  private async _listUsersInternal(
    options: ListUsersOptions | undefined,
    userExtTable: DrizzleRuntimeTable | null
  ): Promise<ListUsersResponse> {
    const {
      page = 1,
      limit: requestedLimit = 10,
      search,
      unsearchedFields,
      emailVerified,
      hasPassword,
      sortBy = "email",
      sortOrder = "asc",
    } = options || {};

    // The dispatcher forwards whatever numeric `limit` arrived on the request, and this method is
    // also reachable directly, so nothing upstream bounds it. An unbounded page is a problem in
    // its own right, and it became a hard failure once roles were fetched with `inArray` over the
    // page's ids: one bound parameter per user, against a SQLite default
    // `SQLITE_MAX_VARIABLE_NUMBER` of 32766.
    //
    // Clamped rather than chunked, because the bound is what the API already advertises — the
    // shared helper, so this cannot drift from every other paginated list.
    const limit = clampLimit(requestedLimit);

    const { users, userRoles, roles } = this.tables;

    const hasExt = !!userExtTable;

    // When search is provided and custom fields exist, pre-query user_ext to
    // find IDs of users whose custom fields match the search term.
    // This avoids including user_ext in the main WHERE clause, which would
    // combine it with userRoles/roles JOINs and trigger Drizzle ORM runtime-table issues.
    let customFieldMatchIds: string[] = [];
    if (hasExt && search) {
      try {
        const customSearchConditions = this.buildCustomSearchConditions(
          userExtTable,
          search,
          unsearchedFields
        );
        if (customSearchConditions.length > 0) {
          // Safe pattern: FROM users LEFT JOIN user_ext WHERE (custom field conditions)
          // Required by Drizzle ORM — runtime-generated tables need untyped db access.
          // DrizzleChain await already resolves to Record<string, unknown>[],
          // so the previous explicit assertion is now redundant.
          const extMatches = await (this.db as unknown as DrizzleChain)
            .select({ id: users.id })
            .from(users)
            .leftJoin(userExtTable, eq(users.id, userExtTable.user_id))
            .where(or(...customSearchConditions));
          customFieldMatchIds = extMatches
            .map(r => String(r.id))
            .filter(Boolean);
        }
      } catch (extSearchErr) {
        // Through the service logger, which is masked: a failed query's error
        // quotes the values it was given, an address among them.
        this.logger.error(
          "[UserQueryService] Failed to search user_ext fields",
          {
            error: extSearchErr,
          }
        );
      }
    }

    // Only join user_ext in the main query when sorting by a custom field.
    // Filtering via user_ext is handled above via customFieldMatchIds (inArray).
    // This prevents combining user_ext with userRoles/roles JOINs in a single query.
    const needsExtJoinForSort =
      hasExt && !!sortBy && this.getCustomFieldNames().has(sortBy);

    // Build WHERE conditions
    const conditions = [];

    if (search) {
      // The text as typed, ignoring case on every dialect and whatever the collation, through
      // the one rule for it: SQLite's own lower() folds ASCII letters only.
      const searchConditions: (SQL | undefined)[] = [
        caseInsensitiveContains(this.dialect, users.name, search),
        caseInsensitiveContains(this.dialect, users.email, search),
      ];

      // Include users whose custom fields matched (pre-queried above)
      if (customFieldMatchIds.length > 0) {
        searchConditions.push(inArray(users.id, customFieldMatchIds));
      }

      conditions.push(or(...searchConditions));
    }

    if (emailVerified !== undefined) {
      conditions.push(
        emailVerified
          ? ne(users.emailVerified, null)
          : eq(users.emailVerified, null)
      );
    }

    if (hasPassword !== undefined) {
      conditions.push(
        hasPassword
          ? ne(users.passwordHash, null)
          : eq(users.passwordHash, null)
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    // Sorting (supports custom field names via JOIN for sort-only, not for WHERE/SELECT)
    const orderByClause = this.resolveOrderByClause(
      sortBy,
      sortOrder,
      users,
      needsExtJoinForSort ? userExtTable : null
    );

    // Pagination
    const offset = (page - 1) * limit;

    // Total count — join user_ext only when sorting by a custom field
    // (not for filtering, since that is handled via inArray above)
    // Required by Drizzle ORM — runtime-generated tables need untyped db access
    let countQuery = (this.db as unknown as DrizzleChain)
      .select({ value: count() })
      .from(users);
    if (needsExtJoinForSort && userExtTable) {
      countQuery = countQuery.leftJoin(
        userExtTable,
        eq(users.id, userExtTable.user_id)
      );
    }
    const countResult = await countQuery.where(whereClause);
    const total = Number(countResult[0]?.value ?? 0);

    // Build select columns — custom field columns are intentionally excluded
    // here; they are fetched via a dedicated query below to avoid Drizzle ORM
    // issues when a runtime-generated table is combined with multiple JOINs.
    //
    // Role columns are excluded for a different reason: this query is what LIMIT
    // and OFFSET apply to, so it must produce exactly one row per user. Joining
    // roles here would make a user with three roles consume three rows of the
    // page, so a page of `limit` returns fewer than `limit` users and OFFSET
    // advances over joined rows rather than users — which skips users entirely
    // rather than merely short-filling the page. Roles are fetched below, for
    // the users this page actually selected.
    const selectColumns: Record<string, unknown> = {
      userId: users.id,
      email: users.email,
      emailVerified: users.emailVerified,
      name: users.name,
      image: users.image,
      isActive: users.isActive,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    };

    // Required by Drizzle ORM — runtime-generated tables need untyped db access
    let query = (this.db as unknown as DrizzleChain)
      .select(selectColumns)
      .from(users);

    // `user_ext` is one row per user, so joining it cannot inflate the page the
    // way the role tables would.
    if (needsExtJoinForSort && userExtTable) {
      query = query.leftJoin(userExtTable, eq(users.id, userExtTable.user_id));
    }

    query = query
      .where(whereClause)
      .orderBy(orderByClause)
      .limit(limit)
      .offset(offset);

    const pageOfUsers: Record<string, unknown>[] = await query;

    const totalPages = Math.ceil(total / limit);

    // Group results by user to handle multiple roles per user
    const usersMap = new Map<
      string,
      {
        id: string;
        email: string;
        emailVerified: Date | null;
        name: string | null;
        image: string | null;
        isActive?: boolean;
        createdAt?: Date | null;
        updatedAt?: Date | null;
        roles: Array<{ id: string; name: string }>;
        [key: string]: unknown;
      }
    >();

    // Insertion order is the page's order, and `Map` preserves it — so the
    // result keeps whatever `orderByClause` asked for without a second sort.
    for (const row of pageOfUsers) {
      const userId = row.userId as string;
      usersMap.set(userId, {
        id: userId,
        email: row.email as string,
        emailVerified: (row.emailVerified as Date | null) ?? null,
        name: (row.name as string | null) ?? null,
        image: (row.image as string | null) ?? null,
        isActive: (row.isActive as boolean | undefined) ?? undefined,
        createdAt: (row.createdAt as Date | null | undefined) ?? undefined,
        updatedAt: (row.updatedAt as Date | null | undefined) ?? undefined,
        roles: [],
      });
    }

    // Roles for exactly the users on this page. One query rather than one per
    // user, and scoped by id rather than by re-running the filter — re-running
    // it could select a different set if a concurrent write changed a user's
    // filterable state between the two statements.
    if (usersMap.size > 0) {
      const pageUserIds = Array.from(usersMap.keys());
      const roleRows: Record<string, unknown>[] = await (
        this.db as unknown as DrizzleChain
      )
        .select({
          userId: userRoles.userId,
          roleId: roles.id,
          roleName: roles.name,
        })
        .from(userRoles)
        .innerJoin(roles, eq(userRoles.roleId, roles.id))
        .where(inArray(userRoles.userId, pageUserIds))
        // Deterministic role order per user. The previous join left it to the
        // planner, so two identical requests could differ.
        .orderBy(asc(roles.name));

      for (const row of roleRows) {
        const entry = usersMap.get(String(row.userId));
        if (!entry || !row.roleId || !row.roleName) continue;
        // Type-narrow row.roleId before stringification — avoids
        // Object#toString fallthrough on unknown driver values.
        const rawRoleId = row.roleId;
        const roleId =
          typeof rawRoleId === "string" || typeof rawRoleId === "number"
            ? String(rawRoleId)
            : "";
        entry.roles.push({ id: roleId, name: row.roleName as string });
      }
    }

    // Fetch custom fields in a separate query using the same JOIN pattern
    // that works in _getUserByIdInternal (runtime table as LEFT JOIN, not main FROM).
    // Querying the runtime-generated table as a main FROM can fail silently in
    // some Drizzle ORM + driver combinations; using it only as a JOIN target is reliable.
    if (hasExt && usersMap.size > 0) {
      try {
        const userIds = Array.from(usersMap.keys());
        const extSelectColumns: Record<string, unknown> = {
          extUserId: users.id,
          ...this.buildCustomFieldSelect(userExtTable),
        };
        // Required by Drizzle ORM — runtime-generated tables need untyped
        // db access. DrizzleChain await already resolves to
        // Record<string, unknown>[], so no trailing assertion is needed.
        const extRows = await (this.db as unknown as DrizzleChain)
          .select(extSelectColumns)
          .from(users)
          .leftJoin(userExtTable, eq(users.id, userExtTable.user_id))
          .where(inArray(users.id, userIds));

        for (const extRow of extRows) {
          const uid = String(extRow.extUserId);
          if (usersMap.has(uid)) {
            Object.assign(usersMap.get(uid)!, this.extractCustomFields(extRow));
          }
        }
      } catch (extErr) {
        // Log the error so it's visible in server logs; do not permanently
        // disable ext lookups for a transient failure.
        this.logger.error(
          "[UserQueryService] Failed to fetch user_ext fields",
          {
            error: extErr,
          }
        );
      }
    }

    const result = Array.from(usersMap.values());

    return {
      data: result as unknown as MinimalUser[],
      meta: {
        total,
        page,
        limit,
        totalPages,
      },
    };
  }

  /**
   * Get a user by ID with their roles.
   *
   * §13.8: §"User abc not found" replaced with generic NOT_FOUND because
   * user-existence info is account-enumeration-sensitive — the id stays in
   * logContext only.
   *
   * @throws NextlyError(VALIDATION_ERROR) when the userId fails Zod schema.
   * @throws NextlyError(NOT_FOUND) when the user does not exist.
   * @throws NextlyError on database errors (mapped via fromDatabaseError).
   */
  async getUserById(userId: number | string): Promise<GetUserResponse> {
    return (await this.readUserById(userId, false)).user;
  }

  /**
   * The signed-in person's own user, as `getUserById` reads it, and whether
   * the account has a password. Both come from the same single read of the
   * user: the hash's column is selected only to answer that, and only the
   * yes or no leaves this method, never the hash.
   *
   * @throws NextlyError(NOT_FOUND) when the user does not exist.
   */
  async getOwnUserById(
    userId: number | string
  ): Promise<GetUserResponse & { hasPassword: boolean }> {
    const { user, hasPassword } = await this.readUserById(userId, true);
    return { ...user, hasPassword };
  }

  /** `getUserById`'s read, with the password's presence when asked for. */
  private async readUserById(
    userId: number | string,
    readPassword: boolean
  ): Promise<UserRead> {
    // Validate input using Zod schema. §13.8: per-error messages may name the
    // field but never the value; the bad value goes to logContext.
    const validation = GetUserByIdSchema.safeParse({ userId });
    if (!validation.success) {
      throw NextlyError.validation({
        errors: validation.error.issues.map(i => ({
          path: i.path.join("."),
          code: i.code.toUpperCase(),
          message: i.message,
        })),
        logContext: { userId },
      });
    }

    const extTable = this.getUserExtTable();
    try {
      return await this._getUserByIdInternal(userId, extTable, readPassword);
    } catch (err) {
      // If the query failed and user_ext was involved, retry without it.
      // NOTE: We do NOT set userExtDisabled=true here; that would permanently
      // suppress ext queries for transient failures or race conditions at startup.
      if (extTable) {
        try {
          return await this._getUserByIdInternal(userId, null, readPassword);
        } catch (retryErr) {
          // Re-throw NextlyError unchanged (e.g. NOT_FOUND from the not-found
          // branch); only wrap raw DB errors via fromDatabaseError. Normalise
          // raw driver errors first so the DB kind is preserved.
          if (NextlyError.is(retryErr)) throw retryErr;
          throw NextlyError.fromDatabaseError(
            toDbError(this.dialect, retryErr)
          );
        }
      }
      if (NextlyError.is(err)) throw err;
      // Normalise raw driver errors so the DB kind is preserved.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  private async _getUserByIdInternal(
    userId: number | string,
    userExtTable: DrizzleRuntimeTable | null,
    readPassword: boolean
  ): Promise<UserRead> {
    const { users } = this.tables;

    // Build select columns — custom fields are intentionally excluded here;
    // they are fetched via a dedicated inner query below, avoiding Drizzle ORM
    // issues when a runtime-generated table is combined with other JOINs.
    const selectColumns: Record<string, unknown> = {
      id: users.id,
      email: users.email,
      emailVerified: users.emailVerified,
      name: users.name,
      image: users.image,
      interfaceLanguage: users.interfaceLanguage,
      isActive: users.isActive,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    };
    // Only to say whether there is one: the hash is not copied into the user.
    if (readPassword) selectColumns.passwordHash = users.passwordHash;

    // Required by Drizzle ORM — runtime-generated tables need untyped db access.
    // Await of DrizzleChain resolves to Record<string, unknown>[] already.
    const rows = await (this.db as unknown as DrizzleChain)
      .select(selectColumns)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!rows.length) {
      // §13.8 + spec note: user existence is sensitive (account
      // enumeration), so the public message stays generic and the id flows
      // only through logContext.
      throw NextlyError.notFound({
        logContext: { entity: "user", id: userId },
      });
    }

    const row = rows[0];

    // Fetch user's roles via UserRoleService
    let roles: string[] | null = null;
    try {
      const svcAdapter =
        this.adapter ?? container.get<DrizzleAdapter>("adapter");
      const services = await serviceContainerFor(svcAdapter);
      roles = await services.userRoles.listUserRoles(String(row.id));
    } catch {
      roles = null;
    }

    const userData: Record<string, unknown> = {
      id: row.id,
      email: row.email,
      emailVerified: row.emailVerified ?? null,
      name: row.name ?? null,
      image: row.image ?? null,
      // The person's own choice for the admin; null follows the browser.
      interfaceLanguage: row.interfaceLanguage ?? null,
      roles,
      isActive: row.isActive ?? undefined,
      createdAt: row.createdAt ?? undefined,
      updatedAt: row.updatedAt ?? undefined,
    };

    if (userExtTable) {
      Object.assign(
        userData,
        await this.readCustomFields(
          String(row.id),
          userExtTable,
          "[UserQueryService] Failed to fetch user_ext fields for user"
        )
      );
    }

    const hash = row.passwordHash;
    return {
      user: userData as MinimalUser,
      // A text column: set when it holds a non-empty hash.
      hasPassword: typeof hash === "string" && hash.length > 0,
    };
  }

  /**
   * Display-name projection for a set of user ids, for surfaces that show who
   * performed an action.
   *
   * Unknown ids are absent from the result rather than raising: unlike
   * `getUserById`, whose 404 exists to keep user existence unguessable, a
   * caller here already holds a record naming the id and only wants something
   * to render. A deleted user must degrade to an unattributed row.
   *
   * Columns are listed explicitly rather than selecting the row: the user
   * table carries a password hash and lockout counters that must never reach
   * a display surface.
   */
  async listUsersByIds(
    ids: string[]
  ): Promise<{ id: string; name: string | null }[]> {
    if (ids.length === 0) return [];

    const { users } = this.tables;

    // Required by Drizzle ORM — runtime-generated tables need untyped db
    // access. Await of DrizzleChain resolves to Record<string, unknown>[].
    const rows = await (this.db as unknown as DrizzleChain)
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, ids));

    return rows.map(r => ({
      id: String(r.id),
      name: typeof r.name === "string" ? r.name : null,
    }));
  }

  /**
   * The people a dashboard's Team card lists, a page of them and how many the
   * filter matched (`readTeamPeople`). It decides nothing about who may be
   * answered: the caller asks that before it reads.
   */
  async listTeamPeople(options: TeamPeopleOptions): Promise<TeamPeoplePage> {
    try {
      return await readTeamPeople(this.db, this.tables, options);
    } catch (err) {
      if (NextlyError.is(err)) throw err;
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, err));
    }
  }

  /**
   * Find a user by email address.
   *
   * Returns null when the email is not registered (callers explicitly need
   * to distinguish missing vs. found here, e.g. for the silent-success
   * password-reset flow).
   *
   * @throws NextlyError(VALIDATION_ERROR) when the email fails the Zod check.
   */
  async findByEmail(email: string): Promise<MinimalUser | null> {
    // Validate input using Zod schema. §13.8: messages name the field, not
    // the value; the bad value goes to logContext.
    const validation = EmailSchema.safeParse(email);
    if (!validation.success) {
      throw NextlyError.validation({
        errors: validation.error.issues.map(i => ({
          path: "email",
          code: i.code.toUpperCase(),
          message: i.message,
        })),
        logContext: { email },
      });
    }

    // Query the normalized value the schema produced, and — failing that —
    // the spelling the caller actually passed. Rows written before emails
    // were normalized can carry a mixed-case spelling, so a caller repeating
    // that exact spelling (the super-admin seeder looking up the configured
    // address) must still find the account; the normalized arm covers
    // everything written since. A duplicate entry is harmless — inArray is
    // an OR over the spellings.
    const normalizedEmail = validation.data;
    const lookupEmails = [normalizedEmail, email];

    const { users } = this.tables;

    // Resolve user_ext table (null if no custom fields)
    const userExtTable = this.getUserExtTable();

    // Build select columns — custom fields fetched separately below
    const selectColumns: Record<string, unknown> = {
      id: users.id,
      email: users.email,
      emailVerified: users.emailVerified,
      name: users.name,
      image: users.image,
      isActive: users.isActive,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    };

    // Required by Drizzle ORM — runtime-generated tables need untyped db access.
    // Await of DrizzleChain resolves to Record<string, unknown>[] already.
    const rows = await (this.db as unknown as DrizzleChain)
      .select(selectColumns)
      .from(users)
      .where(inArray(users.email, lookupEmails));

    if (!rows.length) return null;

    // A database upgraded from the old case-sensitive write path can hold
    // both spellings of one address, and both match the array above. The
    // caller's exact input is the account previous exact-match lookups
    // returned, so it wins over the canonical twin.
    const row = rows.find(candidate => candidate.email === email) ?? rows[0];
    const userData: Record<string, unknown> = {
      id: row.id,
      email: row.email,
      emailVerified: row.emailVerified ?? null,
      name: row.name ?? null,
      image: row.image ?? null,
      isActive: row.isActive ?? undefined,
      createdAt: row.createdAt ?? undefined,
      updatedAt: row.updatedAt ?? undefined,
    };

    // By the selected row's id, not the lookup spellings: with case twins on
    // an upgraded database the spellings match both accounts, and the fields
    // must be the selected account's own.
    if (userExtTable) {
      Object.assign(
        userData,
        await this.readCustomFields(
          String(row.id),
          userExtTable,
          "[UserQueryService] Failed to fetch user_ext fields for user by email"
        )
      );
    }

    return userData as MinimalUser;
  }
}
