/**
 * One field of every type the Schema Builder offers, each with the settings
 * it needs to be drawn (choices for a choice, a target for a link, a field
 * inside a group or repeating rows), named after its type so a test can find
 * it. Built from the Builder's own catalog, so a type added there is covered
 * here without a second list.
 *
 * @module components/features/schema-builder/__fixtures__/every-field-type
 */
import type { LoadedFieldGroup } from "@admin/lib/builder/outline/outline-model";

import { FIELD_TYPES_CATALOG } from "../field-picker-modal/field-types-catalog";
import type { BuilderField } from "../types";

/** The field group a "Field group" field of this fixture uses. */
const GROUP_SLUG = "every-type-group";

const CHOICES = [
  { id: "c-one", label: "One", value: "one" },
  { id: "c-two", label: "Two", value: "two" },
];

/** A field inside a group or repeating rows, so it draws something. */
const inner = (parent: string): BuilderField => ({
  id: `f-${parent}-inner`,
  name: "inner",
  label: `Inside ${parent}`,
  type: "text",
});

/** What a type needs set before it can be drawn; nothing for most. */
function settingsFor(type: string): Partial<BuilderField> {
  switch (type) {
    case "select":
    case "radio":
    case "chips":
      return { options: CHOICES };
    case "relationship":
      return { relationTo: "posts" };
    case "upload":
      return { relationTo: "media" };
    case "group":
    case "repeater":
      return { fields: [inner(type)] };
    case "component":
      // A field group field names the field group it draws.
      return { component: GROUP_SLUG };
    default:
      return {};
  }
}

/** The label a type's field is drawn with: "Field <the catalog's name>". */
export function everyFieldTypeLabel(catalogLabel: string): string {
  return `Field ${catalogLabel}`;
}

/** The field groups the fixture's "Field group" field uses, as the preview loads them. */
export function everyFieldTypeGroups(): Map<string, LoadedFieldGroup> {
  return new Map([
    [
      GROUP_SLUG,
      {
        slug: GROUP_SLUG,
        label: "Every type group",
        fields: [
          { name: "inner", label: "Inside the field group", type: "text" },
        ],
      } as LoadedFieldGroup,
    ],
  ]);
}

/** One field of each type the Builder offers, in the catalog's order. */
export function everyFieldType(): BuilderField[] {
  return FIELD_TYPES_CATALOG.map(entry => ({
    id: `f-${entry.type}`,
    name: `field_${entry.type.toLowerCase()}`,
    label: everyFieldTypeLabel(entry.label),
    type: entry.type,
    ...settingsFor(entry.type),
  }));
}
