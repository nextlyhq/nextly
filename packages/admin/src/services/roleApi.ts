import type { ListResponse, TableParams } from "@nextlyhq/ui";

import { normalizePermissions } from "@admin/lib/permissions/normalize";

import { buildQuery as buildQueryUtil } from "../lib/api/buildQuery";
import { fetcher } from "../lib/api/fetcher";
import type {
  ActionResponse,
  MutationResponse,
} from "../lib/api/response-types";
import type {
  ApiRole,
  Role,
  ApiRoleCreatePayload,
  ApiRoleUpdatePayload,
} from "../types/entities";
import type { ApiRoleWithRelations } from "../types/role";

// The role-permissions sub-resource is a non-CRUD read. The dispatcher
// emits `respondData({ permissions })` (named field per spec §5.1
// rule 3 so the shape can grow without breaking the contract), so the
// wire body is `{ permissions: [...] }`, not a bare array.
const fetchRolePermissionIds = async (roleId: string): Promise<string[]> => {
  const result = await fetcher<{
    permissions: Array<{
      id: string;
      action: string;
      resource: string;
    }>;
  }>(`/roles/${roleId}/permissions`, {}, true);

  const permissions = result.permissions ?? [];
  return normalizePermissions(permissions.map(permission => permission.id));
};

// Transform API role to our Role interface
const transformRole = (
  apiRole: ApiRole & {
    permissionIds?: unknown;
    permissions?: unknown;
  }
): Role => ({
  id: apiRole.id,
  roleName: apiRole.name,
  name: apiRole.name,
  slug: apiRole.slug,
  subtitle: apiRole.isSystem ? "System role" : "Custom role",
  // The stored value, empty when the role has none: the role form edits this
  // and saves it back, so a stand-in label here would be saved as the
  // description. Where a list shows one, it supplies its own label.
  description: apiRole.description ?? "",
  type: apiRole.isSystem ? "System" : "Custom",
  assignable: apiRole.assignable !== false,
  ...(apiRole.builtIn ? { builtIn: apiRole.builtIn } : {}),
  permissions: normalizePermissions(
    apiRole.permissionIds ?? (apiRole as { permissions?: unknown }).permissions
  ),
});

// Build query string for pagination and search using shared utility
const buildQuery = (params: TableParams): string => {
  return buildQueryUtil(params, {
    fieldMapping: {
      roleName: "name",
      name: "name",
    },
    validSortFields: ["name", "level"],
    includeFilters: true,
    includePopulate: true,
  });
};

/**
 * Fetch paginated list of roles. Passes canonical ListResponse
 * through, applying transformRole over `items`.
 */
export const fetchRoles = async (
  params: TableParams
): Promise<ListResponse<Role>> => {
  const query = buildQuery(params);
  const url = `/roles${query ? `?${query}&includePermissions=true` : ""}`;

  const result = await fetcher<ListResponse<ApiRole>>(url, {}, true);

  return {
    items: result.items.map(transformRole),
    meta: result.meta,
  };
};

/**
 * Update a role's metadata. Caller expects void; we discard the
 * server's MutationResponse body.
 */
export const updateRole = async (
  roleId: string,
  updates: Partial<Role> & { childRoleIds?: string[] }
): Promise<void> => {
  const apiUpdates: ApiRoleUpdatePayload = {};
  if (updates.roleName !== undefined) apiUpdates.name = updates.roleName;
  if (updates.type !== undefined)
    apiUpdates.isSystem = updates.type === "System";
  if (updates.description !== undefined)
    apiUpdates.description = updates.description;
  if (updates.slug !== undefined) apiUpdates.slug = updates.slug;
  // Pass through child role inheritance if provided
  if (updates.childRoleIds) {
    apiUpdates.childRoleIds = updates.childRoleIds;
  }

  await fetcher<MutationResponse<ApiRole>>(
    `/roles/${roleId}`,
    {
      method: "PATCH",
      body: JSON.stringify(apiUpdates),
    },
    true
  );
};

/**
 * Delete a role. Caller expects void; we discard the response body.
 */
export const deleteRole = async (roleId: string): Promise<void> => {
  await fetcher<MutationResponse<ApiRole>>(
    `/roles/${roleId}`,
    {
      method: "DELETE",
    },
    true
  );
};

/**
 * Get a role by ID. `/roles/:id` returns the bare role doc and
 * `/roles/:id/permissions` returns a bare list — both are typed
 * directly without an envelope wrapper.
 */
export const getRoleById = async (roleId: string): Promise<Role> => {
  const [apiRole, permissionIds] = await Promise.all([
    fetcher<ApiRoleWithRelations>(`/roles/${roleId}`, {}, true),
    fetchRolePermissionIds(roleId),
  ]);

  return transformRole({
    ...(apiRole as ApiRole),
    permissionIds,
  });
};

