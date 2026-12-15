/**
 * Which permissions a creation grant reads its holders from: a permission
 * granted on creation (`grantOnCreationToHoldersOf`) goes to every role then
 * holding one of these. A holding names a permission outright, or an action
 * on every collection and Single that has a field of a type, for a field type
 * that can sit on an entity its plugin cannot name (one made in the Schema
 * Builder).
 *
 * @module domains/auth/services/permission-holdings
 */
import type { PermissionHolding } from "../../../plugins/contributions";

/** A permission by its identity: the holding a creation grant reads. */
export interface HeldPermission {
  action: string;
  resource: string;
}

/**
 * A permission granted on creation, as it is written: a system permission,
 * or a plugin's with its provenance (`meta`), which the row keeps.
 */
export interface CreationGrantedPermission extends HeldPermission {
  name: string;
  slug: string;
  description?: string;
  meta?: { owner?: string; group?: string; danger?: boolean };
}

/** A collection's or Single's slug, with its fields as stored. */
export interface EntityFields {
  slug: string;
  fields: unknown;
}

/**
 * The permissions `holdings` name, each spelled out: one named by action and
 * resource as it is, and one naming a field type as that action on every
 * entity whose fields, at any depth, hold one of that type. The entities are
 * read once, and only where a holding names a field type.
 */
export async function heldPermissionsOf(
  holdings: readonly PermissionHolding[],
  entities: () => Promise<readonly EntityFields[]>
): Promise<HeldPermission[]> {
  const held: HeldPermission[] = [];
  let read: readonly EntityFields[] | undefined;
  for (const holding of holdings) {
    if ("resource" in holding) {
      held.push({ action: holding.action, resource: holding.resource });
      continue;
    }
    read ??= await entities();
    for (const entity of read) {
      if (hasFieldOfType(entity.fields, holding.fieldType)) {
        held.push({ action: holding.action, resource: entity.slug });
      }
    }
  }
  return held;
}

/**
 * Whether stored fields hold one of `type` anywhere: at the top, or inside a
 * group, a row, a repeater, a collapsible or a tab. Stored fields may arrive
 * as JSON text (SQLite) or as parsed values; text that does not parse holds
 * none.
 */
export function hasFieldOfType(fields: unknown, type: string): boolean {
  let value = fields;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return false;
    }
  }
  if (Array.isArray(value)) return value.some(f => hasFieldOfType(f, type));
  if (typeof value !== "object" || value === null) return false;
  const field = value as Record<string, unknown>;
  if (field.type === type) return true;
  return hasFieldOfType(field.fields, type) || hasFieldOfType(field.tabs, type);
}
