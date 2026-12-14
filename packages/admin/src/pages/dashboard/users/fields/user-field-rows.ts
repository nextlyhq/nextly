/**
 * What a user field's row says about it, in the shared row's badges: where
 * it is defined when not here (built in, or in code), then Required, its
 * width when less than full, and Off for a field kept but not shown.
 *
 * @module pages/dashboard/users/fields/user-field-rows
 */
import {
  widthBadge,
  type FieldListRowBadge,
} from "@admin/components/field-ui/field-list-row";

/** Where a user field is defined: built into every account, in code, or here. */
export type UserFieldOrigin = "built-in" | "code" | "ui";

export interface UserFieldRowFacts {
  origin: UserFieldOrigin;
  required: boolean;
  isActive: boolean;
  /** The field's width, where it stores one; full width shows no badge. */
  width?: unknown;
}

export function userFieldRowBadges(
  facts: UserFieldRowFacts
): FieldListRowBadge[] {
  const badges: FieldListRowBadge[] = [];
  if (facts.origin === "built-in") {
    badges.push({
      key: "origin",
      text: "Built in",
      title: "Every user account has this field.",
    });
  } else if (facts.origin === "code") {
    badges.push({
      key: "origin",
      text: "Defined in code",
      title: "Change it in your project's configuration.",
    });
  }
  if (facts.required) badges.push({ key: "required", text: "Required" });
  const width = widthBadge(facts.width);
  if (width) {
    badges.push({ key: "width", text: width.text, spoken: width.spoken });
  }
  if (!facts.isActive) {
    badges.push({
      key: "off",
      text: "Off",
      title: "Kept, with its values, but not shown on user accounts.",
    });
  }
  return badges;
}
