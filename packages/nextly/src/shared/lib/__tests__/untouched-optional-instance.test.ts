/**
 * Whether a field group's one instance counts as absent: what the instance write and the entry's
 * own walk both ask before holding its fields to `required`.
 */
import { describe, expect, it } from "vitest";

import {
  untouchedOptionalInstance,
  type ValidatableField,
} from "../entry-validation";

const placed = { name: "hero", type: "fieldGroup", component: "blurb" };
const fields = [
  { name: "kind", type: "text", required: true },
  { name: "note", type: "text" },
  { name: "tone", type: "text", defaultValue: "plain" },
  { name: "shown", type: "checkbox" },
  { name: "featured", type: "checkbox", defaultValue: true },
  { name: "stamp", type: "text", defaultValue: () => "made" },
  {
    name: "meta",
    type: "group",
    fields: [{ name: "line", type: "text" }],
  },
  // A group with no name lays its fields out on the instance itself.
  { type: "group", fields: [{ name: "aside", type: "text" }] },
] as unknown as ValidatableField[];

const seeded = {
  kind: "",
  note: "",
  tone: "plain",
  shown: false,
  featured: true,
  stamp: "",
  meta: { line: "" },
  aside: "",
};

describe("untouchedOptionalInstance", () => {
  it("takes an instance holding only blanks and its declared defaults for none", () => {
    expect(untouchedOptionalInstance(placed, seeded, fields)).toBe(true);
  });

  it("takes no instance, an empty one, and one given in a list for none", () => {
    expect(untouchedOptionalInstance(placed, null, fields)).toBe(true);
    expect(untouchedOptionalInstance(placed, {}, fields)).toBe(true);
    expect(untouchedOptionalInstance(placed, [seeded], fields)).toBe(true);
  });

  it("leaves an instance alone where its field requires it or holds a list", () => {
    expect(
      untouchedOptionalInstance({ ...placed, required: true }, seeded, fields)
    ).toBe(false);
    expect(
      untouchedOptionalInstance({ ...placed, repeatable: true }, seeded, fields)
    ).toBe(false);
  });

  it("holds each field to its own default, so a changed or cleared default is a value", () => {
    for (const changed of [
      { featured: false },
      { tone: "" },
      // Cleared to null: a value against its default, not a field left out.
      { tone: null },
      { tone: "bold" },
      { shown: true },
      { note: "n" },
      { meta: { line: "l" } },
      { aside: "a" },
    ]) {
      expect(
        untouchedOptionalInstance(placed, { ...seeded, ...changed }, fields)
      ).toBe(false);
    }
  });

  it("counts a default written as a function as none, so only a blank is untouched", () => {
    expect(
      untouchedOptionalInstance(placed, { ...seeded, stamp: "made" }, fields)
    ).toBe(false);
  });

  it("counts anything but an instance as a value", () => {
    expect(untouchedOptionalInstance(placed, "text", fields)).toBe(false);
  });

  it("reads only the instance's own values, never one every object inherits", () => {
    const named = [
      { name: "heading", type: "text", required: true },
      { name: "toString", type: "text" },
    ] as unknown as ValidatableField[];
    expect(untouchedOptionalInstance(placed, { heading: "" }, named)).toBe(
      true
    );
  });
});
