/**
 * Which field-group fields a read populates, by its `select`.
 *
 * The answer to a read is shaped by the shared selection rule, so the fields
 * it populates must be exactly the ones that rule keeps: a field group left
 * unpopulated but kept would reach the caller as raw instance data, and one
 * populated but dropped is a read paid for nothing.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import { fieldGroupFieldsToPopulate } from "../field-group-query-service";

const fields = [
  { name: "title", type: "text" },
  { name: "hero", type: "component", component: "hero" },
  { name: "gallery", type: "component", component: "gallery" },
] as unknown as FieldConfig[];

/** The populated field groups' names, sorted: the walk's order is not the question. */
const names = (select?: Record<string, boolean>) =>
  fieldGroupFieldsToPopulate(fields, select)
    .map(field => field.name)
    .sort();

describe("fieldGroupFieldsToPopulate", () => {
  it("populates every field group when nothing is selected", () => {
    expect(names(undefined)).toEqual(["gallery", "hero"]);
    expect(names({})).toEqual(["gallery", "hero"]);
  });

  it("populates every field group but the ones a false entry leaves out", () => {
    // `{ title: false }` used to populate none: it read only `true` entries,
    // and found none, while the answer kept every field group.
    expect(names({ title: false })).toEqual(["gallery", "hero"]);
    expect(names({ hero: false })).toEqual(["gallery"]);
  });

  it("populates only the field groups the true entries choose, dot paths included", () => {
    expect(names({ hero: true, gallery: false })).toEqual(["hero"]);
    expect(names({ "gallery.caption": true })).toEqual(["gallery"]);
  });
});
