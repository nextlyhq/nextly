import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { BaseService } from "../../../services/base-service";
import type { Logger } from "../../../services/shared";

import type { BuiltInRole } from "./public-role";
import {
  type CreateRoleOptions,
  RoleMutationService,
} from "./role/role-mutation-service";
import { RoleQueryService } from "./role/role-query-service";
import type { RoleChangeBy } from "./role-change-rows";

/**
 * RoleService handles all role CRUD operations.
 *
 * This is a facade that delegates to specialized services:
 * - RoleQueryService: Read operations (list, get, find)
 * - RoleMutationService: Write operations (create, update, delete)
 *
 * The facade maintains backward compatibility with existing code
 * that uses RoleService directly.
 *
 * Responsibilities:
 * - List roles with pagination and filtering
 * - Create, read, update, delete roles
 * - Ensure system roles exist (e.g., super-admin)
 * - Validate role uniqueness (name, slug)
 *
 * @example
 * ```typescript
 * const roleService = new RoleService(adapter, logger);
 * const result = await roleService.listRoles({ page: 1, limit: 10 });
 * ```
 */
export class RoleService extends BaseService {
  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);
  }

  private _queryService?: RoleQueryService;
  private _mutationService?: RoleMutationService;

  private get queryService(): RoleQueryService {
    if (!this._queryService) {
      this._queryService = new RoleQueryService(this.adapter, this.logger);
    }
    return this._queryService;
  }

  private get mutationService(): RoleMutationService {
    if (!this._mutationService) {
      this._mutationService = new RoleMutationService(
        this.adapter,
        this.logger
      );
    }
    return this._mutationService;
  }

  /**
   * Get the underlying query service for direct access.
   */
  getQueryService(): RoleQueryService {
    return this.queryService;
  }

  /**
   * Get the underlying mutation service for direct access.
   */
  getMutationService(): RoleMutationService {
    return this.mutationService;
  }

  // PR 4 note: facade methods now return data directly and throw NextlyError
  // on failure, mirroring the underlying service signatures.

  /**
   * List all roles with pagination, search, and filtering.
   * Typed as the query service's own list, which it hands back unchanged:
   * one definition of what a listed role carries.
   *
   * @param options - Pagination, search, filter, and sort options
   * @returns Paginated list of roles with metadata
   * @throws NextlyError on DB errors.
   */
  listRoles(
    options?: Parameters<RoleQueryService["listRoles"]>[0]
  ): ReturnType<RoleQueryService["listRoles"]> {
    return this.queryService.listRoles(options);
  }

  /**
   * Get a single role by ID.
   *
   * @param roleId - The role ID to fetch
   * @returns Role data
   * @throws NextlyError(NOT_FOUND) when no role has this id.
   * @throws NextlyError(VALIDATION_ERROR) on a malformed roleId.
   */
  getRoleById(roleId: string): Promise<{
    id: string;
    name: string;
    slug: string;
    description: string | null;
    level: number;
    isSystem: boolean;
    /** Whether it may be given to someone or inherited. */
    assignable: boolean;
    /** Which built-in role it is, if one. */
    builtIn?: BuiltInRole;
  }> {
    return this.queryService.getRoleById(roleId);
  }

  /**
   * Find role by name.
   *
   * @param name - The role name to search for
   * @returns Role ID or null if not found
   */
  getRoleByName(name: string): Promise<{ id: string } | null> {
    return this.queryService.getRoleByName(name);
  }

  /**
   * Find role ID by slug.
   *
   * @param slug - The role slug to search for
   * @returns Role ID or null if not found
   */
  findRoleIdBySlug(slug: string): Promise<{ id: string } | null> {
    return this.queryService.findRoleIdBySlug(slug);
  }

  /**
   * Find the roles carrying any of the given slugs, in one read
   * (`RoleQueryService.findRoleIdsBySlugs`).
   *
   * @param slugs - The role slugs to search for
   * @returns The id and slug of every role carrying one of them
   */
  findRoleIdsBySlugs(
    slugs: readonly string[]
  ): Promise<Array<{ id: string; slug: string }>> {
    return this.queryService.findRoleIdsBySlugs(slugs);
  }

  /**
   * Ensure super admin role exists (idempotent).
   *
   * @returns Role ID and whether it was newly created
   */
  ensureSuperAdminRole(): Promise<{ id: string; created: boolean }> {
    return this.mutationService.ensureSuperAdminRole();
  }

  /**
   * Ensure a system role exists with this slug on `tx`, a transaction the
   * caller holds, created holding nothing where it is missing
   * (`RoleMutationService.ensureSystemRoleOn`).
   *
   * @returns Role ID and whether it was newly created
   */
  ensureSystemRoleOn(
    tx: TransactionContext,
    role: { name: string; slug: string; description: string; level: number }
  ): Promise<{ id: string; created: boolean }> {
    // Typed by its class, which the getter returns.
    const mutations: RoleMutationService = this.mutationService;
    return mutations.ensureSystemRoleOn(tx, role);
  }

  /**
   * Create a new role with permissions and child roles.
   *
   * @param input - Role data including permissions and child roles
   * @returns Created role data
   * @throws NextlyError(VALIDATION_ERROR) on missing/invalid permission or
   *   child-role inputs.
   * @throws NextlyError(DUPLICATE) when name/slug collide with an existing role.
   */
  createRole(
    input: {
      name: string;
      slug: string;
      description?: string;
      level?: number;
      isSystem?: boolean;
      permissionIds: string[];
      childRoleIds?: string[];
    },
    options?: CreateRoleOptions
  ): Promise<{
    id: string;
    name: string;
    slug: string;
    description: string | null;
    level: number;
    isSystem: boolean;
    permissionIds: string[];
    childRoleIds: string[];
  }> {
    return this.mutationService.createRole(input, options);
  }

  /**
   * Update an existing role.
   *
   * @param roleId - The role ID to update
   * @param changes - Fields to update
   * @param by - Who is changing it, named by its security rows
   *   (`role-change-rows`)
   * @throws NextlyError(NOT_FOUND) if no role has this id.
   * @throws NextlyError(FORBIDDEN) if the role is a system role.
   */
  updateRole(
    roleId: string,
    changes: {
      name?: string;
      slug?: string;
      description?: string;
      level?: number;
      permissionIds?: string[];
      childRoleIds?: string[];
    },
    by?: RoleChangeBy
  ): Promise<void> {
    return this.mutationService.updateRole(roleId, changes, by);
  }

  /**
   * Delete a role and cascade delete related data.
   *
   * @param roleId - The role ID to delete
   * @param by - Who is deleting it, named by its security row
   *   (`role-change-rows`)
   * @throws NextlyError(NOT_FOUND) if no role has this id.
   * @throws NextlyError(FORBIDDEN) if the role is a system role.
   */
  deleteRole(roleId: string, by?: RoleChangeBy): Promise<void> {
    return this.mutationService.deleteRole(roleId, by);
  }
}
