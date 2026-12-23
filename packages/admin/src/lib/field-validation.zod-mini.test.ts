/**
 * The entry forms' schemas judge every field as the chained-API schemas they
 * replaced did.
 *
 * Each field below is judged alone, in each of the three ways a form builds
 * its schema (a new entry, an edit, a draft's save), against one shared pool
 * of values that reaches every type's rules: the required gate that asks
 * first, the "" an untouched optional input holds, length, row and number
 * bounds with their own words, a pattern with and without the author's
 * message, the email format, the checkbox's coercion from stored text and
 * numbers, ISO datetimes with an offset, options, the two relationship
 * shapes, the populated rows `looseObject` keeps whole, a repeater row's id,
 * and the type errors whose words come from zod's English locale.
 */
import type { FieldConfig } from "nextly/config";
import { describe, it } from "vitest";

import { chainedPermissiveDocument } from "@admin/test-utils/classic-zod/boundary-schemas";
import {
  chainedBaseFieldSchema,
  chainedClientSchema,
} from "@admin/test-utils/classic-zod/field-validation";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import {
  generateClientSchema,
  type GenerateSchemaOptions,
  getBaseFieldSchema,
  permissiveDocumentSchema,
} from "./field-validation";
import { RESTRICTED_REFERENCE } from "./form/stored-references";

/** A field as a collection stores it; the guards read only its `type`. */
function field(config: Record<string, unknown>): FieldConfig {
  return config as unknown as FieldConfig;
}

const FIELDS: FieldConfig[] = [
  field({
    type: "text",
    name: "title",
    label: "Title",
    required: true,
    validation: { minLength: 2, maxLength: 10, pattern: "^[a-z ]+$" },
  }),
  field({
    type: "text",
    name: "code",
    minLength: 3,
    pattern: "^[A-Z]+$",
    message: "Use capitals",
  }),
  field({ type: "text", name: "broken", validation: { pattern: "([" } }),
  field({
    type: "text",
    name: "tags",
    hasMany: true,
    validation: { minRows: 1, maxRows: 2, maxLength: 3, pattern: "^[a-z]+$" },
  }),
  field({ type: "textarea", name: "body", required: true, maxLength: 12 }),
  field({ type: "email", name: "contact", required: true, maxLength: 20 }),
  field({ type: "email", name: "backup", minLength: 6 }),
  field({ type: "password", name: "secret", required: true, minLength: 8 }),
  field({ type: "code", name: "snippet", maxLength: 5 }),
  field({ type: "icon", name: "glyph", required: true }),
  field({ type: "icon", name: "badge" }),
  field({ type: "richText", name: "content", required: true }),
  field({ type: "richText", name: "notes" }),
  field({ type: "number", name: "rank", required: true, min: 0, max: 10 }),
  field({
    type: "number",
    name: "scores",
    hasMany: true,
    validation: { min: 1, max: 5, maxRows: 2, message: "Between 1 and 5" },
  }),
  field({ type: "checkbox", name: "featured" }),
  field({ type: "checkbox", name: "agreed", required: true }),
  field({ type: "date", name: "publishedAt", required: true }),
  field({ type: "date", name: "endsAt" }),
  field({
    type: "select",
    name: "status",
    required: true,
    options: [
      { label: "Draft", value: "draft" },
      { label: "Published", value: "published" },
    ],
  }),
  field({
    type: "select",
    name: "channels",
    hasMany: true,
    required: true,
    options: [
      { label: "Web", value: "web" },
      { label: "Mail", value: "mail" },
    ],
  }),
  field({ type: "select", name: "free", options: [] }),
  field({ type: "select", name: "freeMany", hasMany: true }),
  field({
    type: "radio",
    name: "size",
    options: [
      { label: "Small", value: "s" },
      { label: "Large", value: "l" },
    ],
  }),
  field({ type: "radio", name: "anySize" }),
  field({ type: "relationship", name: "author", relationTo: "users" }),
  field({
    type: "relationship",
    name: "related",
    relationTo: ["posts", "pages"],
    hasMany: true,
    required: true,
    validation: { minRows: 1, maxRows: 2 },
  }),
  field({
    type: "relationship",
    name: "parent",
    relationTo: ["posts", "pages"],
  }),
  field({ type: "upload", name: "cover", relationTo: "media" }),
  field({
    type: "upload",
    name: "gallery",
    relationTo: ["media", "files"],
    hasMany: true,
    maxRows: 2,
  }),
  field({
    type: "repeater",
    name: "steps",
    minRows: 1,
    fields: [{ type: "text", name: "title", required: true }],
  }),
  field({
    type: "repeater",
    name: "ownIds",
    fields: [{ type: "text", name: "id" }],
  }),
  field({ type: "repeater", name: "empties" }),
  field({
    type: "group",
    name: "seo",
    required: true,
    fields: [
      { type: "text", name: "title", maxLength: 5 },
      { type: "checkbox", name: "noindex" },
    ],
  }),
  field({ type: "group", name: "meta" }),
  field({ type: "json", name: "data", required: true }),
  field({ type: "acme/spatial-map", name: "map" }),
];

