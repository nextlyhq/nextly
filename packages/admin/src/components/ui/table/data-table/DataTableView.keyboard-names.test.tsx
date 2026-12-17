/**
 * What a keyboard and a screen reader meet in a list beyond its rows' ways in:
 * each row's actions button is named for its row, so a list of twenty does
 * not read "Row actions" twenty times, and the box the table scrolls across
 * in is a named stop in the tab order while, and only while, it scrolls.
 *
 * @module components/ui/table/data-table/DataTableView.keyboard-names.test
 */
import { act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import { DataTableView } from "./DataTableView";
import type { NextlyColumn } from "./types";

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

interface Row extends Record<string, unknown> {
  id: string;
  title: string;
  status: string;
}

const rows: Row[] = [
  { id: "1", title: "First post", status: "draft" },
  { id: "2", title: "Second post", status: "published" },
];

const columns: NextlyColumn<Row>[] = [
  { name: "status", header: "Status" },
  { name: "title", header: "Title" },
];

const rowActions = () => [
  { id: "edit", label: "Edit", onSelect: () => undefined },
];

/** The desktop table (both views render in jsdom). */
const table = () => within(screen.getByRole("table"));

/** The narrow-width row cards. */
const cards = () => [
  ...document.querySelectorAll<HTMLElement>('[data-slot^="card."]'),
];

describe("a row's actions button", () => {
  it("is named for its row's primary column, in the table and the cards", () => {
    render(
      <DataTableView
        columns={columns}
        rows={rows}
        primaryColumn="title"
        rowActions={rowActions}
      />
    );

    // The primary column, not the first: the status column comes first here.
    expect(
      table().queryAllByRole("button", { name: "Row actions" })
    ).toHaveLength(0);
    expect(
      table().getByRole("button", { name: "Actions for First post" })
    ).toBeInTheDocument();
    expect(
      table().getByRole("button", { name: "Actions for Second post" })
    ).toBeInTheDocument();
    expect(cards()).toHaveLength(2);
    expect(
      within(cards()[1]!).getByRole("button", {
        name: "Actions for Second post",
      })
    ).toBeInTheDocument();
  });

  it("takes the page's own name when it gives one", () => {
    render(
      <DataTableView
        columns={columns}
        rows={rows}
        rowActions={rowActions}
        rowActionsLabel={row => `Manage ${row.title}`}
      />
    );
    expect(
      table().getByRole("button", { name: "Manage Second post" })
    ).toBeInTheDocument();
    expect(table().queryByRole("button", { name: /^Actions for/ })).toBeNull();
  });

  it("keeps its name once its menu has been built", async () => {
    const user = userEvent.setup();
    render(
      <DataTableView
        columns={columns}
        rows={rows}
        primaryColumn="title"
        rowActions={rowActions}
      />
    );

    await user.click(
      table().getByRole("button", { name: "Actions for First post" })
    );
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");

    const button = table().getByRole("button", {
      name: "Actions for First post",
    });
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    expect(button).toHaveFocus();
  });
});

/**
 * The widths the table's scroll box reports, the box found as the one whose
 * content starts with the table. jsdom lays nothing out, so every other
 * element reads 0 as it always does here.
 */
function setScrollBoxWidths(content: number, box: number): () => void {
  const saved = (["scrollWidth", "clientWidth"] as const).map(key => [
    key,
    Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
  ]) as [string, PropertyDescriptor | undefined][];
  const isScrollBox = (element: HTMLElement) =>
    element.firstElementChild?.firstElementChild?.tagName === "TABLE";
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isScrollBox(this) ? content : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isScrollBox(this) ? box : 0;
    },
  });
  return () => {
    for (const [key, descriptor] of saved) {
      if (descriptor)
        Object.defineProperty(HTMLElement.prototype, key, descriptor);
    }
  };
}

/**
 * A ResizeObserver that reports a resize only to the observers watching the
 * element that resized, as the browser does. `resize(element)` stands for
 * that element changing size; an observer that never called `observe` on it,
 * or has since disconnected, hears nothing.
 */
