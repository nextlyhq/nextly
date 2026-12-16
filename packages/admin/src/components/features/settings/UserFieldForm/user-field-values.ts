/**
 * A user field's values as they are edited: kept fitting their type when the
 * type changes, and checked as the server would check them before a save.
 *
 * @module components/features/settings/UserFieldForm/user-field-values
 */
import type { FieldPickerChoice } from "@admin/components/field-ui";
import { settingsFittingType } from "@admin/lib/builder/change-type";

import {
  buildUserFieldSchema,
  type UserFieldFormValues,
} from "./schemas/userFieldSchema";
import { userFieldName, usersFieldSurface } from "./users-field-surface";

/**
 * The type-specific values that fit `type`, so a default or bound declared for
 * one type never survives into one it cannot fit: those the settings panel
 * shows for it on this surface (`settingsFittingType`), the question the Schema
 * Builder asks when a field's type changes there too. A user field's type is
 * chosen before it is saved, and user fields take no plugin's types.
 */
function keptFor(
  values: UserFieldFormValues,
  type: string
): Partial<UserFieldFormValues> {
  const fits = settingsFittingType(type, {
    surface: usersFieldSurface(false),
    plugins: undefined,
  });
  return {
    options: fits.options ? values.options : [],
    hasMany: fits.hasMany ? values.hasMany : false,
    placeholder: fits.placeholder ? values.placeholder : "",
    minLength: fits.validation.has("minLength") ? values.minLength : "",
    maxLength: fits.validation.has("maxLength") ? values.maxLength : "",
    minValue: fits.validation.has("min") ? values.minValue : "",
    maxValue: fits.validation.has("max") ? values.maxValue : "",
    defaultValue: "",
  };
}

/**
 * The values with the type changed, keeping only what fits it. The label is
 * the one the picker was given; the name follows it only while it still
 * follows the old label, so a name the person typed is kept.
 */
export function withType(
  values: UserFieldFormValues,
  choice: FieldPickerChoice
): UserFieldFormValues {
  const nameFollowedLabel =
    values.name === "" || values.name === userFieldName(values.label);
  // The same type chosen again (to retype the label) keeps all it had.
  const sameType = choice.type === values.type;
  return {
    ...values,
    ...(sameType ? {} : keptFor(values, choice.type)),
    type: choice.type,
    label: choice.label,
    name: nameFollowedLabel ? choice.name : values.name,
  };
}

/** What the user-field schema refuses in the values, as sentences. */
export function problemsIn(
  mode: "create" | "edit",
  values: UserFieldFormValues
): { problems: string[]; values: UserFieldFormValues } {
  const result = buildUserFieldSchema(mode).safeParse(values);
  if (result.success) {
    return { problems: [], values: result.data as UserFieldFormValues };
  }
  return {
    problems: result.error.issues.map(issue => issue.message),
    values,
  };
}
