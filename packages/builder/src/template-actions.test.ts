/**
 * The template actions as a client validates them: the kinds the schema
 * offers, and the shapes of picking an entry's template and of making an
 * entry's own design a template. No action gives an entry a new design of
 * its own: an entry that should look different picks another template.
 */
import { describe, expect, it } from "vitest";

import {
  TEMPLATE_ACTION_KINDS,
  templateActionJsonSchema,
  templateActionSchema,
} from "./template-actions";

describe("the template actions", () => {
  it("offer picking an entry's template and making its own design a template, and no new own design", () => {
    expect(TEMPLATE_ACTION_KINDS).toEqual([
      "create-template",
      "publish-template",
      "pick-entry-template",
      "make-entry-design-a-template",
      "remove-entry-design",
      "delete-template",
      "set-template-address",
    ]);
    expect(
      templateActionSchema.safeParse({
        kind: "give-entry-design",
        collection: "posts",
        entry: "p1",
      }).success
    ).toBe(false);
    expect(JSON.stringify(templateActionJsonSchema())).not.toContain(
      "give-entry-design"
    );
  });

  it("pick an alternate by id, or the default as null, and nothing left out", () => {
    for (const template of ["a1", null]) {
      expect(
        templateActionSchema.parse({
          kind: "pick-entry-template",
          collection: "posts",
          entry: "p1",
          template,
        })
      ).toEqual({
        kind: "pick-entry-template",
        collection: "posts",
        entry: "p1",
        template,
      });
    }
    for (const template of [undefined, ""]) {
      expect(
        templateActionSchema.safeParse({
          kind: "pick-entry-template",
          collection: "posts",
          entry: "p1",
          ...(template === undefined ? {} : { template }),
        }).success
      ).toBe(false);
    }
  });

  it("make an own design a template under a name, trimmed and bounded, or the entry's title by default", () => {
    expect(
      templateActionSchema.parse({
        kind: "make-entry-design-a-template",
        collection: "posts",
        entry: "p1",
        title: "  Jobs · Featured ",
      })
    ).toEqual({
      kind: "make-entry-design-a-template",
      collection: "posts",
      entry: "p1",
      title: "Jobs · Featured",
    });
    expect(
      templateActionSchema.safeParse({
        kind: "make-entry-design-a-template",
        collection: "posts",
        entry: "p1",
      }).success
    ).toBe(true);
    for (const title of ["   ", "x".repeat(256)]) {
      expect(
        templateActionSchema.safeParse({
          kind: "make-entry-design-a-template",
          collection: "posts",
          entry: "p1",
          title,
        }).success
      ).toBe(false);
    }
  });
});
