/**
 * A field group's decimals, compared by the number they write.
 *
 * A decimal in a field group is a text in what a read gives (`"1.250000"`) and
 * in a document's history, and whatever the author typed (`1.25`) in a change
 * that waits. Wherever two copies of a document are compared, the same number
 * written two ways is no difference, and two numbers that differ in their last
 * digit are: both are read here by the group's own fields, so a text field
 * that happens to hold digits is still compared character by character.
 *
 * @module domains/field-groups/decimals-by-value
 */
import type { FieldConfig } from "../../collections/fields/types";
import { addressableFields } from "../../shared/addressable-fields";
import {
  decimalByValue,
  decimalViewOf,
  isDecimalField,
} from "../../shared/lib/decimal-text";
import { storedAtThisLevel } from "../../shared/lib/field-level-registry";

import {
  extractFieldGroupReferences,
  isFieldGroupFieldType,
} from "./storage/field-group-field-type";
import { readFieldGroupType } from "./storage/field-group-type-key";

/** What a value is compared through. */
type View = (value: unknown) => unknown;

/** The named fields whose values one instance holds itself. */
export function fieldsOfRow(fields: readonly FieldConfig[]): FieldConfig[] {
  return (
    addressableFields(fields, {
      descendInto: storedAtThisLevel,
    }) as FieldConfig[]
  ).filter(field => typeof field.name === "string");
}

/** The field groups a field places, or none for any other field. */
function groupsOf(field: FieldConfig): readonly string[] {
  if (!isFieldGroupFieldType(field.type)) return [];
  const { single, many } = extractFieldGroupReferences(field);
  return many ?? (single === undefined ? [] : [single]);
}

/**
 * A field group field's value with every decimal in it in one spelling, or
 * null where none of its groups holds a decimal, at any depth.
 */
function decimalView(
  field: FieldConfig,
  fieldsOf: ReadonlyMap<string, FieldConfig[]>,
  open: ReadonlySet<string> = new Set()
): View | null {
  const slugs = groupsOf(field).filter(slug => !open.has(slug));
  const rows = new Map<string, Map<string, View>>();
  for (const slug of slugs) {
    const inside = new Set([...open, slug]);
    const views = new Map<string, View>();
    for (const own of fieldsOfRow(fieldsOf.get(slug) ?? [])) {
      const view = isDecimalField(own)
        ? decimalByValue
        : decimalView(own, fieldsOf, inside);
      if (view) views.set(own.name as string, view);
    }
    if (views.size > 0) rows.set(slug, views);
  }
  if (rows.size === 0) return null;
  const instance: View = value => {
    if (value === null || typeof value !== "object") return value;
    const row = value as Record<string, unknown>;
    const views = rows.get(readFieldGroupType(row) ?? slugs[0] ?? "");
    if (views === undefined) return value;
    return Object.fromEntries(
      Object.entries(row).map(([key, held]) => [
        key,
        (views.get(key) ?? (same => same))(held),
      ])
    );
  };
  return value =>
    Array.isArray(value) ? value.map(instance) : instance(value);
}

/**
 * `views` with each field of `fields` that holds a decimal compared by its
 * decimals' values first, then through the view it has: a field group field,
 * a decimal field itself, and a group or a repeater holding one.
 */
export function withDecimalsByValue(
  views: ReadonlyMap<string, View>,
  fields: readonly FieldConfig[],
  componentFields: ReadonlyMap<string, FieldConfig[]>
): ReadonlyMap<string, View> {
  const all = new Map(views);
  for (const field of fields) {
    if (!field.name) continue;
    // A field group field's instances by their groups' own fields; any other field (a decimal, a
    // group or a repeater holding one) by the one walk the decimal writes and comparisons share.
    const decimals =
      decimalView(field, componentFields) ??
      decimalViewOf(field, decimalByValue);
    if (decimals === null) continue;
    const then = views.get(field.name);
    all.set(field.name, then ? value => then(decimals(value)) : decimals);
  }
  return all;
}
