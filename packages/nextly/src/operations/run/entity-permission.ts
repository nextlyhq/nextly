/**
 * The stored permission an operation judged on the collection or Single its input names
 * (`entity`) needs: the operation's action, and the slug the parsed input gives as `collection`
 * or `single`. The access step and the approval page both make it here, so nobody approves a run
 * on one name that is judged on another.
 *
 * Input that does not name exactly one of the two by a slug has no such permission, and is said
 * so rather than judged as something else: a name cut from other text could be a permission the
 * person holds on something the input never meant.
 *
 * @module operations/run/entity-permission
 * @experimental
 */
import { permissionSlug } from "../../schemas/_zod/rbac";
import { SLUG_PATTERN } from "../../shared/slug-pattern";
import type { EntityPermissionAction } from "../definition";
import { isStoredPermission } from "../start-up-checks";

import type { EntityKind } from "./request";

/** Why an input names no one collection or Single. */
export type EntityNameProblem = "none" | "both" | "not-a-slug";

/** The one collection or Single an input names, and the permission a run on it needs. */
interface NamedEntity {
  readonly kind: EntityKind;
  readonly slug: string;
  /** Spelled as stored: `read-posts`. */
  readonly permission: string;
}

/**
 * The collection or Single `input` names and the permission `action` on it needs, or why it names
 * no one of them. `input` is the parsed one, as the operation's own code is given it. A field left
 * undefined names nothing; any other value that is not a slug, null included, is a problem.
 */
export function namedEntityOf(
  action: EntityPermissionAction,
  input: unknown
): NamedEntity | { readonly problem: EntityNameProblem } {
  const fields =
    typeof input === "object" && input !== null
      ? (input as { collection?: unknown; single?: unknown })
      : {};
  const { collection, single } = fields;
  if (collection !== undefined && single !== undefined) {
    return { problem: "both" };
  }
  const slug = collection === undefined ? single : collection;
  if (slug === undefined) return { problem: "none" };
  if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) {
    return { problem: "not-a-slug" };
  }
  const permission = permissionSlug(action, slug);
  // A slug too long for a stored permission's name, or ending in a hyphen, has none.
  if (!isStoredPermission(permission)) return { problem: "not-a-slug" };
  return {
    kind: collection === undefined ? "single" : "collection",
    slug,
    permission,
  };
}
