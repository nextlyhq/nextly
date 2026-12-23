/**
 * The names a read's `select` may use on a collection or Single: the one rule
 * the server judges a selection by and a browser caller asks before it reads.
 */
import { describe, expect, it } from "vitest";

import { selectableFieldNames } from "../selectable-fields";

const fields = [
  { name: "headline", type: "text" },
  // A group with no name stores its fields where it sits.
  { type: "row", fields: [{ name: "summary", type: "text" }] },
  { name: "meta", type: "group", fields: [{ name: "inner", type: "text" }] },
];

describe("selectableFieldNames", () => {
  it("knows the declared fields, through groups with no name, and only the top level", () => {
    const known = selectableFieldNames(fields, "collection");
    expect(known.has("headline")).toBe(true);
    expect(known.has("summary")).toBe(true);
    expect(known.has("meta")).toBe(true);
    // A named group's field is reached as `meta.inner`, judged by `meta`.
    expect(known.has("inner")).toBe(false);
    expect(known.has("nosuchfield")).toBe(false);
  });

  it("knows the id and every system column a response carries, in either spelling", () => {
    const known = selectableFieldNames([], "collection");
    for (const name of [
      "id",
      "title",
      "slug",
      "status",
      "createdAt",
      "created_at",
      "updatedAt",
      "firstPublishedAt",
    ]) {
      expect(known.has(name), name).toBe(true);
    }
  });

  it("knows the version every versioned answer carries", () => {
    // `_rev` is attached to an answer after its selection is applied, so a
    // client sees it in every answer; it can mean nothing but the version.
    expect(selectableFieldNames([], "collection").has("_rev")).toBe(true);
    expect(selectableFieldNames([], "single").has("_rev")).toBe(true);
  });

  it("leaves out the columns every response strips", () => {
    const known = selectableFieldNames([], "collection");
    expect(known.has("createdBy")).toBe(false);
    expect(known.has("created_by")).toBe(false);
    expect(known.has("_changed_at")).toBe(false);
  });
});