/**
 * Fetch role once and also provide extracted childRoleIds to avoid extra
 * requests.
 *
 * `/roles/:id` returns the bare role doc via respondDoc.
 * `/roles/:id/parents` returns `{ roles: string[] }` via respondData
 * (named field per spec §5.1 rule 3 so the shape can grow).
 */
export const getRoleDetails = async (
  roleId: string
): Promise<{
  role: Role;
  childRoleIds: string[];
  childRolePermissionsMap?: Record<string, string[]>;
}> => {
  const [apiRole, permissionIds, parentRoleIds] = await Promise.all([
    fetcher<ApiRoleWithRelations>(`/roles/${roleId}`, {}, true),
    fetchRolePermissionIds(roleId),
    fetcher<{ roles: string[] }>(`/roles/${roleId}/parents`, {}, true).then(
      result => result.roles ?? []
    ),
  ]);

  let childRolePermissionsMap: Record<string, string[]> | undefined;
  if (parentRoleIds.length > 0) {
    const parentRoles = await Promise.all(
      parentRoleIds.map(async parentRoleId => {
        const parentRole = await getRoleById(parentRoleId);
        return [
          parentRoleId,
          normalizePermissions(parentRole.permissions),
        ] as const;
      })
    );

    childRolePermissionsMap = Object.fromEntries(parentRoles);
  }

  return {
    role: transformRole({
      ...(apiRole as ApiRole),
      permissionIds,
    }),
    childRoleIds: parentRoleIds,
    childRolePermissionsMap,
  };
};

/**
 * Update role permissions by diffing current vs next permission ID
 * arrays. Caller expects void; we discard the ActionResponse body.
 */
export const updateRolePermissions = async (
  roleId: string,
  currentPermissionIds: string[],
  nextPermissionIds: string[]
): Promise<void> => {
  void currentPermissionIds;

  await fetcher<ActionResponse>(
    `/roles/${roleId}/permissions`,
    {
      method: "PATCH",
      body: JSON.stringify({
        permissionIds: normalizePermissions(nextPermissionIds),
      }),
    },
    true
  );
};

/**
 * Create a new role. Returns `{ id }` to match the projection callers
 * expect; the server's MutationResponse body is otherwise ignored.
 */
export const createRole = async (
  roleData: Partial<Role> & { childRoleIds?: string[] }
): Promise<{ id: string }> => {
  const apiData: ApiRoleCreatePayload = {
    name: roleData.roleName || "",
    level: 0,
    isSystem: Boolean(roleData.type === "System"),
    description: roleData.description || "",
    permissionIds: Array.isArray(roleData.permissions)
      ? roleData.permissions
      : [],
    slug: roleData.slug,
    childRoleIds: Array.isArray(roleData.childRoleIds)
      ? roleData.childRoleIds
      : [],
  };

  const result = await fetcher<MutationResponse<{ id: string }>>(
    `/roles`,
    {
      method: "POST",
      body: JSON.stringify(apiData),
    },
    true
  );

  return { id: result.item.id };
};

/**
 * Stats projection over the roles list.
 */
export const getStats = async (): Promise<{
  totalRoles: number;
  systemRoles: number;
  customRoles: number;
}> => {
  try {
    const result = await fetcher<ListResponse<ApiRole>>(`/roles`, {}, true);

    const roles = result.items;
    return {
      totalRoles: roles.length,
      systemRoles: roles.filter((r: ApiRole) => r.isSystem).length,
      customRoles: roles.filter((r: ApiRole) => !r.isSystem).length,
    };
  } catch (error) {
    // Log error but return zeros instead of throwing to prevent UI crashes
    // React Query will cache this result, so components should handle zero state
    console.error("Failed to fetch role statistics:", error);
    return {
      totalRoles: 0,
      systemRoles: 0,
      customRoles: 0,
    };
  }
};

/** The type of {@link roleApi}. */
type RoleApiType = {
  fetchRoles: typeof fetchRoles;
  createRole: typeof createRole;
  updateRole: typeof updateRole;
  deleteRole: typeof deleteRole;
  getRoleById: typeof getRoleById;
  getRoleDetails: typeof getRoleDetails;
  getStats: typeof getStats;
  updateRolePermissions: typeof updateRolePermissions;
};

// Export all functions
export const roleApi: RoleApiType = {
  fetchRoles,
  createRole,
  updateRole,
  deleteRole,
  getRoleById,
  getRoleDetails,
  getStats,
  updateRolePermissions,
};
