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
import { decimalByValue } from "../../shared/lib/decimal-text";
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

/** Whether a field of a field group is a decimal column, read as its text. */
export function isDecimalOfRow(field: FieldConfig | undefined): boolean {
  const { type, dbType, hasMany } = (field ?? {}) as {
    type?: unknown;
    dbType?: unknown;
    hasMany?: unknown;
  };
  return type === "number" && dbType === "decimal" && hasMany !== true;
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
      const view = isDecimalOfRow(own)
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
 * A decimal field's value, or a group's or a repeater's that holds decimals,
 * with each decimal in one spelling, or null where it holds none. Such a
 * decimal may be a number, or the text its exact column or a version gave
 * back: the same number written either way is no difference.
 */
function ownDecimalView(field: FieldConfig): View | null {
  if (isDecimalOfRow(field)) return decimalByValue;
  if (field.type !== "group" && field.type !== "repeater") return null;
  const views = new Map<string, View>();
  for (const own of addressableFields(
    (field as { fields?: unknown }).fields
  ) as FieldConfig[]) {
    const view = typeof own.name === "string" ? ownDecimalView(own) : null;
    if (view) views.set(own.name as string, view);
  }
  if (views.size === 0) return null;
  const row: View = value =>
    value === null || typeof value !== "object" || Array.isArray(value)
      ? value
      : Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(
            ([key, held]) => [key, (views.get(key) ?? (same => same))(held)]
          )
        );
  if (field.type === "group") return row;
  return value => (Array.isArray(value) ? value.map(row) : value);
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
    const decimals =
      decimalView(field, componentFields) ?? ownDecimalView(field);
    if (decimals === null) continue;
    const then = views.get(field.name);
    all.set(field.name, then ? value => then(decimals(value)) : decimals);
  }
  return all;
}
