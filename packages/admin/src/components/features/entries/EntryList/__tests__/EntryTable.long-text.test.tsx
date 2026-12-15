/**
 * A list's title and address cells are capped: past the cap a long title or
 * slug is cut with "…" and its whole text is in a tooltip, so a list with its
 * default columns fits a narrow window without scrolling across. A short one
 * shows whole; its tooltip says the same, since the cell cannot know where
 * the browser cuts it.
 */
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import {
  CAPPED_ADDRESS_CELL,
  CAPPED_TITLE_CELL,
  LIST_TABLE,
  SHRINKING_COLUMN,
} from "@admin/components/ui/table/data-table/row-actions";
import { formatDateWithAdminTimezone } from "@admin/hooks/useAdminDateFormatter";

import { EntryTable } from "../EntryTable";
import { DateTimeText } from "../EntryTableCell";
import type { CollectionForColumns } from "../EntryTableColumns";

vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: false,
    locales: [],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));

const pages: CollectionForColumns = {
  slug: "pages",
  label: "Pages",
  fields: [
    { type: "text", name: "title", label: "Title" } as never,
    { type: "text", name: "summary", label: "Summary" } as never,
  ],
  admin: { defaultColumns: ["title", "slug", "summary"] } as never,
};

const LONG_TITLE =
  "A very long page title that goes on and on, well past what any list column should be asked to hold at once";
const LONG_SLUG =
  "a-very-long-page-address-that-goes-on-and-on-well-past-what-any-list-column-should-hold";

function table(
  entries: Record<string, unknown>[],
  collection: CollectionForColumns = pages,
  titleMarks?: (row: Record<string, unknown>) => ReactNode
) {
  const view = render(
    <EntryTable
      collection={collection}
      entries={entries}
      pagination={{ page: 0, limit: 10, total: 1, totalPages: 1 }}
      onPageChange={vi.fn()}
      onLimitChange={vi.fn()}
      onSortChange={vi.fn()}
      onSearchChange={vi.fn()}
      onEdit={vi.fn()}
      entryHref={id => `/admin/collections/pages/${id}`}
      onDelete={vi.fn()}
      onBulkDelete={vi.fn()}
      onBulkPublish={vi.fn()}
      onBulkUnpublish={vi.fn()}
      {...(titleMarks === undefined ? {} : { titleMarks })}
    />
  );
  return Object.assign(
    within(screen.getByRole("table", { name: "Entries table" })),
    { rerender: view.rerender }
  );
}

/** Queries scoped to the entries table. */
type Rows = ReturnType<typeof within>;

/**
 * The capped box a cell's text is drawn in, or null where it has none. Read
 * inside the table, since the list draws each row a second time for narrow
 * screens.
 */
function cappedBox(rows: Rows, text: string): HTMLElement | null {
  return rows
    .getByText(text)
    .closest("[data-capped-text]") as HTMLElement | null;
}

describe("EntryTable — long titles and addresses", () => {
  it("cuts a long title and slug with an ellipsis, holding the whole text in a tooltip", () => {
    const rows = table([{ id: "p1", title: LONG_TITLE, slug: LONG_SLUG }]);
    // The whole text is drawn, and CSS cuts it ("…") at the cap.
    expect(rows.getByRole("link", { name: LONG_TITLE })).toBeTruthy();
    // Each in its own box, a block held to its width, so the cap holds.
    for (const [text, cap] of [
      [LONG_TITLE, CAPPED_TITLE_CELL],
      [LONG_SLUG, CAPPED_ADDRESS_CELL],
    ] as const) {
      const box = cappedBox(rows, text);
      expect(box?.className).toBe(cap);
      expect(box?.getAttribute("title")).toBe(text);
    }
  });

  it("shows a short title and slug whole, still capped, with the same tooltip", () => {
    const rows = table([{ id: "p1", title: "Home", slug: "home" }]);
    expect(cappedBox(rows, "Home")?.getAttribute("title")).toBe("Home");
    expect(cappedBox(rows, "home")?.getAttribute("title")).toBe("home");
  });

  it("leaves other columns as they are", () => {
    const rows = table([
      { id: "p1", title: "Home", slug: "home", summary: "Short" },
    ]);
    expect(cappedBox(rows, "Short")).toBeNull();
  });
});

describe("a long text cell", () => {
  it("draws its whole text, cut by CSS with a real ellipsis, never three dots", () => {
    const summary = "s".repeat(120);
    const rows = table([{ id: "p1", title: "Home", slug: "home", summary }]);
    const cell = rows.getByText(summary);
    expect(cell.className).toMatch(/\btruncate\b/);
    expect(cell.getAttribute("title")).toBe(summary);
    expect(screen.queryByText(/\.\.\.$/)).toBeNull();
  });
});

describe("a short text cell", () => {
  it("holds its whole text in its tooltip too, since wide letters can be cut sooner", () => {
    // Seventy capitals are wider than seventy zeros, the 80ch cap's measure.
    const summary = "W".repeat(70);
    const rows = table([{ id: "p1", title: "Home", slug: "home", summary }]);
    expect(rows.getByText(summary).getAttribute("title")).toBe(summary);
  });
});

