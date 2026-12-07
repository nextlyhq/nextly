/**
 * A row's action menu is built only when it is opened. Before then each row
 * draws its button alone: in place, named for its row, announced as
 * opening a menu, and opening it by a click, Enter, Space or Arrow Down as the
 * menu did when it was built up front. A long list therefore mounts no menu
 * until the person opens one, and then exactly that one, complete.
 */
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import { DataTableView } from "./DataTableView";
import type { NextlyColumn } from "./types";

// Counts the item menus mounted, by wrapping the shared menu's root: one per
// menu built, whether or not it is open.
const { mounted } = vi.hoisted(() => ({ mounted: { count: 0 } }));
vi.mock("@nextlyhq/ui", async importOriginal => {
  const ui = await importOriginal<typeof import("@nextlyhq/ui")>();
  function CountedDropdownMenu(props: Parameters<typeof ui.DropdownMenu>[0]) {
    useEffect(() => {
      mounted.count += 1;
      return () => {
        mounted.count -= 1;
      };
    }, []);
    return <ui.DropdownMenu {...props} />;
  }
  return { ...ui, DropdownMenu: CountedDropdownMenu };
});

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

interface Row extends Record<string, unknown> {
  id: string;
  name: string;
}

const rows: Row[] = Array.from({ length: 24 }, (_, i) => ({
  id: String(i + 1),
  name: `Item ${i + 1}`,
}));
const columns: NextlyColumn<Row>[] = [{ name: "name", header: "Name" }];

const onSelect = vi.fn();
const rowActions = (row: Row) => [
  { id: "edit", label: "Edit", onSelect: () => onSelect("edit", row.id) },
  { id: "move", label: "Move", onSelect: () => onSelect("move", row.id) },
  {
    id: "delete",
    label: "Delete",
    destructive: true,
    onSelect: () => onSelect("delete", row.id),
  },
];

/** The desktop table; the cards render beside it in jsdom. */
const table = () => within(screen.getByRole("table"));
const triggers = () =>
  table().getAllByRole("button", { name: /^Actions for / });

describe("a row's action menu, built when it opens", () => {
  beforeEach(() => {
    mounted.count = 0;
    onSelect.mockClear();
  });

  it("mounts no menu for a page of 24 rows until one is opened, then that one, complete", async () => {
    const user = userEvent.setup();
    render(
      <DataTableView columns={columns} rows={rows} rowActions={rowActions} />
    );

    expect(triggers()).toHaveLength(24);
    expect(mounted.count).toBe(0);
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(triggers()[4]);

    expect(mounted.count).toBe(1);
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual(["Edit", "Move", "Delete"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Move" }));
    expect(onSelect).toHaveBeenCalledWith("move", "5");
  });

  it("names its button and announces it as opening a menu before it is built", () => {
    render(
      <DataTableView columns={columns} rows={rows} rowActions={rowActions} />
    );
    const button = triggers()[0];
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveAttribute("type", "button");
  });

  it.each([
    ["Enter", "{Enter}"],
    ["Space", " "],
    ["Arrow Down", "{ArrowDown}"],
  ])(
    "opens from the keyboard by %s, on its first item, and Escape gives focus back",
    async (_name, keys) => {
      const user = userEvent.setup();
      render(
        <DataTableView columns={columns} rows={rows} rowActions={rowActions} />
      );

      triggers()[2].focus();
      await user.keyboard(keys);

      const menu = await screen.findByRole("menu");
      expect(
        within(menu).getByRole("menuitem", { name: "Edit" })
      ).toHaveFocus();
      expect(triggers()[2]).toHaveAttribute("aria-expanded", "true");

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(triggers()[2]).toHaveFocus();
      expect(triggers()[2]).toHaveAttribute("aria-expanded", "false");
    }
  );

  it("opens again, as before, once it has been built", async () => {
    const user = userEvent.setup();
    render(
      <DataTableView columns={columns} rows={rows} rowActions={rowActions} />
    );

    await user.click(triggers()[0]);
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await user.click(triggers()[0]);

    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(mounted.count).toBe(1);
  });

  it("draws no button for a row with no action to offer", () => {
    render(
      <DataTableView
        columns={columns}
        rows={rows}
        rowActions={row => (row.id === "1" ? [] : rowActions(row))}
      />
    );
    expect(triggers()).toHaveLength(23);
  });
});

describe("a row action that can't run on a row", () => {
  it("is drawn disabled with its reason under it", async () => {
    render(
      <DataTableView
        columns={columns}
        rows={rows.slice(0, 1)}
        rowActions={() => [
          {
            id: "delete",
            label: "Delete",
            destructive: true,
            disabledReason: () => "Choose another one first.",
            onSelect: () => onSelect("delete", "1"),
          },
        ]}
      />
    );
    await userEvent.click(
      table().getByRole("button", { name: /^Actions for / })
    );
    const item = await screen.findByRole("menuitem", { name: /Delete/ });
    expect(item).toHaveAttribute("data-disabled");
    expect(
      within(item).getByText("Choose another one first.")
    ).toBeInTheDocument();
  });
});

describe("a destructive row action", () => {
  it("is set apart from the actions before it by a divider", async () => {
    render(
      <DataTableView
        columns={columns}
        rows={rows.slice(0, 1)}
        rowActions={() => [
          { id: "edit", label: "Edit", onSelect: () => onSelect("edit", "1") },
          {
            id: "delete",
            label: "Delete",
            destructive: true,
            onSelect: () => onSelect("delete", "1"),
          },
        ]}
      />
    );
    await userEvent.click(
      table().getByRole("button", { name: /^Actions for / })
    );
    const menu = await screen.findByRole("menu");
    const parts = [...menu.children].map(part =>
      part.getAttribute("role") === "separator" ? "|" : (part.textContent ?? "")
    );
    expect(parts).toEqual(["Edit", "|", "Delete"]);
  });
});
