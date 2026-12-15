/**
 * The Slug column is on a list by default, as every list has it, unless the
 * collection names its default columns and leaves Slug out: then it is one
 * the reader turns on in Columns. It stays on offer there either way.
 */
import { describe, expect, it } from "vitest";

import { toCollectionForColumns } from "../collection-for-columns";
import {
  getAvailableColumns,
  getDefaultVisibleColumns,
} from "../EntryTableColumns";

const FIELDS = [
  { name: "title", type: "text" },
  { name: "slug", type: "text" },
  { name: "description", type: "textarea" },
];

describe("the Slug column by default", () => {
  it("is shown on a collection that names no default columns", () => {
    const table = toCollectionForColumns(
      { name: "posts", fields: FIELDS },
      "posts",
      false
    );
    expect(getDefaultVisibleColumns(table)).toContain("slug");
  });

  it("is shown where the collection's default columns name it", () => {
    const table = toCollectionForColumns(
      {
        name: "posts",
        fields: FIELDS,
        admin: { defaultColumns: ["title", "slug"] },
      },
      "posts",
      false
    );
    expect(getDefaultVisibleColumns(table)).toContain("slug");
  });

  it("is left for Columns where the collection's default columns leave it out", () => {
    const table = toCollectionForColumns(
      {
        name: "components",
        fields: FIELDS,
        admin: { defaultColumns: ["title", "description"] },
      },
      "components",
      false
    );
    expect(getDefaultVisibleColumns(table)).not.toContain("slug");
    expect(getAvailableColumns(table)).toContain("slug");
    // The title and the timestamps stay, as on every list.
    expect(getDefaultVisibleColumns(table)).toEqual(
      expect.arrayContaining(["title", "createdAt", "updatedAt"])
    );
  });
});
