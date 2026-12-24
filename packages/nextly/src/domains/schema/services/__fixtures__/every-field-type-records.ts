/**
 * Records that use every built-in field type at least once, with the variants
 * that change a field's generated type: required or not, `hasMany`, select and
 * radio options, a single, polymorphic and many-valued reference, a repeater
 * with and without its own `id` field, an empty and a filled group, and a
 * single, several and repeatable field group (in both spellings, `component`
 * and the migrated `fieldGroup`).
 *
 * Shared by the tests that hold the generated types and the OpenAPI entry
 * schemas to one field mapping, so both read the same fields.
 */
import type { DynamicCollectionRecord } from "../../../../schemas/dynamic-collections/types";
import type { DynamicFieldGroupRecord } from "../../../../schemas/dynamic-field-groups/types";
import type { DynamicSingleRecord } from "../../../../schemas/dynamic-singles/types";

const posts = {
  slug: "posts",
  labels: { singular: "Post", plural: "Posts" },
  timestamps: true,
  status: true,
  fields: [
    { name: "title", type: "text", required: true },
    { name: "subtitle", type: "text" },
    { name: "tags", type: "text", hasMany: true },
    { name: "summary", type: "textarea" },
    { name: "body", type: "richText" },
    { name: "contact", type: "email" },
    { name: "secret", type: "password" },
    { name: "snippet", type: "code" },
    { name: "badge", type: "icon" },
    { name: "rating", type: "number" },
    { name: "scores", type: "number", hasMany: true },
    { name: "featured", type: "checkbox", required: true },
    { name: "publishedOn", type: "date" },
    {
      name: "category",
      type: "select",
      options: [
        { label: "News", value: "news" },
        { label: "Guide", value: "guide" },
      ],
    },
    {
      name: "labels",
      type: "select",
      hasMany: true,
      options: [
        { label: "Red", value: "red" },
        { label: "Blue", value: "blue" },
      ],
    },
    { name: "plainSelect", type: "select" },
    {
      name: "layout",
      type: "radio",
      required: true,
      options: [
        { label: "Wide", value: "wide" },
        { label: "Narrow", value: "narrow" },
      ],
    },
    { name: "cover", type: "upload", relationTo: "media" },
    { name: "author", type: "relationship", relationTo: "authors" },
    {
      name: "related",
      type: "relationship",
      relationTo: "posts",
      hasMany: true,
    },
    {
      name: "mentions",
      type: "relationship",
      relationTo: ["authors", "posts"],
    },
    {
      name: "links",
      type: "repeater",
      fields: [
        { name: "label", type: "text", required: true },
        { name: "url", type: "text" },
      ],
    },
    {
      name: "rowsWithId",
      type: "repeater",
      fields: [
        { name: "id", type: "text" },
        { name: "value", type: "number" },
      ],
    },
    {
      name: "meta",
      type: "group",
      fields: [{ name: "keywords", type: "text" }],
    },
    { name: "emptyGroup", type: "group", fields: [] },
    { name: "extra", type: "json" },
    { name: "topics", type: "chips" },
    { name: "seo", type: "component", component: "seo" },
    {
      name: "sections",
      type: "component",
      components: ["hero", "seo"],
      repeatable: true,
    },
    { name: "heroBlock", type: "fieldGroup", fieldGroup: "hero" },
  ],
} as unknown as DynamicCollectionRecord;

const authors = {
  slug: "authors",
  labels: { singular: "Author", plural: "Authors" },
  timestamps: false,
  fields: [{ name: "name", type: "text", required: true }],
} as unknown as DynamicCollectionRecord;

/** The collections: one with every field type, and the target of its references. */
export const EVERY_FIELD_TYPE_COLLECTIONS: DynamicCollectionRecord[] = [
  posts,
  authors,
];

/** A Single, so its interface and update input are held too. */
export const EVERY_FIELD_TYPE_SINGLES: DynamicSingleRecord[] = [
  {
    slug: "site-settings",
    label: "Site Settings",
    fields: [
      { name: "siteName", type: "text", required: true },
      { name: "logo", type: "upload", relationTo: "media" },
    ],
  } as unknown as DynamicSingleRecord,
];

/** The field groups the collection's field-group fields name. */
export const EVERY_FIELD_TYPE_FIELD_GROUPS: DynamicFieldGroupRecord[] = [
  {
    slug: "seo",
    label: "SEO",
    fields: [
      { name: "title", type: "text" },
      { name: "description", type: "textarea" },
    ],
  } as unknown as DynamicFieldGroupRecord,
  {
    slug: "hero",
    label: "Hero",
    fields: [
      { name: "heading", type: "text", required: true },
      { name: "image", type: "upload", relationTo: "media" },
    ],
  } as unknown as DynamicFieldGroupRecord,
];
