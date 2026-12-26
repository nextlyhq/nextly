/**
 * Whether an API key holds a permission, for the places that ask it of the
 * key's scope outside a gate: the releases, the trash, who a key's owner is.
 *
 * Asked of the one decision: a key is judged on the permission rows it
 * carries, by action and resource, as a person is.
 *
 * @module auth/access/key-permission
 */
import type { AuthenticatedScope } from "../authenticated-scope";

import { decidePermission } from "./decide";
import { actorForScope } from "./resolve-actor";

/**
 * Whether the key `scope` stands for may `action` on `resource`, no rule of
 * the target read.
 *
 * `null` when the caller is not an API key, so the asker goes on to the
 * person's own permissions. For a key the scope decides, in both directions: a
 * key without the permission is refused however privileged its maker, and one
 * with it is allowed however unprivileged. A scope carrying its maker's
 * super-admin authority holds every permission.
 */
export function keyHoldsPermission(
  scope: AuthenticatedScope | undefined,
  action: string,
  resource: string
): boolean | null {
  if (scope?.actorType !== "apiKey") return null;
  return decidePermission(actorForScope(scope, { id: "" }), action, resource)
    .allowed;
}
