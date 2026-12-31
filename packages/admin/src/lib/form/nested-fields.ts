/**
 * The fields a field holds others in, as the schema API gives them: a group's
 * or a repeater's own, and those of the field group an instance is of.
 *
 * @module lib/form/nested-fields
 */
import type { FieldConfig } from "nextly/config";
import { readFieldGroupType } from "nextly/field-group-type";

/** The fields nested inside a group or a repeater. */
export function nestedFields(field: FieldConfig): FieldConfig[] {
  const fields = (field as { fields?: unknown }).fields;
  return Array.isArray(fields) ? (fields as FieldConfig[]) : [];
}

/**
 * The fields of one field group instance, as the schema API enriches the
 * field: its component's under `componentFields`, or, in a dynamic zone, those
 * of the type the instance names, under `componentSchemas`.
 */
export function instanceFields(
  field: FieldConfig,
  instance: Record<string, unknown>
): FieldConfig[] {
  const enriched = field as {
    componentFields?: unknown;
    componentSchemas?: Record<string, { fields?: unknown } | undefined>;
  };
  const type = readFieldGroupType(instance);
  const fields =
    (type === undefined
      ? undefined
      : enriched.componentSchemas?.[type]?.fields) ?? enriched.componentFields;
  return Array.isArray(fields) ? (fields as FieldConfig[]) : [];
}
