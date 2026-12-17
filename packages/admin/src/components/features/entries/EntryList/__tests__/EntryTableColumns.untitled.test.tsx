/**
 * The entry list's title column calls an entry with an empty title
 * "Untitled", as the editor's trail does, and never shows its generated
 * address (`entry-<time>-<random>`) or a bare dash in its place.
 */
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import {
  buildEntryColumns,
  type CollectionForColumns,
} from "../EntryTableColumns";

/** The title column's cell for `row`, drawn. */
function drawTitleCell(
  collection: CollectionForColumns,
  name: string,
  row: Record<string, unknown>
): void {
  const column = buildEntryColumns(collection).find(c => c.name === name);
  if (column?.cell === undefined) throw new Error(`no ${name} cell`);
  render(
    <>{column.cell({ value: row[name], row, column, viewType: "list" })}</>
  );
}

const SLUG = "entry-1797311722158-4hehf5";

describe("the entry list's title column", () => {
  it('shows "Untitled" for a title field left empty', () => {
    drawTitleCell(
      {
        slug: "posts",
        fields: [
          { type: "text", name: "title", label: "Title" } as never,
          { type: "text", name: "body", label: "Body" } as never,
        ],
      },
      "title",
      { id: "p1", title: "", slug: SLUG }
    );
    expect(screen.getByText("Untitled")).toBeInTheDocument();
    expect(screen.queryByText(SLUG)).toBeNull();
  });

  it('shows "Untitled" for the nominated title field left empty', () => {
    drawTitleCell(
      {
        slug: "posts",
        admin: { useAsTitle: "headline" },
        fields: [
          { type: "text", name: "headline", label: "Headline" } as never,
        ],
      },
      "headline",
      { id: "p1", headline: "   ", slug: SLUG }
    );
    expect(screen.getByText("Untitled")).toBeInTheDocument();
  });

  it("shows a title that is there", () => {
    drawTitleCell(
      {
        slug: "posts",
        fields: [{ type: "text", name: "title", label: "Title" } as never],
      },
      "title",
      { id: "p1", title: "Spring launch" }
    );
    expect(screen.getByText("Spring launch")).toBeInTheDocument();
    expect(screen.queryByText("Untitled")).toBeNull();
  });
});
