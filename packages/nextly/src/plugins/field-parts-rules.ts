/**
 * Whether a field holds parts with edit rules of their own that the write
 * checks before a save don't judge yet: a field group's fields, whose create
 * and update rules the save applies to each instance by itself, keeping a
 * refused part as stored while it saves the rest.
 *
 * Asked from what the save itself reads: each field group's fields as the
 * field-group service resolves them (code, a plugin's and the admin's alike),
 * and each field group's rules as the field-function registry holds them,
 * the rules the save applies. A caller that must store a value whole (an AI
 * result) refuses such a field up front.
 *
 * @experimental Goes away once core judges field-group child rules through
 * its per-field write refusals, when the write checks before a save judge
 * them too.
 * @module plugins/field-parts-rules
 */
import { getService } from "../di";
import type { FieldGroupDataService } from "../domains/field-groups/services/field-group-data-service";
import { extractFieldGroupReferences } from "../domains/field-groups/storage/field-group-field-type";
import { NextlyError } from "../errors/nextly-error";
import type { CollectionsHandler } from "../services/collections-handler";
import { addressableFields } from "../shared/addressable-fields";
import { fieldGroupHasWriteRule } from "../shared/lib/field-level-registry";

/** @experimental One field of one collection, named as its record names it. */
export interface FieldPartsCheck {
  readonly collection: string;
  readonly field: string;
}

/** Where a walk reads a field group's fields and asks whether it has a rule. */
export interface FieldPartsSources {
  /** The field group `slug`'s fields, or null where the site has none. */
  fieldsOf(slug: string): Promise<readonly unknown[] | null>;
  /** Whether the field group `slug`'s own fields declare a rule that can refuse a write. */
  hasWriteRule(slug: string): boolean;
}

/**
 * @experimental Whether the field `check` names holds a field group, itself
 * or among its groups and lists, whose fields declare a create or update
 * rule at any depth (their own groups and lists, and the field groups they
 * hold in turn), any rule but one written as `true`. False for a field the
 * collection doesn't list, or a collection the site doesn't have. A lookup
 * that fails otherwise is thrown, never read as "no rules": a caller that
 * must store a value whole is refused rather than let through on a guess.
 */
export async function fieldPartsHaveEditRules(
  check: FieldPartsCheck
): Promise<boolean> {
  const handler: CollectionsHandler = getService("collectionsHandler");
  const found = await handler
    .getCollection({ collectionName: check.collection })
    .catch((error: unknown) => {
      if (NextlyError.is(error) && error.code === "NOT_FOUND") return null;
      throw error;
    });
  if (found === null) return false;
  if (!found.success) {
    if (found.statusCode === 404 || found.code === "NOT_FOUND") return false;
    throw NextlyError.internal({
      logContext: {
        reason: "field-parts-collection-unread",
        collection: check.collection,
        statusCode: found.statusCode,
      },
    });
  }
  const data = found.data as { fields?: unknown } | null;
  const field = addressableFields(data?.fields).find(
    each => (each as { name?: unknown }).name === check.field
  );
  if (field === undefined) return false;
  const groups: FieldGroupDataService = getService("fieldGroupDataService");
  return reachesRuledFieldGroup(field, {
    fieldsOf: slug => groups.getComponentFields(slug),
    hasWriteRule: fieldGroupHasWriteRule,
  });
}

/**
 * Whether `field`, or a group or list it holds, holds a field group whose
 * fields declare a rule that can refuse a write, at any depth. Each field
 * group is judged once, so field groups that hold each other end the walk.
 */
export async function reachesRuledFieldGroup(
  field: unknown,
  sources: FieldPartsSources,
  seen: Set<string> = new Set()
): Promise<boolean> {
  const config = asRecord(field);
  if (config === undefined) return false;
  for (const slug of fieldGroupSlugsOf(field)) {
    if (await fieldGroupRuled(slug, sources, seen)) return true;
  }
  for (const child of childFieldsOf(config)) {
    if (await reachesRuledFieldGroup(child, sources, seen)) return true;
  }
  return false;
}

/** Whether the field group `slug`, or one it holds, has a rule, judged once each. */
async function fieldGroupRuled(
  slug: string,
  sources: FieldPartsSources,
  seen: Set<string>
): Promise<boolean> {
  if (seen.has(slug)) return false;
  seen.add(slug);
  if (sources.hasWriteRule(slug)) return true;
  for (const child of (await sources.fieldsOf(slug)) ?? []) {
    if (await reachesRuledFieldGroup(child, sources, seen)) return true;
  }
  return false;
}

/** `value` as an object with keys, or undefined. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The child fields a field holds at its own level of the value, or none. */
function childFieldsOf(field: Record<string, unknown>): readonly unknown[] {
  const fields = field["fields"];
  return Array.isArray(fields) ? fields : [];
}

/**
 * The field groups a field holds, by slug, as core reads every spelling of
 * a reference (`component`, `fieldGroup` or `componentSlug`, and
 * `components` or `fieldGroups`), with its trimming and precedence.
 */
function fieldGroupSlugsOf(field: unknown): string[] {
  const { single, many } = extractFieldGroupReferences(field);
  return [...(single === undefined ? [] : [single]), ...(many ?? [])];
}