describe("a capped cell's tooltip", () => {
  it("follows the title drawn, when the title changes", () => {
    const rows = table([{ id: "p1", title: "Home", slug: "home" }]);
    rows.rerender(
      <EntryTable
        collection={pages}
        entries={[{ id: "p1", title: "Welcome home", slug: "home" }]}
        pagination={{ page: 0, limit: 10, total: 1, totalPages: 1 }}
        onPageChange={vi.fn()}
        onLimitChange={vi.fn()}
        onSortChange={vi.fn()}
        onSearchChange={vi.fn()}
        onEdit={vi.fn()}
        entryHref={id => `/admin/collections/pages/${id}`}
        onDelete={vi.fn()}
        onBulkDelete={vi.fn()}
        onBulkPublish={vi.fn()}
        onBulkUnpublish={vi.fn()}
      />
    );
    const after = within(screen.getByRole("table", { name: "Entries table" }));
    expect(cappedBox(after, "Welcome home")?.getAttribute("title")).toBe(
      "Welcome home"
    );
  });
});

describe("a title column that is not text", () => {
  it("is left as it is, with no cap to clip it", () => {
    // Titled by a yes/no field: its cell is a checkbox mark, not a line of
    // text a cap could cut.
    const flags: CollectionForColumns = {
      slug: "flags",
      label: "Flags",
      fields: [{ type: "checkbox", name: "live", label: "Live" } as never],
      admin: { useAsTitle: "live", defaultColumns: ["live", "slug"] } as never,
    };
    const rows = table([{ id: "f1", live: true, slug: "on" }], flags);
    const capped = screen
      .getByRole("table", { name: "Entries table" })
      .querySelectorAll("[data-capped-text]");
    expect(capped).toHaveLength(1);
    expect(cappedBox(rows, "on")?.className).toBe(CAPPED_ADDRESS_CELL);
  });
});

describe("a list in a narrow window", () => {
  /** The head and the cells of the column headed `name`. */
  function column(rows: Rows, name: string) {
    const head = rows.getByRole("columnheader", { name });
    const index = [...(head.parentElement?.children ?? [])].indexOf(head);
    const cells = rows
      .getAllByRole("row")
      .slice(1)
      .map((row: HTMLElement) => row.children[index] as HTMLElement);
    return { head, cells };
  }

  it("lets the title and address columns give way, and only those", () => {
    const rows = table([{ id: "p1", title: LONG_TITLE, slug: LONG_SLUG }]);
    for (const [name, share] of [
      ["Title", SHRINKING_COLUMN.title],
      ["Address", SHRINKING_COLUMN.address],
    ] as const) {
      const { head, cells } = column(rows, name);
      expect(head.className).toContain(share);
      expect(cells[0]?.className).toContain(share);
    }
    const summary = column(rows, "Summary");
    for (const share of Object.values(SHRINKING_COLUMN)) {
      expect(summary.head.className).not.toContain(share);
      expect(summary.cells[0]?.className).not.toContain(share);
    }
  });

  it("holds a title with marks beside it to its cell, the marks included", () => {
    const rows = table(
      [{ id: "p1", title: LONG_TITLE, slug: LONG_SLUG }],
      pages,
      () => <span>Homepage</span>
    );
    const box = cappedBox(rows, LONG_TITLE);
    const cell = box?.closest("td");
    expect(cell?.textContent).toContain("Homepage");
    // Every box between the title and its cell that is as wide as its
    // content is held to the cell: one that is not draws the title over the
    // next column once this one gives way.
    const sizedByContent: string[][] = [];
    for (
      let at = box?.parentElement;
      at && at !== cell;
      at = at.parentElement
    ) {
      const classes = at.className.split(" ");
      if (classes.includes("inline-flex") || classes.includes("w-fit")) {
        sizedByContent.push(classes);
      }
    }
    // The row of title and marks, and the row's link around it.
    expect(sizedByContent).toHaveLength(2);
    for (const classes of sizedByContent) {
      expect(classes).toContain("max-w-full");
    }
  });

  it("is never held at its content's width, and keeps every head on one line", () => {
    table([{ id: "p1", title: LONG_TITLE, slug: LONG_SLUG }]);
    const grid = screen.getByRole("table", { name: "Entries table" });
    // A table held at its content's width can't let a column give way.
    expect(LIST_TABLE.split(" ")).not.toContain("min-w-max");
    expect(grid.className).toContain(LIST_TABLE);
    expect(LIST_TABLE).toContain("[&_th]:whitespace-nowrap");
  });

  it("breaks a created date between its date and its time, and nowhere else", () => {
    const created = "2026-12-15T05:42:00.000Z";
    const rows = table(
      [{ id: "p1", title: "Home", slug: "home", createdAt: created }],
      {
        ...pages,
        admin: { defaultColumns: ["title", "createdAt"] } as never,
      }
    );
    const whole = formatDateWithAdminTimezone(
      created,
      {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      },
      "-"
    );
    const date = formatDateWithAdminTimezone(
      created,
      { year: "numeric", month: "short", day: "numeric" },
      "-"
    );
    const cell = column(rows, "Created").cells[0];
    // The same words as before, as two parts each kept whole.
    expect(cell?.textContent).toBe(whole);
    const parts = [...(cell?.querySelectorAll(".whitespace-nowrap") ?? [])];
    expect(parts.map(part => part.textContent)).toEqual([
      date,
      whole.slice(date.length + 1),
    ]);
  });
});

describe("DateTimeText", () => {
  it("keeps a moment whose text does not start with its date whole, on one line", () => {
    render(<DateTimeText text="15/12 05:42" date="Dec 15, 2026" />);
    const whole = screen.getByText("15/12 05:42");
    expect(whole.className).toContain("whitespace-nowrap");
  });
});
