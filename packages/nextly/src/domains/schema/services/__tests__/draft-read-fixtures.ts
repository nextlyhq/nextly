/**
 * The fixture the draft read type tests generate types from: one collection
 * shape holding every kind of member a required field can generate, at every
 * depth, used with drafts and without.
 */
import type { DynamicCollectionRecord } from "../../../../schemas/dynamic-collections/types";
import type { DynamicFieldGroupRecord } from "../../../../schemas/dynamic-field-groups/types";

/** Every kind of member a required field can generate, at every depth. */
const requiredFields = [
  { name: "title", type: "text", required: true },
  { name: "summary", type: "textarea", required: true },
  { name: "rating", type: "number", required: true },
  { name: "tier", type: "select", required: true, options: ["gold", "silver"] },
  { name: "launch", type: "date", required: true },
  { name: "author", type: "relationship", relationTo: "users", required: true },
  { name: "secret", type: "password", required: true },
  { name: "hero", type: "component", component: "hero", required: true },
  {
    name: "seo",
    type: "group",
    required: true,
    fields: [
      { name: "metaTitle", type: "text", required: true },
      { name: "metaDescription", type: "text" },
    ],
  },
  {
    name: "links",
    type: "repeater",
    required: true,
    fields: [{ name: "url", type: "text", required: true }],
  },
  { name: "subtitle", type: "text" },
];

export const collectionOf = (
  slug: string,
  extra: Partial<{ status: boolean }> = {}
) =>
  ({
    slug,
    labels: { singular: slug, plural: slug },
    fields: requiredFields,
    timestamps: true,
    ...extra,
  }) as unknown as DynamicCollectionRecord;

export const heroFieldGroup = {
  slug: "hero",
  label: "Hero",
  fields: [{ name: "heading", type: "text", required: true }],
} as unknown as DynamicFieldGroupRecord;
