/**
 * The libraries' "Used on" column sits right after each row's name, where it
 * is read with it, rather than past every field, off screen on a wide list.
 */
import { describe, expect, it } from "vitest";

import { usedOnAfterName } from "./used-on-column-place";

const column = (name: string, hidden = false) => ({ name, hidden });

describe("the Used on column's place", () => {
  it("moves the Components list's column to right after the first shown column, the row's name", () => {
    const moved = usedOnAfterName([
      column("id", true),
      column("title"),
      column("description"),
      column("createdAt"),
      column("declared:nextlyhq-plugin-page-builder.component-used-on"),
    ]);
    expect(moved.map(each => each.name)).toEqual([
      "id",
      "title",
      "declared:nextlyhq-plugin-page-builder.component-used-on",
      "description",
      "createdAt",
    ]);
  });

  it("moves the Collection templates list's column the same way", () => {
    const moved = usedOnAfterName([
      column("title"),
      column("collection"),
      column("declared:nextlyhq-plugin-page-builder.template-used-on"),
    ]);
    expect(moved.map(each => each.name)).toEqual([
      "title",
      "declared:nextlyhq-plugin-page-builder.template-used-on",
      "collection",
    ]);
  });

  it("leaves a list without the column as it came", () => {
    const columns = [column("title"), column("slug")];
    expect(usedOnAfterName(columns)).toBe(columns);
  });
});
