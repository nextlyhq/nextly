/**
 * Auth / RBAC dispatch handlers.
 *
 * Groups three closely related method maps into one file:
 *
 * - `AUTH_METHODS` — login, register, password flows, email verification
 *   against `container.auth`.
 * - `RBAC_METHODS` — role / permission / role-permission / user-role /
 *   role-inheritance operations that need access to multiple sub-services
 *   on the container, so the handler receives the full `ServiceContainer`.
 * - `IDENTITY_METHODS` — a user's external identities, listed and unlinked
 *   through the container's identity service.
 *
 * Every handler returns a Response built via the respondX helpers in
 * `../../api/response-shapes.ts`. The dispatcher passes the Response
 * through unchanged. See spec §5.1 for the canonical shape contract.
 */

import { z } from "zod";

import {
  respondAction,
  respondData,
  respondDoc,
  respondList,
  respondMutation,
  withSessionCacheHeaders,
} from "../../api/response-shapes";
import { currentRequestCaller } from "../../auth/caller-scope";
import type { NextlyServiceConfig } from "../../di/register";
import { getService } from "../../di/service-access";
import type { SecurityActor } from "../../domains/auth/services/api-key-service";
import { withTurnsOnWith } from "../../domains/auth/services/permission-turns-on-with";
import { NextlyError } from "../../errors/nextly-error";
import { getHandlerConfig } from "../../route-handler/handler-config";
import type { ServiceContainer } from "../../services";
import { toPaginationMeta } from "../helpers/service-envelope";
import {
  requireBodyField,
  requireParam,
  toBoolean,
  toNumber,
} from "../helpers/validation";
import type { MethodHandler, Params } from "../types";

type AuthService = ServiceContainer["auth"];
type IdentityService = ServiceContainer["identities"];
type RbacContainer = ServiceContainer;

// ============================================================
// Auth methods
// ============================================================

/**
 * What an assignment takes from its request: an expiry, as an ISO date and
 * time, or none. Strict, so `null` or a bare number can't become a moment in
 * the past that leaves the assignment lapsed as it is made.
 */
const assignmentOptions = z.object({
  expiresAt: z
    .string()
    .datetime({ offset: true })
    .transform(value => new Date(value))
    .optional(),
});

/** The refusal for an assignment the service reported as failed. */
function assignmentRefusal(statusCode: number): NextlyError {
  if (statusCode === 404) return NextlyError.notFound();
  if (statusCode === 409) {
    return NextlyError.conflict({
      reason: "state",
      message: "This user already holds that role.",
    });
  }
  return NextlyError.internal({ logContext: { statusCode } });
}

/**
 * Who a role change dispatched here is recorded as made by: the caller the
 * request authenticated as, or `null`, core, for server code dispatching
 * with no request. Never omitted, which would read as the site's own work
 * and write no row (`role-change-rows`).
 */
function requestCaller(): SecurityActor | null {
  return currentRequestCaller() ?? null;
}

/** A role made through a request may not be marked as a system role. */
const notSystemRole = z.object({ isSystem: z.literal(false).optional() });

