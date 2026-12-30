/**
 * A field group's decimals, compared by the number they write, and its lists of plain values, by
 * the list they hold.
 *
 * A decimal in a field group is a text in what a read gives (`"1.250000"`) and
 * in a document's history, and whatever the author typed (`1.25`) in a change
 * that waits. Wherever two copies of a document are compared, the same number
 * written two ways is no difference, and two numbers that differ in their last
 * digit are: both are read here by the group's own fields, so a text field
 * that happens to hold digits is still compared character by character.
 *
 * A list (chips, a number or a text of several values) may stand in a document's history as its
 * column's text, where a read gives the list itself: the same list is no difference either.
 *
 * @module domains/field-groups/decimals-by-value
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { FieldConfig } from "../../collections/fields/types";
import { addressableFields } from "../../shared/addressable-fields";
import {
  decimalByValue,
  decimalViewOf,
  isDecimalField,
} from "../../shared/lib/decimal-text";
import { storedAtThisLevel } from "../../shared/lib/field-level-registry";

import {
  asListOfValues,
  holdsListOfValues,
} from "./services/field-group-utils";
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
 * A field group field's value with every decimal in it in one spelling and every list of values
 * as a list, or null where none of its groups holds either, at any depth.
 */
function groupView(
  field: FieldConfig,
  fieldsOf: ReadonlyMap<string, FieldConfig[]>,
  dialect: SupportedDialect,
  open: ReadonlySet<string> = new Set()
): View | null {
  const slugs = groupsOf(field).filter(slug => !open.has(slug));
  /** The view of one field of an instance's own, or null where it is compared as it is. */
  const ownView = (own: FieldConfig, slug: string): View | null => {
    if (holdsListOfValues(own)) {
      return value => asListOfValues(own, value, dialect);
    }
    if (isDecimalField(own)) return decimalByValue;
    return groupView(own, fieldsOf, dialect, new Set([...open, slug]));
  };
  const rows = new Map<string, ReadonlyMap<string, View>>();
  for (const slug of slugs) {
    const views = new Map<string, View>();
    for (const own of fieldsOfRow(fieldsOf.get(slug) ?? [])) {
      const view = ownView(own, slug);
      if (view) views.set(own.name as string, view);
    }
    if (views.size > 0) rows.set(slug, views);
  }
  if (rows.size === 0) return null;
  const instance = instanceView(rows, slugs[0] ?? "");
  return value =>
    Array.isArray(value) ? value.map(instance) : instance(value);
}

/** One instance through the views of its own field group (`rows`), `only` where it names none. */
function instanceView(
  rows: ReadonlyMap<string, ReadonlyMap<string, View>>,
  only: string
): View {
  return value => {
    if (value === null || typeof value !== "object") return value;
    const row = value as Record<string, unknown>;
    const views = rows.get(readFieldGroupType(row) ?? only);
    if (views === undefined) return value;
    return Object.fromEntries(
      Object.entries(row).map(([key, held]) => [
        key,
        (views.get(key) ?? (same => same))(held),
      ])
    );
  };
}

/**
 * `views` with each field of `fields` that holds a decimal compared by its
 * decimals' values first, then through the view it has: a field group field,
 * a decimal field itself, and a group or a repeater holding one. A field
 * group's lists of plain values are compared as lists.
 */
export function withDecimalsByValue(
  views: ReadonlyMap<string, View>,
  fields: readonly FieldConfig[],
  componentFields: ReadonlyMap<string, FieldConfig[]>,
  dialect: SupportedDialect
): ReadonlyMap<string, View> {
  const all = new Map(views);
  for (const field of fields) {
    if (!field.name) continue;
    // A field group field's instances by their groups' own fields; any other field (a decimal, a
    // group or a repeater holding one) by the one walk the decimal writes and comparisons share.
    const decimals =
      groupView(field, componentFields, dialect) ??
      decimalViewOf(field, decimalByValue);
    if (decimals === null) continue;
    const then = views.get(field.name);
    all.set(field.name, then ? value => then(decimals(value)) : decimals);
  }
  return all;
}
