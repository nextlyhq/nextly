/**
 * Fields a host adds to the plugin's collections through `formOverrides` and
 * `formSubmissionOverrides`, in either documented style: a list appended to
 * the collection's own fields, or a function given them that returns the
 * whole list. Each collection is built from the plugin's resolved config, as
 * the plugin registers it.
 */
import { text } from "nextly";
import { describe, expect, it } from "vitest";

import { formBuilder } from "../../plugin";
import type { FormBuilderPluginOptions } from "../../types";
import { formsCollection } from "../forms";
import { submissionsCollection } from "../submissions";

/** The top-level field names of both collections, as built. */
function builtFieldNames(options: FormBuilderPluginOptions) {
  const { config } = formBuilder(options);
  const names = (fields: readonly unknown[]) =>
    fields.map(field => (field as { name?: string }).name ?? "");
  return {
    forms: names(formsCollection(config).fields),
    submissions: names(submissionsCollection(config).fields),
  };
}

describe("fields a host adds to the plugin's collections", () => {
  it("are appended when given as a list", () => {
    const built = builtFieldNames({
      formOverrides: { fields: [text({ name: "team" })] },
      formSubmissionOverrides: { fields: [text({ name: "source" })] },
    });
    expect(built.forms.at(-1)).toBe("team");
    expect(built.submissions.at(-1)).toBe("source");
  });

  it("are placed where a function given the collection's own fields puts them", () => {
    const built = builtFieldNames({
      formOverrides: {
        fields: ({ defaultFields }) => [
          text({ name: "team" }),
          ...defaultFields,
        ],
      },
      // As the docs place one: right after the submission's form.
      formSubmissionOverrides: {
        fields: ({ defaultFields }) => {
          const formIndex = defaultFields.findIndex(f => f.name === "form");
          return [
            ...defaultFields.slice(0, formIndex + 1),
            { name: "source", type: "text" },
            ...defaultFields.slice(formIndex + 1),
          ];
        },
      },
    });
    expect(built.forms[0]).toBe("team");
    const form = built.submissions.indexOf("form");
    expect(form).toBeGreaterThanOrEqual(0);
    expect(built.submissions[form + 1]).toBe("source");
    // The collection's own fields are all still there, once each.
    const plain = builtFieldNames({});
    expect([...built.forms].sort()).toEqual([...plain.forms, "team"].sort());
    expect([...built.submissions].sort()).toEqual(
      [...plain.submissions, "source"].sort()
    );
  });

  it("are asked of a function once, so the collection and what the admin is told of it agree", () => {
    let calls = 0;
    formBuilder({
      formSubmissionOverrides: {
        fields: ({ defaultFields }) => {
          calls += 1;
          return [...defaultFields, text({ name: `extra${calls}` })];
        },
      },
    });
    expect(calls).toBe(1);
  });
});
