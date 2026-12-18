/**
 * The overrides option for the plugin's collections, as the docs show it:
 * `fields` given as a list of field helpers' results, or as a function of
 * the default fields. Type-checked by `tsconfig.tests.json`, so a published
 * type that refuses the documented shape fails `check-types`; and run, so
 * the plugin takes it as typed.
 *
 * Written with no `@ts-expect-error`: each case must compile as it stands.
 */
import { select, text } from "nextly";
import { describe, expect, it } from "vitest";

import { formBuilder } from "../plugin";
import type { FormBuilderPluginOptions } from "../types";

/** Fields added to submissions, as the docs' example adds them. */
const documented: FormBuilderPluginOptions = {
  formSubmissionOverrides: {
    slug: "my-submissions",
    labels: { singular: "Response", plural: "Responses" },
    fields: [
      select({
        name: "priority",
        label: "Priority",
        options: [
          { label: "Low", value: "low" },
          { label: "High", value: "high" },
        ],
      }),
      text({ name: "source" }),
    ],
  },
  // And as a function of the defaults, on the forms collection, with a
  // field written out as the docs write one.
  formOverrides: {
    fields: ({ defaultFields }) => {
      const formIndex = defaultFields.findIndex(f => f.name === "form");
      return [
        ...defaultFields.slice(0, formIndex + 1),
        { name: "source", type: "text" },
        ...defaultFields.slice(formIndex + 1),
      ];
    },
  },
};

describe("the collections' overrides", () => {
  it("take fields as a list of field helpers' results, as the docs show", () => {
    const { config } = formBuilder(documented);
    expect(config.formSubmissionOverrides.slug).toBe("my-submissions");
  });
});
