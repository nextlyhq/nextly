/**
 * The routes of users, and of the fields a site adds to users. The caller's own
 * routes (`/me`) are rows of the operations table (`api/rest-operations`).
 */

import type { ParsedRoute } from "./parsed-route";

// ============================================================================
// Route Parsers by Resource
// ============================================================================



export function parseUserRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  if (!id && httpMethod === "POST") {
    // POST /api/users → create user
    return {
      service: "users",
      operation: "create",
      method: "createLocalUser",
      routeParams,
    };
  }

  if (!id && httpMethod === "GET") {
    // GET /api/users → list all users
    return {
      service: "users",
      operation: "list",
      method: "listUsers",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "GET") {
    // GET /api/users/123 → get user by id
    routeParams.userId = id;
    return {
      service: "users",
      operation: "single",
      method: "getUserById",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "PATCH") {
    // PATCH /api/users/123 → update user
    routeParams.userId = id;
    return {
      service: "users",
      operation: "update",
      method: "updateUser",
      routeParams,
    };
  }

  if (id && !subresource && httpMethod === "DELETE") {
    // DELETE /api/users/123 → delete user
    routeParams.userId = id;
    return {
      service: "users",
      operation: "delete",
      method: "deleteUser",
      routeParams,
    };
  }

  if (id && subresource === "password" && httpMethod === "PATCH") {
    // PATCH /api/users/123/password → update password
    routeParams.userId = id;
    return {
      service: "users",
      operation: "update",
      method: "updatePasswordHash",
      routeParams,
    };
  }

  if (id && subresource === "roles" && !subId && httpMethod === "POST") {
    // POST /api/users/123/roles → assign role to user
    routeParams.userId = id;
    return {
      service: "rbac",
      operation: "update",
      method: "assignRoleToUser",
      routeParams,
    };
  }

  if (id && subresource === "roles" && !subId && httpMethod === "GET") {
    // GET /api/users/123/roles → list user roles
    routeParams.userId = id;
    return {
      service: "rbac",
      operation: "list",
      method: "listUserRoles",
      routeParams,
    };
  }

  if (id && subresource === "roles" && subId && httpMethod === "DELETE") {
    // DELETE /api/users/123/roles/456 → unassign role from user
    routeParams.userId = id;
    routeParams.roleId = subId;
    return {
      service: "rbac",
      operation: "update",
      method: "unassignRoleFromUser",
      routeParams,
    };
  }

  return parseUserIdentityRoutes(
    id,
    subresource,
    subId,
    additionalParams,
    httpMethod,
    routeParams
  );
}

/**
 * A user's external identities, nested under the user as the role
 * assignments are: the listing, and the unlink of one. Null for anything
 * else, which is the users routes' own answer for a path they do not name.
 */
function parseUserIdentityRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // A longer path is another route, not this one with its tail ignored.
  if (!id || subresource !== "identities" || additionalParams.length > 0) {
    return null;
  }

  if (!subId && httpMethod === "GET") {
    // GET /api/users/123/identities → list the user's external identities
    routeParams.userId = id;
    return {
      service: "identities",
      operation: "list",
      method: "listUserIdentities",
      routeParams,
    };
  }

  if (subId && httpMethod === "DELETE") {
    // DELETE /api/users/123/identities/456 → unlink one external identity
    routeParams.userId = id;
    routeParams.identityId = subId;
    return {
      service: "identities",
      operation: "delete",
      method: "unlinkUserIdentity",
      routeParams,
    };
  }

  return null;
}

// ============================================================================
// User Field Routes Parser
// ============================================================================

/**
 * Parse User Field Definition routes
 *
 * Handles custom user field definition management endpoints:
 * - GET /api/user-fields → list all field definitions (merged code + UI)
 * - POST /api/user-fields → create field definition
 * - PATCH /api/user-fields/reorder → reorder field definitions
 * - GET /api/user-fields/[id] → get field definition by id
 * - PATCH /api/user-fields/[id] → update field definition
 * - DELETE /api/user-fields/[id] → delete field definition
 */
export function parseUserFieldRoutes(
  id: string | undefined,
  subresource: string | undefined,
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // GET /api/user-fields → list all field definitions
  if (!id && httpMethod === "GET") {
    return {
      service: "userFields",
      operation: "list",
      method: "listUserFields",
      routeParams,
    };
  }

  // POST /api/user-fields → create field definition
  if (!id && httpMethod === "POST") {
    return {
      service: "userFields",
      operation: "create",
      method: "createField",
      routeParams,
    };
  }

  // PATCH /api/user-fields/reorder → reorder field definitions
  if (id === "reorder" && !subresource && httpMethod === "PATCH") {
    return {
      service: "userFields",
      operation: "update",
      method: "reorderFields",
      routeParams,
    };
  }

  // GET /api/user-fields/[id] → get field definition by id
  if (id && !subresource && httpMethod === "GET") {
    routeParams.fieldId = id;
    return {
      service: "userFields",
      operation: "single",
      method: "getField",
      routeParams,
    };
  }

  // PATCH /api/user-fields/[id] → update field definition
  if (id && !subresource && httpMethod === "PATCH") {
    routeParams.fieldId = id;
    return {
      service: "userFields",
      operation: "update",
      method: "updateField",
      routeParams,
    };
  }

  // DELETE /api/user-fields/[id] → delete field definition
  if (id && !subresource && httpMethod === "DELETE") {
    routeParams.fieldId = id;
    return {
      service: "userFields",
      operation: "delete",
      method: "deleteField",
      routeParams,
    };
  }

  return null;
}