const AUTH_METHODS: Record<string, MethodHandler<AuthService>> = {
  registerUser: {
    execute: async (svc, _, body) => {
      const b = body as { email?: string; password?: string } | undefined;
      if (!b?.email || !b?.password)
        throw new Error("Email and password are required");
      const user = await svc.registerUser(
        b as Parameters<typeof svc.registerUser>[0]
      );
      return respondMutation("Account created.", user, { status: 201 });
    },
  },
  verifyCredentials: {
    execute: async (svc, _, body) => {
      const b = body as { email?: string; password?: string } | undefined;
      if (!b?.email || !b?.password)
        throw new Error("Email and password are required");
      const user = await svc.verifyCredentials(b.email, b.password);
      // verifyCredentials returns the user record on success or null on
      // bad creds; expose as a bare data shape so callers can branch on
      // `body.user === null`.
      return respondData({ user });
    },
  },
  changePassword: {
    execute: async (svc, p, body) => {
      const b = body as
        | { currentPassword?: string; newPassword?: string }
        | undefined;
      if (!p.userId || !b?.currentPassword || !b?.newPassword) {
        throw new Error(
          "UserId, currentPassword, and newPassword are required"
        );
      }
      await svc.changePassword(p.userId, b.currentPassword, b.newPassword);
      return respondAction("Password changed.");
    },
  },
  generatePasswordResetToken: {
    execute: async (svc, _, body) => {
      const b = requireBodyField<{ email: string; redirectPath?: string }>(
        body,
        "email",
        "Email is required"
      );
      await svc.generatePasswordResetToken(b.email, {
        redirectPath: b.redirectPath,
      });
      // Generic message — do not leak whether the email exists.
      return respondAction(
        "If an account exists for this email, a password reset link has been sent."
      );
    },
  },
  resetPasswordWithToken: {
    execute: async (svc, _, body) => {
      const b = body as { token?: string; newPassword?: string } | undefined;
      if (!b?.token || !b?.newPassword)
        throw new Error("Token and newPassword are required");
      await svc.resetPasswordWithToken(b.token, b.newPassword);
      return respondAction("Password reset.");
    },
  },
  generateEmailVerificationToken: {
    execute: async (svc, _, body) => {
      const b = requireBodyField<{ email: string; redirectPath?: string }>(
        body,
        "email",
        "Email is required"
      );
      await svc.generateEmailVerificationToken(b.email, {
        redirectPath: b.redirectPath,
      });
      return respondAction("Verification email sent.");
    },
  },
  verifyEmail: {
    execute: async (svc, _, body) => {
      const b = requireBodyField<{ token: string }>(
        body,
        "token",
        "Token is required"
      );
      await svc.verifyEmail(b.token);
      return respondAction("Email verified.");
    },
  },
  cleanupExpiredTokens: {
    execute: async svc => {
      // cleanupExpiredTokens returns void; the message is the only payload.
      await svc.cleanupExpiredTokens();
      return respondAction("Expired tokens cleaned up.");
    },
  },
};

// ============================================================
// RBAC methods
// ============================================================

