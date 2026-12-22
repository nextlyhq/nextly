/**
 * The one instance of a field that holds one, as its input takes it: the
 * instance itself, where a document or a version gives it in a list. One place
 * for every way a stored value reaches the form, at any depth, so a document
 * opened and a version put back are read alike.
 *
 * @module lib/form/held-instances
 */
import type { FieldConfig } from "nextly/config";
import { isFieldGroupFieldType } from "nextly/field-group-type";

import { instanceFields, nestedFields } from "./nested-fields";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Component data arrives as an array even for a non-repeatable component (from
 * `FieldGroupDataService.populateComponentData`), while the form's dynamic-zone
 * mode expects a single object carrying `_componentType`.
 */
export function unwrapStoredComponent(
  value: unknown,
  field: FieldConfig
): unknown {
  const isRepeatable = (field as { repeatable?: boolean }).repeatable;
  if (!isRepeatable && Array.isArray(value) && value.length === 1) {
    return value[0];
  }
  return value;
}

/**
 * A stored value with each field group it holds inside, at any depth, as that
 * field's input expects it: the one instance itself where the read gave it in
 * a list. Its input finds no type on a list, so it shows none of the fields,
 * and the next save stores the group empty. A value that holds none is handed
 * back as it came, and the document is never changed.
 */
export function heldInside(field: FieldConfig, value: unknown): unknown {
  const ofFieldGroup = isFieldGroupFieldType(field.type);
  if (!ofFieldGroup && field.type !== "group" && field.type !== "repeater") {
    return value;
  }
  const inside = (row: unknown): unknown =>
    isPlainObject(row)
      ? heldInLevel(
          ofFieldGroup ? instanceFields(field, row) : nestedFields(field),
          row
        )
      : row;
  if (!Array.isArray(value)) return inside(value);
  const rows = value.map(inside);
  return rows.some((row, index) => row !== value[index]) ? rows : value;
}

/** {@link heldInside} for the values of one level: a group's, a row's or an instance's. */
function heldInLevel(
  fields: readonly FieldConfig[],
  level: Record<string, unknown>
): Record<string, unknown> {
  let held = level;
  for (const field of fields) {
    const name = "name" in field ? field.name : undefined;
    if (!name) {
      // A group with no name only lays fields out: they are this level's.
      if (field.type === "group") held = heldInLevel(nestedFields(field), held);
      continue;
    }
    const stored = held[name];
    const value = heldInside(
      field,
      isFieldGroupFieldType(field.type)
        ? unwrapStoredComponent(stored, field)
        : stored
    );
    if (value !== stored) held = { ...held, [name]: value };
  }
  return held;
}
