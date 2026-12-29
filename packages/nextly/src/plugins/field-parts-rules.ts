/**
 * Whether a field holds a field group whose own fields have edit rules.
 *
 * The save applies those rules to each instance by itself: a part its caller may not set stays as it
 * is stored, and the rest is saved. `mayWriteEntry` judges the document's own fields and those
 * inside its groups and lists, not a field group's, so a caller that must have a value stored whole
 * asks this first.
 *
 * Asked of the field groups the field reaches, as a save resolves them
 * (`resolveComponentFieldMap`), and of the rules registered for each, which are the ones the save
 * applies.
 *
 * @experimental Goes away once a write check judges field groups' own rules.
 * @module plugins/field-parts-rules
 */
import type { FieldConfig } from "../collections/fields/types";
import { getService } from "../di";
import { resolveComponentFieldMap } from "../domains/versions/tag-component-types";
import { NextlyError } from "../errors/nextly-error";
import { addressableFields } from "../shared/addressable-fields";
import { fieldGroupMayRefuseWrite } from "../shared/lib/field-level-registry";

/** @experimental One field of one collection, by its name. */
export interface FieldPartsCheck {
  readonly collection: string;
  readonly field: string;
}

/**
 * @experimental Whether the field `check` names holds a field group, itself or at any depth inside
 * it, whose own fields declare a create or update rule other than one written as `true`. False for a
 * field the collection doesn't have, and for a collection the site doesn't have. A lookup that fails
 * is thrown: it says nothing of the rules.
 */
export async function fieldPartsHaveEditRules(
  check: FieldPartsCheck
): Promise<boolean> {
  const field = addressableFields(await fieldsOf(check.collection)).find(
    each => (each as { name?: unknown }).name === check.field
  );
  if (field === undefined) return false;
  const groups = getService("fieldGroupDataService");
  const reached = await resolveComponentFieldMap(
    [field as unknown as FieldConfig],
    slug => groups.getComponentFields(slug)
  );
  return [...reached.keys()].some(fieldGroupMayRefuseWrite);
}

/** The collection's fields, or none where the site has no such collection. */
async function fieldsOf(collection: string): Promise<unknown> {
  const missing = (error: { code?: string; statusCode?: number }) =>
    error.code === "NOT_FOUND" || error.statusCode === 404;
  const found = await getService("collectionsHandler")
    .getCollection({ collectionName: collection })
    .catch((error: unknown) => {
      if (NextlyError.is(error) && missing(error)) return undefined;
      throw error;
    });
  if (found === undefined) return [];
  if (found.success) return (found.data as { fields?: unknown }).fields;
  if (missing(found)) return [];
  throw NextlyError.internal({
    logContext: {
      reason: "field-parts-collection-unread",
      collection,
      statusCode: found.statusCode,
    },
  });
}