const VALUES: unknown[] = [
  undefined,
  null,
  "",
  "   ",
  "hello",
  "hello world",
  "a".repeat(30),
  "ABC",
  "ada@example.com",
  "ada@example",
  0,
  -5,
  3.5,
  1000,
  Number.NaN,
  true,
  false,
  "true",
  "1",
  "0",
  1,
  "2026-12-15T10:00:00Z",
  "2026-12-15T10:00:00+05:00",
  "2026-12-15",
  new Date(0),
  [],
  ["a"],
  ["abc", "de"],
  ["a", "b", "c"],
  ["abcd"],
  [1, 2],
  [0, 9],
  [1, 2, 3],
  ["web"],
  ["web", "fax"],
  "draft",
  "s",
  { id: "x" },
  { id: "x", title: "Populated" },
  { id: 5 },
  { relationTo: "posts", value: "x" },
  { relationTo: "posts", value: { id: "x", title: "Populated" } },
  { relationTo: "posts", value: "x", [RESTRICTED_REFERENCE]: true },
  { relationTo: "posts" },
  [{ relationTo: "posts", value: "x" }],
  [
    { relationTo: "posts", value: "x" },
    { relationTo: "pages", value: "y" },
    { relationTo: "posts", value: "z" },
  ],
  [{ id: "m1", url: "/m1.png", filesize: 10 }, "m2"],
  { id: "m1", filesize: "10" },
  { root: { children: [] } },
  { root: { children: [{ type: "paragraph", children: [] }] } },
  {
    root: {
      children: [{ type: "paragraph", children: [{ text: "Hi" }] }],
    },
  },
  "<p></p>",
  "<p>Hi</p>",
  "lucide:star",
  "star",
  [{ title: "First" }],
  [{ id: "r1", title: "First" }],
  [{ title: "" }],
  [{ id: "own" }],
  [{}],
  { title: "Short", noindex: "true" },
  { title: "Too long here" },
  {},
  { a: 1 },
];

const MODES: Array<[string, GenerateSchemaOptions]> = [
  ["a new entry", { mode: "create" }],
  ["an edit", { mode: "edit" }],
  ["a draft's save", { mode: "create", draft: true }],
];

function nameOf(config: FieldConfig): string {
  return (config as { name: string }).name;
}

describe("entry form schemas on zod/mini", () => {
  describe.each(MODES)("for %s", (_label, options) => {
    it.each(FIELDS.map(config => [nameOf(config), config] as const))(
      "judges %s as the chained schema did",
      (name, config) => {
        expectSameOutcomes(
          chainedClientSchema([config], options),
          generateClientSchema([config], options),
          // A document that is not an object fails whatever the field, so
          // every table refuses something.
          [...VALUES.map(value => ({ [name]: value })), {}, null]
        );
      }
    );
  });

  // An optional rich text and an unknown type accept every value alone, so a
  // table of bare values could not tell them from a schema that passes all;
  // the tables above judge both inside their document, which refuses null.
  const ACCEPT_ANYTHING = new Set(["notes", "map"]);

  it.each(
    FIELDS.filter(config => !ACCEPT_ANYTHING.has(nameOf(config))).map(
      config => [nameOf(config), config] as const
    )
  )("judges a bare %s value as the chained schema did", (_name, config) => {
    const chained = chainedBaseFieldSchema(config);
    const mini = getBaseFieldSchema(config);
    expectSameOutcomes(chained, mini, [...VALUES, Symbol.for("never")]);
  });

  it("judges a whole document as the chained schema did", () => {
    const document = Object.fromEntries(
      FIELDS.map(config => [nameOf(config), undefined])
    );
    expectSameOutcomes(
      chainedClientSchema(FIELDS),
      generateClientSchema(FIELDS),
      [
        {},
        document,
        {
          ...document,
          title: "hello",
          body: "text",
          contact: "ada@example.com",
          secret: "long enough",
          glyph: "lucide:star",
          content: "<p>Hi</p>",
          rank: 3,
          agreed: "1",
          publishedAt: "2026-12-15T10:00:00Z",
          status: "draft",
          channels: ["web"],
          related: [{ relationTo: "posts", value: "x" }],
          steps: [{ title: "First" }],
          seo: { title: "Short" },
          data: { any: "thing" },
          extra: "dropped",
        },
      ]
    );
  });

  it("falls back to a permissive document as the chained schema did", () => {
    expectSameOutcomes(chainedPermissiveDocument, permissiveDocumentSchema(), [
      {},
      { title: "x", nested: { a: [1] } },
      { [RESTRICTED_REFERENCE]: true },
      null,
      [],
      "document",
    ]);
  });
});
