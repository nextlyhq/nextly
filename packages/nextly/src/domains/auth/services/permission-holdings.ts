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
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";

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
 * What a field-type holding is resolved against: every collection and Single
 * with its stored fields, and the field groups their fields may hold by
 * reference, by slug.
 */
export interface EntitySchemas {
  entities: readonly EntityFields[];
  fieldGroups: ReadonlyMap<string, unknown>;
}

/**
 * The permissions `holdings` name, each spelled out: one named by action and
 * resource as it is, and one naming a field type as that action on every
 * entity whose fields, at any depth and through any field group they hold,
 * hold one of that type. The schemas are read once, and only where a holding
 * names a field type.
 */
export async function heldPermissionsOf(
  holdings: readonly PermissionHolding[],
  schemas: () => Promise<EntitySchemas>
): Promise<HeldPermission[]> {
  const held: HeldPermission[] = [];
  let read: EntitySchemas | undefined;
  for (const holding of holdings) {
    if ("resource" in holding) {
      held.push({ action: holding.action, resource: holding.resource });
      continue;
    }
    read ??= await schemas();
    const groups = read.fieldGroups;
    for (const entity of read.entities) {
      if (hasFieldOfType(entity.fields, holding.fieldType, groups, new Set())) {
        held.push({ action: holding.action, resource: entity.slug });
      }
    }
  }
  return held;
}

/** Stored fields as values: JSON text (SQLite) parsed, text that does not parse holding none. */
function parsed(fields: unknown): unknown {
  if (typeof fields !== "string") return fields;
  try {
    return JSON.parse(fields) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Whether stored fields hold one of `type` anywhere: at the top, inside a
 * group, a row, a repeater, a collapsible or a tab, or inside a field group a
 * field references, followed once each so a group that holds itself ends.
 */
function hasFieldOfType(
  fields: unknown,
  type: string,
  groups: ReadonlyMap<string, unknown>,
  seen: Set<string>
): boolean {
  const value = parsed(fields);
  if (Array.isArray(value)) {
    return value.some(f => hasFieldOfType(f, type, groups, seen));
  }
  if (typeof value !== "object" || value === null) return false;
  const field = value as Record<string, unknown>;
  if (field.type === type) return true;
  if (
    hasFieldOfType(field.fields, type, groups, seen) ||
    hasFieldOfType(field.tabs, type, groups, seen)
  ) {
    return true;
  }
  const { single, many } = extractFieldGroupReferences(field);
  for (const slug of [
    ...(single === undefined ? [] : [single]),
    ...(many ?? []),
  ]) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    if (hasFieldOfType(groups.get(slug), type, groups, seen)) return true;
  }
  return false;
}
