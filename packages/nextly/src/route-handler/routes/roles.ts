/**
 * The routes of roles, the roles screen and permissions.
 */

import type { ParsedRoute } from "./parsed-route";

/**
 * The roles screen's own routes under `/api/roles/screen`:
 * - `GET /api/roles/screen` → what the roles screen shows for each collection
 *   and Single;
 * - `PATCH /api/roles/screen/closed-to-super-admin` → close a collection to
 *   super-admin, or open it again (a super-admin, password entered again).
 */
function parseRolesScreenRoute(
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!subresource && httpMethod === "GET") {
    return {
      service: "rolesScreen",
      operation: "list",
      method: "getRolesScreen",
      routeParams,
    };
  }
  if (subresource === "closed-to-super-admin" && httpMethod === "PATCH") {
    return {
      service: "rolesScreen",
      operation: "update",
      method: "setClosedToSuperAdmin",
      routeParams,
    };
  }
  return null;
}

export function parseRoleRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "POST") {
    // POST /api/roles → create role
    return {
      service: "rbac",
      operation: "create",
      method: "createRole",
      routeParams,
    };
  }

  if (!id && httpMethod === "GET") {
    // GET /api/roles → list all roles
    return {
      service: "rbac",
      operation: "list",
      method: "listRoles",
      routeParams,
    };
  }

  if (id === "screen") {
    // Ahead of the role-by-id branch, which would otherwise read "screen" as
    // a role id.
    const screen = parseRolesScreenRoute(subresource, httpMethod, routeParams);
    if (screen) return screen;
  }

  if (id && !subresource && httpMethod === "GET") {
    // GET /api/roles/123 → get role by id
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "single",
      method: "getRoleById",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "PATCH") {
    // PATCH /api/roles/123 → update role
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "updateRole",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "DELETE") {
    // DELETE /api/roles/123 → delete role
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "delete",
      method: "deleteRole",
      routeParams,
    };
  }

  if (id && subresource === "children" && !subId && httpMethod === "POST") {
    // POST /api/roles/123/children → add child role (role inheritance)
    routeParams.parentRoleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "addRoleInheritance",
      routeParams,
    };
  }

  if (id && subresource === "children" && !subId && httpMethod === "GET") {
    // GET /api/roles/123/children → list child roles
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listDescendantRoles",
      routeParams,
    };
  }

  if (id && subresource === "children" && subId && httpMethod === "DELETE") {
    // DELETE /api/roles/123/children/456 → remove child role
    routeParams.parentRoleId = id;
    routeParams.childRoleId = subId;
    return {
      service: "rbac",
      operation: "update",
      method: "removeRoleInheritance",
      routeParams,
    };
  }

  if (id && subresource === "parents" && httpMethod === "GET") {
    // GET /api/roles/123/parents → list parent roles
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listAncestorRoles",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && !subId && httpMethod === "PATCH") {
    // PATCH /api/roles/123/permissions → bulk-set (replace) all permissions for role
    // Body: { permissionIds: string[] } — the complete desired set
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "setRolePermissions",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && !subId && httpMethod === "POST") {
    // POST /api/roles/123/permissions → add permission to role
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "addPermissionToRole",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && !subId && httpMethod === "GET") {
    // GET /api/roles/123/permissions → list role permissions
    routeParams.roleId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listRolePermissions",
      routeParams,
    };
  }

  if (id && subresource === "permissions" && subId && httpMethod === "DELETE") {
    // DELETE /api/roles/123/permissions/456 → remove permission from role
    routeParams.roleId = id;
    routeParams.permissionId = subId;
    return {
      service: "rbac",
      operation: "update",
      method: "removePermissionFromRole",
      routeParams,
    };
  }

  return null;
}

export function parsePermissionRoutes(
  id: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "POST") {
    // POST /api/permissions → create permission
    return {
      service: "rbac",
      operation: "create",
      method: "ensurePermission",
      routeParams,
    };
  }

  if (!id && httpMethod === "GET") {
    // GET /api/permissions → list permissions
    return {
      service: "rbac",
      operation: "list",
      method: "listPermissions",
      routeParams,
    };
  }

  if (id && httpMethod === "GET") {
    // GET /api/permissions/123 → get permission by id
    routeParams.permissionId = id;
    return {
      service: "rbac",
      operation: "single",
      method: "getPermissionById",
      routeParams,
    };
  }

  if (id && httpMethod === "PATCH") {
    // PATCH /api/permissions/123 → update permission
    routeParams.permissionId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "updatePermission",
      routeParams,
    };
  }

  if (id && httpMethod === "DELETE") {
    // DELETE /api/permissions/123 → delete permission by id
    routeParams.permissionId = id;
    return {
      service: "rbac",
      operation: "delete",
      method: "deletePermissionById",
      routeParams,
    };
  }

  return null;
}
