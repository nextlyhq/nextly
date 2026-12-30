/**
 * What the entity readers and the gates beside them share: the caller a read
 * decision needs, and the access-control service it asks for the rules. Kept
 * beneath them, since they import each other's neighbours.
 *
 * @module auth/code-access
 */

import { container } from "../di/container";
import type { RBACAccessControlService } from "../domains/auth/services/rbac-access-control-service";

import type { GrantedPermission } from "./authenticated-scope";

/**
 * The resolved identity a read decision needs.
 *
 * `grants` are the permission rows an API key holds, which a check asks by
 * action and resource, and `permissions` their slugs as stored. Session
 * callers carry an empty list: their grants are resolved from the database
 * instead.
 */
export interface ReadAccessCaller {
  userId: string;
  authMethod: "session" | "api-key";
  /**
   * The slugs of an API key's grants, as stored (`read-posts`): what a rule is
   * handed. Empty for a session caller, whose grants the access decision
   * resolves from the database.
   */
  permissions: string[];
  /**
   * The rows behind `permissions`, which decide what a key may do. A key's
   * caller without them holds nothing.
   */
  grants?: readonly GrantedPermission[];
  /** Role slugs, already normalized (session roles arrive as ids). */
  roles: string[];
  /**
   * Whether an API key carries its maker's super-admin authority, as
   * authentication found it for the key's scope. Absent for a session, and
   * for a key whose scope was built by hand or narrowed.
   */
  keyHoldsSuperAdmin?: boolean;
}

/**
 * The RBAC service, or undefined before the container is initialized.
 *
 * It is not part of any published surface.
 */
export function getRBACService(): RBACAccessControlService | undefined {
  try {
    if (container.has("rbacAccessControlService")) {
      return container.get<RBACAccessControlService>(
        "rbacAccessControlService"
      );
    }
  } catch {
    // DI container not initialized yet — the caller decides how to fall back.
  }
  return undefined;
}