const RBAC_METHODS: Record<string, MethodHandler<RbacContainer>> = {
  // Role operations
  listRoles: {
    execute: async (c, p) => {
      const result = await c.roles.listRoles({
        page: toNumber(p.page),
        limit: toNumber(p.limit),
        search: p.search,
        isSystem: toBoolean(p.isSystem),
        levelMin: toNumber(p.levelMin),
        levelMax: toNumber(p.levelMax),
        sortBy: p.sortBy as "name" | "level" | undefined,
        sortOrder: p.sortOrder as "asc" | "desc" | undefined,
        includePermissions: toBoolean(p.includePermissions),
      });
      return respondList(result.data, toPaginationMeta(result.meta));
    },
  },
  getRoleById: {
    execute: async (c, p) => {
      const role = await c.roles.getRoleById(
        requireParam(p, "roleId", "RoleId")
      );
      return respondDoc(role);
    },
  },
  getRoleByName: {
    execute: async (c, p) => {
      const role = await c.roles.getRoleByName(requireParam(p, "name", "Name"));
      return respondDoc(role);
    },
  },
  createRole: {
    execute: async (c, _, body) => {
      const b = body as
        | { name?: string; slug?: string; permissionIds?: string[] }
        | undefined;

      // A NextlyError, not a bare Error: a bare one fails NextlyError.is() at
      // the boundary and collapses to INTERNAL_ERROR, so "name is required"
      // reaches the caller as a 500 saying "An unexpected error occurred."
      const missing: Array<{ path: string; code: string; message: string }> =
        [];
      if (!b?.name) {
        missing.push({
          path: "name",
          code: "REQUIRED",
          message: "A role needs a name.",
        });
      }
      if (!b?.slug) {
        missing.push({
          path: "slug",
          code: "REQUIRED",
          message: "A role needs a slug.",
        });
      }
      if (missing.length > 0) {
        throw NextlyError.validation({ errors: missing });
      }

      // No permission check here. There was one, demanding at least one
      // permission always, which contradicted the service: a role built on a
      // base role needs none of its own, and the service says so. Two copies
      // of a rule, one of them wrong, and the wrong one ran first — so a role
      // that only takes its permissions from its base could not be created at
      // all. The rule lives with the service that owns it.
      // A system role is one core seeds and protects from edit and deletion.
      // One made through a request would be a role nobody could change. Only
      // an absent flag or `false` is accepted: the service reads any truthy
      // value as a system role.
      if (!notSystemRole.safeParse(b).success) {
        throw NextlyError.validation({
          errors: [
            {
              path: "isSystem",
              code: "INVALID",
              message: "A role made through the API can't be a system role.",
            },
          ],
        });
      }
      // The stored flag never comes from the request: the check above admits
      // only `false`, and the service decides a role made here is not a
      // system role.
      const { isSystem: _requested, ...input } = b as Record<string, unknown>;
      // Who the request authenticated as, for the role's security row;
      // `null` for server code dispatching with no request, recorded as core.
      const role = await c.roles.createRole(
        input as Parameters<typeof c.roles.createRole>[0],
        { by: requestCaller() }
      );
      return respondMutation("Role created.", role, { status: 201 });
    },
  },
  updateRole: {
    execute: async (c, p, body) => {
      if (!p.roleId || !body)
        throw new Error("RoleId and changes data are required");
      const role = await c.roles.updateRole(p.roleId, body, requestCaller());
      return respondMutation("Role updated.", role);
    },
  },
  deleteRole: {
    execute: async (c, p) => {
      const role = await c.roles.deleteRole(
        requireParam(p, "roleId", "RoleId"),
        requestCaller()
      );
      return respondMutation("Role deleted.", role);
    },
  },

  // Permission operations
  listPermissions: {
    execute: async (c, p) => {
      const result = await c.permissions.listPermissions({
        page: toNumber(p.page),
        limit: toNumber(p.limit),
        search: p.search,
        action: p.action,
        resource: p.resource,
        sortBy: p.sortBy as "action" | "resource" | "name" | undefined,
        sortOrder: p.sortOrder as "asc" | "desc" | undefined,
        // Forwarded so a caller that DISCLOSES orphaned rows can ask for them.
        // Absent, the service applies its own default and hides them, which is
        // what the permission matrix needs: a permission nothing declares any
        // more enforces nothing, so it must not be offered as a choice.
        includeOrphaned: toBoolean(p.includeOrphaned),
      });
      // With the permissions each one turns on with, so the role editor can
      // give a role made the usual way what an upgrade gave existing ones.
      const items = await withTurnsOnWith(result.data, {
        plugins: registeredPlugins(),
        schemas: async () => ({
          entities: [
            ...(await getService(
              "collectionRegistryService"
            ).getAllCollectionsForRead()),
            ...(await getService(
              "singleRegistryService"
            ).getAllSinglesForRead()),
          ],
          fieldGroups: new Map(
            (
              await getService("fieldGroupRegistryService").getAllComponents()
            ).map(record => [String(record.slug), record.fields])
          ),
        }),
      });
      return respondList(items, toPaginationMeta(result.meta));
    },
  },
  getPermissionById: {
    execute: async (c, p) => {
      const permission = await c.permissions.getPermissionById(
        requireParam(p, "permissionId", "PermissionId")
      );
      return respondDoc(permission);
    },
  },
  ensurePermission: {
    execute: async (c, p, body) => {
      const b = body as
        | {
            action?: string;
            resource?: string;
            name?: string;
            slug?: string;
            description?: string;
          }
        | undefined;
      // Support both body and params for backward compatibility.
      const action = b?.action ?? p.action;
      const resource = b?.resource ?? p.resource;
      const name = b?.name ?? p.name;
      const slug = b?.slug ?? p.slug;
      const description = b?.description ?? p.description;
      if (!action || !resource || !name || !slug) {
        throw new Error(
          "Action, resource, name, and slug parameters are required"
        );
      }
      // Who the request authenticated as, for the permission's security
      // row; `null` for server code dispatching with no request.
      const permission = await c.permissions.ensurePermission(
        action,
        resource,
        name,
        slug,
        description,
        undefined,
        requestCaller()
      );
      // ensurePermission may create OR return existing; status 200 covers
      // both since this operation is idempotent and the caller can't tell
      // them apart anyway.
      return respondMutation("Permission ensured.", permission);
    },
  },
  updatePermission: {
    execute: async (c, p, body) => {
      if (!p.permissionId || !body)
        throw new Error("PermissionId and changes data are required");
      const permission = await c.permissions.updatePermission(
        p.permissionId,
        body,
        requestCaller()
      );
      return respondMutation("Permission updated.", permission);
    },
  },
  deletePermission: {
    execute: async (c, p) => {
      if (!p.action || !p.resource)
        throw new Error("Action and resource parameters are required");
      const permission = await c.permissions.deletePermission(
        p.action,
        p.resource,
        requestCaller()
      );
      return respondMutation("Permission deleted.", permission);
    },
  },
  deletePermissionById: {
    execute: async (c, p) => {
      const permission = await c.permissions.deletePermissionById(
        requireParam(p, "permissionId", "PermissionId"),
        requestCaller()
      );
      return respondMutation("Permission deleted.", permission);
    },
  },

  // Role-permission operations
  listRolePermissions: {
    execute: async (c, p) => {
      const permissions = await c.rolePermissions.listRolePermissions(
        requireParam(p, "roleId", "RoleId")
      );
      // Non-paginated list — use respondData with named field so the
      // shape can grow without breaking the contract.
      return respondData({ permissions });
    },
  },
  addPermissionToRole: {
    execute: async (c, p, body) => {
      const b = body as { action?: string; resource?: string } | undefined;
      if (!p.roleId || !b?.action || !b?.resource) {
        throw new Error(
          "RoleId and permission data (action, resource) are required"
        );
      }
      // addPermissionToRole may return void or a row; either way, the
      // useful info for the client is the role/action/resource trio
      // they just changed.
      await c.rolePermissions.addPermissionToRole(
        p.roleId,
        { action: b.action, resource: b.resource },
        requestCaller()
      );
      return respondAction("Permission added to role.", {
        roleId: p.roleId,
        action: b.action,
        resource: b.resource,
      });
    },
  },
  removePermissionFromRole: {
    execute: async (c, p, body) => {
      if (p.permissionId) {
        // REST-style: DELETE /api/roles/123/permissions/456
        if (!p.roleId) throw new Error("RoleId parameter is required");
        // getPermissionById returns the permission directly and throws
        // NextlyError(NOT_FOUND) for missing rows, which propagates to
        // the caller as an error response.
        const perm = await c.permissions.getPermissionById(p.permissionId);
        await c.rolePermissions.removePermissionFromRole(
          p.roleId,
          { action: perm.action, resource: perm.resource },
          requestCaller()
        );
        return respondAction("Permission removed from role.", {
          roleId: p.roleId,
          permissionId: p.permissionId,
        });
      }
      const b = body as { action?: string; resource?: string } | undefined;
      if (!p.roleId || !b?.action || !b?.resource) {
        throw new Error(
          "RoleId and permission data (action, resource) are required"
        );
      }
      await c.rolePermissions.removePermissionFromRole(
        p.roleId,
        { action: b.action, resource: b.resource },
        requestCaller()
      );
      return respondAction("Permission removed from role.", {
        roleId: p.roleId,
        action: b.action,
        resource: b.resource,
      });
    },
  },
  setRolePermissions: {
    execute: async (c, p, body) => {
      const b = body as { permissionIds?: string[] } | undefined;
      if (!p.roleId) throw new Error("RoleId is required");
      const permissionIds = Array.isArray(b?.permissionIds)
        ? b.permissionIds
        : [];
      // Counted from what the role holds now: a retired `manage-` permission
      // asked for is stored as the plain four it stands for.
      const stored = await c.rolePermissions.setRolePermissions(
        p.roleId,
        permissionIds,
        { by: requestCaller() }
      );
      return respondAction("Role permissions updated.", {
        roleId: p.roleId,
        permissionCount: stored.length,
      });
    },
  },

  // User-role operations
  listUserRoles: {
    execute: async (c, p) => {
      const roles = await c.userRoles.listUserRoles(
        requireParam(p, "userId", "UserId")
      );
      return respondData({ roles });
    },
  },
  listUserRoleNames: {
    execute: async (c, p) => {
      const roleNames = await c.userRoles.listUserRoleNames(
        requireParam(p, "userId", "UserId")
      );
      return respondData({ roleNames });
    },
  },
  assignRoleToUser: {
    execute: async (c, p, body) => {
      const b = body as { roleId?: string } | undefined;
      // Support both REST-style (roleId in body) and dispatcher-style (roleId in params).
      const roleId = b?.roleId ?? p.roleId;
      if (!p.userId || !roleId)
        throw new Error("UserId and roleId parameters are required");
      // Only the expiry is taken from the body, parsed to a moment here.
      const options = assignmentOptions.safeParse(body ?? {});
      if (!options.success) {
        throw NextlyError.validation({
          errors: [
            {
              path: "expiresAt",
              code: "INVALID",
              message: "An expiry must be a date and time.",
            },
          ],
        });
      }
      // Who the request authenticated as, for the change's security row;
      // none for server code dispatching with no request.
      const by = currentRequestCaller();
      const result = await c.userRoles.assignRoleToUser(
        p.userId,
        roleId,
        options.data.expiresAt === undefined
          ? { by }
          : { expiresAt: options.data.expiresAt, by }
      );
      // A result that says it failed is a refusal, not a success with a
      // message the caller never reads.
      if (!result.success) throw assignmentRefusal(result.statusCode);
      return respondAction("Role assigned to user.", {
        userId: p.userId,
        roleId,
      });
    },
  },
  unassignRoleFromUser: {
    execute: async (c, p) => {
      if (!p.userId || !p.roleId)
        throw new Error("UserId and roleId parameters are required");
      // Who the request authenticated as, for the change's security row.
      await c.userRoles.unassignRoleFromUser(
        p.userId,
        p.roleId,
        currentRequestCaller()
      );
      return respondAction("Role unassigned from user.", {
        userId: p.userId,
        roleId: p.roleId,
      });
    },
  },

  // Role inheritance operations
  listAncestorRoles: {
    execute: async (c, p) => {
      const roles = await c.roleInheritance.listAncestorRoles(
        requireParam(p, "roleId", "RoleId")
      );
      return respondData({ roles });
    },
  },
  listDescendantRoles: {
    execute: async (c, p) => {
      const roles = await c.roleInheritance.listDescendantRoles(
        requireParam(p, "roleId", "RoleId")
      );
      return respondData({ roles });
    },
  },
  addRoleInheritance: {
    execute: async (c, p, body) => {
      const b = body as { childRoleId?: string } | undefined;
      // Support both REST-style and dispatcher-style.
      const childRoleId = b?.childRoleId ?? p.childRoleId;
      if (!childRoleId || !p.parentRoleId) {
        throw new Error("ChildRoleId and parentRoleId parameters are required");
      }
      await c.roleInheritance.addRoleInheritance(
        childRoleId,
        p.parentRoleId,
        requestCaller()
      );
      return respondAction("Role inheritance added.", {
        childRoleId,
        parentRoleId: p.parentRoleId,
      });
    },
  },
  removeRoleInheritance: {
    execute: async (c, p) => {
      if (!p.parentRoleId || !p.childRoleId) {
        throw new Error("ChildRoleId and parentRoleId parameters are required");
      }
      await c.roleInheritance.removeRoleInheritance(
        p.childRoleId,
        p.parentRoleId,
        requestCaller()
      );
      return respondAction("Role inheritance removed.", {
        childRoleId: p.childRoleId,
        parentRoleId: p.parentRoleId,
      });
    },
  },
};

