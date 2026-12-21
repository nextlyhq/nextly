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
import { decimalByValue, sameDecimal } from "../../shared/lib/decimal-text";
import { storedAtThisLevel } from "../../shared/lib/field-level-registry";

import { componentRowContentEntries } from "./storage/component-row-content";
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
 * `views` with each field group field of `fields` compared by its decimals'
 * values first, then through the view it has.
 */
export function withDecimalsByValue(
  views: ReadonlyMap<string, View>,
  fields: readonly FieldConfig[],
  componentFields: ReadonlyMap<string, FieldConfig[]>
): ReadonlyMap<string, View> {
  const all = new Map(views);
  for (const field of fields) {
    if (!field.name) continue;
    const decimals = decimalView(field, componentFields);
    if (decimals === null) continue;
    const then = views.get(field.name);
    all.set(field.name, then ? value => then(decimals(value)) : decimals);
  }
  return all;
}

/** A field of a field group, by the group's slug and its own name. */
interface FieldOfGroup {
  readonly group: string;
  readonly name: string;
}

/**
 * Where two copies of a document differ only in how numbers are written, each
 * directly in a field group's instance: those fields, for their group's
 * definition to say whether they are decimals. Null where anything else
 * differs, which is every save that changes something.
 */
export function writtenOtherwise(
  a: unknown,
  b: unknown
): readonly FieldOfGroup[] | null {
  const found: FieldOfGroup[] = [];
  const same = (one: unknown, other: unknown, at?: FieldOfGroup): boolean => {
    if (Array.isArray(one) || Array.isArray(other)) {
      return (
        Array.isArray(one) &&
        Array.isArray(other) &&
        one.length === other.length &&
        one.every((item, index) => same(item, other[index]))
      );
    }
    if (isRecord(one) && isRecord(other)) {
      const left = new Map(componentRowContentEntries(one));
      const right = new Map(componentRowContentEntries(other));
      const group = readFieldGroupType(one);
      return [...new Set([...left.keys(), ...right.keys()])].every(name =>
        same(
          left.get(name),
          right.get(name),
          group === undefined ? undefined : { group, name }
        )
      );
    }
    if (JSON.stringify(one) === JSON.stringify(other)) return true;
    if (at === undefined || !sameDecimal(one, other)) return false;
    found.push(at);
    return true;
  };
  return same(a, b) ? found : null;
}

/** A plain object, and not a date, which is compared as the text it is stored as. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null && typeof value === "object" && !(value instanceof Date)
  );
}
