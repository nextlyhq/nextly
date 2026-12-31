/**
 * What a field's parts have rules of their own for: edits, in the field groups it holds, and reads,
 * at any depth.
 *
 * The save applies those rules to each instance by itself: a part its caller may not set stays as it
 * is stored, and the rest is saved. `mayWriteEntry` judges the document's own fields and those
 * inside its groups and lists, not a field group's, so a caller that must have a value stored whole
 * asks `fieldPartsHaveEditRules` first. A read leaves out a part its caller may not see, so a value
 * made for the field elsewhere, which no read has judged, asks `fieldMayKeepPartsBack` first.
 *
 * Asked of the field groups the field reaches, as a save resolves them
 * (`resolveComponentFieldMap`), and of the rules registered for each, which are the ones the save
 * applies.
 *
 * @module plugins/field-parts-rules
 */
import type { FieldConfig } from "../collections/fields/types";
import { getService } from "../di";
import { resolveComponentFieldMap } from "../domains/versions/tag-component-types";
import { NextlyError } from "../errors/nextly-error";
import { hiddenFieldPaths } from "../runtime/routing/declared-fields";
import { addressableFields } from "../shared/addressable-fields";
import {
  fieldGroupMayHidePart,
  fieldGroupMayRefuseWrite,
  fieldMayHidePart,
} from "../shared/lib/field-level-registry";

/** @experimental One field of one collection, by its name. */
export interface FieldPartsCheck {
  readonly collection: string;
  readonly field: string;
}

/**
 * @experimental Whether the field `check` names holds a field group, itself or at any depth inside
 * it, whose own fields declare a create or update rule other than one written as `true`. False for a
 * field the collection doesn't have, and for a collection the site doesn't have. A lookup that fails
 * is thrown: it says nothing of the rules. Goes away once a write check judges field groups' own
 * rules.
 */
export async function fieldPartsHaveEditRules(
  check: FieldPartsCheck
): Promise<boolean> {
  return (await fieldGroupsIn(check)).some(fieldGroupMayRefuseWrite);
}

/**
 * Whether somebody who reads the entry may be shown less than the whole of the field `check` names:
 * it is hidden or a password itself, or something inside it, at any depth, is one or has a read rule
 * other than one written as `true`. Judged by what is declared, so a field that is empty now answers
 * as it would filled. The field's own read rule isn't asked: a read leaves such a field out whole.
 */
export async function fieldMayKeepPartsBack(
  check: FieldPartsCheck
): Promise<boolean> {
  const { collection, field } = check;
  if (fieldMayHidePart("collection", collection, field)) return true;
  const hidden = await hiddenFieldPaths({
    kind: "collection",
    slug: collection,
  });
  return (
    [...hidden].some(path => path === field || path.startsWith(`${field}.`)) ||
    (await fieldGroupsIn(check)).some(fieldGroupMayHidePart)
  );
}

/** The field groups the field `check` names reaches, at any depth, by slug. */
async function fieldGroupsIn(check: FieldPartsCheck): Promise<string[]> {
  const field = addressableFields(await fieldsOf(check.collection)).find(
    each => (each as { name?: unknown }).name === check.field
  );
  if (field === undefined) return [];
  const groups = getService("fieldGroupDataService");
  const reached = await resolveComponentFieldMap(
    [field as unknown as FieldConfig],
    slug => groups.getComponentFields(slug)
  );
  return [...reached.keys()];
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