/**
 * The methods {@link AUTH_METHODS} dispatches, by name: read from the map
 * itself, so a method added to it is in this list. What a check over every
 * dispatched operation enumerates.
 */
export const AUTH_METHOD_NAMES: readonly string[] = Object.freeze(
  Object.keys(AUTH_METHODS)
);

/**
 * The methods {@link RBAC_METHODS} dispatches, by name: read from the map
 * itself, so a method added to it is in this list. What a check over every
 * dispatched operation enumerates.
 */
export const RBAC_METHOD_NAMES: readonly string[] = Object.freeze(
  Object.keys(RBAC_METHODS)
);
// ============================================================
// Dispatch entrypoints
// ============================================================

export function dispatchAuth(
  services: ServiceContainer,
  method: string,
  params: Params,
  body: unknown
): Promise<unknown> {
  const handler = AUTH_METHODS[method];
  if (!handler) throw new Error(`Unknown method: ${method}`);
  return handler.execute(services.auth, params, body);
}

/**
 * A user's external identities: the listing and the unlink of the rows the
 * user's account owns, answered in the canonical shapes — the listing as one
 * page of `{ items, meta }`, the unlink as `{ message, item }` naming the
 * identity removed, as the Direct API answers both. The listing is told to
 * one caller, so its answer is never cached for another.
 */
