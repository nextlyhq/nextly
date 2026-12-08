/**
 * The operators a condition can use, and which of them a source type offers.
 *
 * A module of its own, with no React, because a surface that only translates
 * conditions needs these answers and not the row that edits them: a dashboard
 * widget's filter reads `operatorsForType` on every card it draws, and reached
 * through the field-ui barrel it loaded the whole field settings editor with
 * it. `ConditionRow` re-exports both, so the kit's surface is unchanged.
 *
 * @module components/field-ui/condition-operators
 */

/** Every operator a condition can use. */
/**
 * @deprecated Use `FieldSettingsPanel` from `@nextlyhq/plugin-sdk/admin`
 *   instead. Removed no earlier than 0.0.2-alpha.75, and only once the Form
 *   Builder and user custom fields use the shared picker and panel.
 */
export type ConditionOperatorName =
  | "equals"
  | "notEquals"
  | "contains"
  | "notContains"
  | "startsWith"
  | "endsWith"
  | "isEmpty"
  | "isNotEmpty"
  | "greaterThan"
  | "lessThan"
  | "greaterThanOrEqual"
  | "lessThanOrEqual"
  | "between"
  | "before"
  | "after"
  | "isTrue"
  | "isNotTrue";

const TEXT_TYPES = new Set([
  "text",
  "textarea",
  "richText",
  "email",
  "code",
  "password",
  // An icon field stores its id as text, so it takes the text operators.
  "icon",
]);
const BOOLEAN_TYPES = new Set(["checkbox", "boolean"]);
const CHOICE_TYPES = new Set(["select", "radio"]);

/**
 * The operators that make sense for a source type.
 *
 * Type-awareness is the difference between a builder that helps and one that
 * offers "is greater than" for a checkbox. An unknown type gets equality rather
 * than nothing, because every type supports it and a surface with its own field
 * types should not lose the row entirely.
 *
 * @deprecated Use `FieldSettingsPanel` from `@nextlyhq/plugin-sdk/admin`
 *   instead. Removed no earlier than 0.0.2-alpha.75, and only once the Form
 *   Builder and user custom fields use the shared picker and panel.
 */
export function operatorsForType(
  sourceType: string | undefined
): ConditionOperatorName[] {
  if (sourceType === undefined) return ["equals", "notEquals"];
  if (BOOLEAN_TYPES.has(sourceType)) return ["isTrue", "isNotTrue"];
  if (TEXT_TYPES.has(sourceType)) {
    return [
      "equals",
      "notEquals",
      "contains",
      "notContains",
      "startsWith",
      "endsWith",
      "isEmpty",
      "isNotEmpty",
    ];
  }
  if (sourceType === "number") {
    return [
      "equals",
      "notEquals",
      "greaterThan",
      "lessThan",
      "greaterThanOrEqual",
      "lessThanOrEqual",
      "between",
    ];
  }
  if (sourceType === "date") {
    return ["equals", "notEquals", "before", "after", "between"];
  }
  if (CHOICE_TYPES.has(sourceType)) return ["equals", "notEquals"];
  return ["equals", "notEquals"];
}
