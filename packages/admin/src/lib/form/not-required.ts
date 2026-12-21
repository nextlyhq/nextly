/**
 * Fields as a form's rules read them, some of them not required.
 *
 * @module lib/form/not-required
 */
import type { FieldConfig } from "nextly/config";

/**
 * A copy of `fields` with those `names` names marked not required, at both the
 * flat (`field.required`) and nested (`field.validation.required`) shapes that
 * `generateClientSchema` reads. A group with no name only lays its fields out,
 * so one it holds is named as the fields beside it are.
 */
export function withoutRequired(
  fields: FieldConfig[],
  names: ReadonlySet<string>
): FieldConfig[] {
  if (names.size === 0) return fields;
  return fields.map(field => {
    const {
      name,
      validation,
      fields: inside,
    } = field as {
      name?: string;
      validation?: Record<string, unknown>;
      fields?: FieldConfig[];
    };
    if (!name) {
      return inside === undefined
        ? field
        : ({ ...field, fields: withoutRequired(inside, names) } as FieldConfig);
    }
    if (!names.has(name)) return field;
    return {
      ...field,
      required: false,
      ...(validation ? { validation: { ...validation, required: false } } : {}),
    } as FieldConfig;
  });
}
