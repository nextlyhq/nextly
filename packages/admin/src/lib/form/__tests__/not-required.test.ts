import type { FieldConfig } from "nextly/config";
import { describe, expect, it } from "vitest";

import { fixedIdentityNames } from "@admin/components/features/singles/identity-fields";

import { withoutRequired } from "../not-required";

/** Both identity fields fixed by config, as for a Single declaring neither. */
const BOTH = fixedIdentityNames({});

describe("withoutRequired", () => {
  it("marks title and slug not-required, leaving other fields untouched", () => {
    const out = withoutRequired(
      [
        { type: "text", name: "title", required: true },
        { type: "text", name: "slug", required: true },
        { type: "text", name: "heroTitle", required: true },
      ] as unknown as FieldConfig[],
      BOTH
    );

    const byName = Object.fromEntries(
      out.map(f => [(f as { name: string }).name, f as { required?: boolean }])
    );
    expect(byName.title.required).toBe(false);
    expect(byName.slug.required).toBe(false);
    expect(byName.heroTitle.required).toBe(true);
  });

  it("clears nested validation.required for identity fields but keeps other rules", () => {
    const [title] = withoutRequired(
      [
        {
          type: "text",
          name: "title",
          validation: { required: true, maxLength: 80 },
        },
      ] as unknown as FieldConfig[],
      BOTH
    );

    const v = (
      title as { validation: { required?: boolean; maxLength?: number } }
    ).validation;
    expect(v.required).toBe(false);
    expect(v.maxLength).toBe(80);
  });

  it("leaves an author's own title its required rule", () => {
    const fixed = fixedIdentityNames({ ownIdentityFields: ["title"] });
    const out = withoutRequired(
      [
        { type: "text", name: "title", required: true },
        { type: "text", name: "slug", required: true },
      ] as unknown as FieldConfig[],
      fixed
    );

    expect([...fixed]).toEqual(["slug"]);
    expect(out.map(f => (f as { required?: boolean }).required)).toEqual([
      true,
      false,
    ]);
  });

  it("reaches a field laid out by a group with no name, and only that one", () => {
    const fields = [
      {
        type: "group",
        fields: [
          { type: "text", name: "laid", required: true },
          { type: "text", name: "other", required: true },
        ],
      },
    ] as unknown as FieldConfig[];

    const [group] = withoutRequired(fields, new Set(["laid"]));
    expect(
      (group as { fields: { required?: boolean }[] }).fields.map(
        field => field.required
      )
    ).toEqual([false, true]);
  });
});
