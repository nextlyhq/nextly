/**
 * The libraries' Reuse column sits right after each row's name, where the
 * agreed design draws the family mark, rather than past every field.
 */
import { describe, expect, it } from "vitest";

import { reuseAfterName } from "./reuse-column-place";

const column = (name: string, hidden = false) => ({ name, hidden });

describe("the Reuse column's place", () => {
  it("moves the column to right after the first shown column, the row's name", () => {
    const moved = reuseAfterName([
      column("id", true),
      column("title"),
      column("slug"),
      column("createdAt"),
      column("declared:nextlyhq-plugin-page-builder.reuse-linked"),
    ]);
    expect(moved.map(each => each.name)).toEqual([
      "id",
      "title",
      "declared:nextlyhq-plugin-page-builder.reuse-linked",
      "slug",
      "createdAt",
    ]);
  });

  it("moves the saved sections' column the same way", () => {
    const moved = reuseAfterName([
      column("title"),
      column("category"),
      column("declared:nextlyhq-plugin-page-builder.reuse-copy"),
    ]);
    expect(moved.map(each => each.name)).toEqual([
      "title",
      "declared:nextlyhq-plugin-page-builder.reuse-copy",
      "category",
    ]);
  });

  it("leaves a list without the column as it came", () => {
    const columns = [column("title"), column("slug")];
    expect(reuseAfterName(columns)).toBe(columns);
  });
});
