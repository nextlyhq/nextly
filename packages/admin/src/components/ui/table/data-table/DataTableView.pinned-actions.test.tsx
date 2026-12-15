/**
 * A row's actions stay in view at the table's right edge: a table wider than
 * its box scrolls across under them, so the ⋯ of every row is reachable
 * without scrolling sideways first. The head's cell above them is pinned with
 * them. jsdom lays nothing out, so the pinning is read from the cells' mark,
 * which the admin's stylesheet makes sticky.
 */
import { describe, expect, it } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import { DataTableView } from "./DataTableView";
import type { NextlyColumn } from "./types";

interface Row extends Record<string, unknown> {
  id: string;
  name: string;
}

const rows: Row[] = [
  { id: "1", name: "Feature card" },
  { id: "2", name: "Site header" },
];
const columns: NextlyColumn<Row>[] = [{ name: "name", header: "Name" }];
const rowActions = () => [{ id: "edit", label: "Edit", onSelect: () => {} }];

describe("a row's actions at the table's right edge", () => {
  it("pins each row's actions cell, and the head's cell above them", () => {
    render(
      <DataTableView columns={columns} rows={rows} rowActions={rowActions} />
    );
    const table = within(screen.getByRole("table"));
    for (const trigger of table.getAllByRole("button", {
      name: /^Actions for /,
    })) {
      expect(trigger.closest("td")).toHaveAttribute("data-pinned", "end");
    }
    const head = screen.getByRole("table").querySelectorAll("thead th");
    expect(head[head.length - 1]).toHaveAttribute("data-pinned", "end");
  });

  it("pins nothing on a table without row actions", () => {
    render(<DataTableView columns={columns} rows={rows} />);
    expect(
      screen.getByRole("table").querySelector("[data-pinned]")
    ).toBeNull();
  });
});