function observeResizes(): (element: Element) => void {
  const observers = new Set<{
    callback: ResizeObserverCallback;
    targets: Set<Element>;
  }>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly watching: {
        callback: ResizeObserverCallback;
        targets: Set<Element>;
      };
      constructor(callback: ResizeObserverCallback) {
        this.watching = { callback, targets: new Set() };
        observers.add(this.watching);
      }
      observe(target: Element) {
        this.watching.targets.add(target);
      }
      unobserve(target: Element) {
        this.watching.targets.delete(target);
      }
      disconnect() {
        this.watching.targets.clear();
      }
    }
  );
  return element =>
    act(() => {
      for (const { callback, targets } of observers) {
        if (!targets.has(element)) continue;
        callback(
          [{ target: element } as ResizeObserverEntry],
          {} as ResizeObserver
        );
      }
    });
}

describe("the box the table scrolls across in", () => {
  let restoreWidths: (() => void) | undefined;
  afterEach(() => {
    restoreWidths?.();
    restoreWidths = undefined;
    vi.unstubAllGlobals();
  });

  const scrollBox = () =>
    screen.getByRole("table").parentElement!.parentElement!;

  it("is a named region in the tab order while the table is wider than it", () => {
    restoreWidths = setScrollBoxWidths(1200, 600);
    render(<DataTableView columns={columns} rows={rows} ariaLabel="Posts" />);

    const region = screen.getByRole("region", { name: "Posts" });
    expect(region).toBe(scrollBox());
    expect(region).toHaveAttribute("tabindex", "0");
  });

  it("lays its focus ring over the rows only while the box has keyboard focus", () => {
    // The ring is a layer the size of the box. Left in place while unfocused,
    // it lay over every cell, and axe could not tell any cell's background
    // ("overlapped by another element"), so no row's contrast was checked.
    restoreWidths = setScrollBoxWidths(1200, 600);
    render(<DataTableView columns={columns} rows={rows} ariaLabel="Posts" />);

    const ring = scrollBox().nextElementSibling;
    expect(ring).toHaveAttribute("aria-hidden", "true");
    // Out of the layout until the box takes keyboard focus, then drawn.
    expect(ring).toHaveClass("hidden", "peer-focus-visible:block");
    expect(ring).toHaveClass("peer-focus-visible:outline-ring");
  });

  it("is no stop and no region while the table fits", () => {
    restoreWidths = setScrollBoxWidths(600, 600);
    render(<DataTableView columns={columns} rows={rows} ariaLabel="Posts" />);

    expect(screen.queryByRole("region", { name: "Posts" })).toBeNull();
    expect(scrollBox()).not.toHaveAttribute("tabindex");
    expect(scrollBox()).not.toHaveAttribute("role");
  });

  it("becomes one when the box narrows under the table, and stops when it widens", () => {
    const resize = observeResizes();
    restoreWidths = setScrollBoxWidths(1200, 1200);
    render(<DataTableView columns={columns} rows={rows} ariaLabel="Posts" />);
    expect(scrollBox()).not.toHaveAttribute("tabindex");

    // The box narrows (a sidebar opens); the table keeps its width.
    restoreWidths();
    restoreWidths = setScrollBoxWidths(1200, 600);
    resize(scrollBox());
    expect(screen.getByRole("region", { name: "Posts" })).toHaveAttribute(
      "tabindex",
      "0"
    );

    restoreWidths();
    restoreWidths = setScrollBoxWidths(1200, 1200);
    resize(scrollBox());
    expect(scrollBox()).not.toHaveAttribute("tabindex");
  });

  it("becomes one when the table widens in a box that keeps its width, and stops when it narrows", () => {
    const resize = observeResizes();
    restoreWidths = setScrollBoxWidths(600, 600);
    render(<DataTableView columns={columns} rows={rows} ariaLabel="Posts" />);
    expect(scrollBox()).not.toHaveAttribute("tabindex");

    // Rows arrive with wider content: only the table changes size.
    restoreWidths();
    restoreWidths = setScrollBoxWidths(1200, 600);
    resize(screen.getByRole("table"));
    expect(screen.getByRole("region", { name: "Posts" })).toHaveAttribute(
      "tabindex",
      "0"
    );

    restoreWidths();
    restoreWidths = setScrollBoxWidths(600, 600);
    resize(screen.getByRole("table"));
    expect(scrollBox()).not.toHaveAttribute("tabindex");
  });
});