const IDENTITY_METHODS: Record<string, MethodHandler<IdentityService>> = {
  listUserIdentities: {
    execute: async (svc, p) => {
      const identities = await svc.listExternalIdentities(
        requireParam(p, "userId", "UserId")
      );
      // Every identity in one page: the listing is not paginated.
      const limit = Math.max(identities.length, 1);
      return withSessionCacheHeaders(
        respondList(
          identities,
          toPaginationMeta({
            total: identities.length,
            page: 1,
            limit,
            totalPages: 1,
          })
        )
      );
    },
  },
  unlinkUserIdentity: {
    execute: async (svc, p) => {
      const userId = requireParam(p, "userId", "UserId");
      const identityId = requireParam(p, "identityId", "IdentityId");
      // Who the request authenticated as, for the unlink's security row.
      await svc.unlinkExternalIdentity(userId, identityId, requestCaller());
      return respondMutation("Identity unlinked.", { id: identityId });
    },
  },
};

/**
 * Dispatch an identities method call. The handlers take the container's
 * identity service, as the auth ones take its auth service: it is the one
 * service they reach.
 */
/**
 * The methods {@link IDENTITY_METHODS} dispatches, by name: read from the map
 * itself, so a method added to it is in this list. What a check over every
 * dispatched operation enumerates.
 */
export const IDENTITY_METHOD_NAMES: readonly string[] = Object.freeze(
  Object.keys(IDENTITY_METHODS)
);

export function dispatchIdentities(
  services: ServiceContainer,
  method: string,
  params: Params,
  body: unknown
): Promise<unknown> {
  const handler = IDENTITY_METHODS[method];
  if (!handler) {
    throw NextlyError.internal({
      logContext: { reason: "unknown-identity-method", method },
    });
  }
  return handler.execute(services.identities, params, body);
}

export function dispatchRbac(
  services: ServiceContainer,
  method: string,
  params: Params,
  body: unknown
): Promise<unknown> {
  const handler = RBAC_METHODS[method];
  if (!handler) throw new Error(`Unknown method: ${method}`);
  return handler.execute(services, params, body);
}

/**
 * The plugins as registered, whose permission declarations name holders: the
 * registered service config's, or the route's booted config where services
 * hold none.
 */
function registeredPlugins(): NextlyServiceConfig["plugins"] {
  try {
    return getService("config").plugins ?? getHandlerConfig()?.plugins;
  } catch {
    return getHandlerConfig()?.plugins;
  }
}
