/**
 * A draft's save leaves `required` to publishing, as the server does: the
 * draft schema accepts required fields left empty at any depth, and still
 * judges every value the draft holds by the field's other rules.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "nextly/config";

import { generateClientSchema } from "./field-validation";

const fields = [
  { name: "summary", type: "text", label: "Summary", required: true },
  {
    name: "code",
    type: "text",
    required: true,
    validation: { pattern: "^[A-Z]+$" },
  },
  { name: "rating", type: "number", required: true, validation: { max: 5 } },
  {
    name: "tier",
    type: "select",
    required: true,
    options: [
      { label: "Free", value: "free" },
      { label: "Pro", value: "pro" },
    ],
  },
  { name: "launch", type: "date", required: true },
  { name: "author", type: "relationship", relationTo: "users", required: true },
  {
    name: "seo",
    type: "group",
    fields: [{ name: "metaTitle", type: "text", required: true }],
  },
] as unknown as FieldConfig[];

const empty = {
  summary: "",
  code: "",
  rating: null,
  tier: null,
  launch: null,
  author: null,
  seo: { metaTitle: "" },
};

describe("generateClientSchema for a draft's save", () => {
  it("accepts every required field left empty, inside a group too", () => {
    const schema = generateClientSchema(fields, { draft: true });
    expect(schema.safeParse(empty).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(true);
  });

  it("still judges the values a draft holds by their other rules", () => {
    const schema = generateClientSchema(fields, { draft: true });
    const result = schema.safeParse({ ...empty, code: "abc", rating: 9 });
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.map(issue => issue.path.join(".")).sort()
    ).toEqual(["code", "rating"]);
  });

  it("still requires a password on a draft's create, as the server does", () => {
    const pin = [
      { name: "pin", type: "password", required: true },
    ] as unknown as FieldConfig[];
    expect(
      generateClientSchema(pin, { draft: true }).safeParse({ pin: "" }).success
    ).toBe(false);
    // Blank on edit still means "keep the current password".
    expect(
      generateClientSchema(pin, { draft: true, mode: "edit" }).safeParse({
        pin: "",
      }).success
    ).toBe(true);
  });

  it("requires every field when the save is not a draft's", () => {
    for (const schema of [
      generateClientSchema(fields),
      generateClientSchema(fields, { draft: false }),
    ]) {
      const result = schema.safeParse(empty);
      expect(result.success).toBe(false);
      expect(
        new Set(result.error?.issues.map(issue => issue.path.join(".")))
      ).toEqual(
        new Set([
          "summary",
          "code",
          "rating",
          "tier",
          "launch",
          "author",
          // A group is named by its own path.
          "seo",
        ])
      );
    }
  });
});
