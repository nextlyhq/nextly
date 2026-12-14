/**
 * A list's title and address cells are capped: past the cap a long title or
 * slug is cut with "…" and its whole text is in a tooltip, so a list with its
 * default columns fits a narrow window without scrolling across. A short one
 * shows whole; its tooltip says the same, since the cell cannot know where
 * the browser cuts it.
 */
import { describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";

import { EntryTable } from "../EntryTable";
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

function table(entries: Record<string, unknown>[]) {
  render(
    <EntryTable
      collection={pages}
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
    />
  );
  return within(screen.getByRole("table", { name: "Entries table" }));
}

/** What `table` returns: queries scoped to the entries table. */
type Rows = ReturnType<typeof table>;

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
    for (const text of [LONG_TITLE, LONG_SLUG]) {
      const box = cappedBox(rows, text);
      expect(box).not.toBeNull();
      expect(box?.className).toMatch(/\btruncate\b/);
      expect(box?.className).toMatch(/\bmax-w-/);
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
