/**
 * A plugin's holds on the list's Delete: asked once for the rows shown, a
 * held row's Delete drawn disabled with the plugin's reason, and Delete
 * selected held whenever a held row is among the selection.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import type { EntryHolds } from "@admin/lib/plugins/action-holds";

import { EntryTable } from "../EntryTable";
import type { CollectionForColumns } from "../EntryTableColumns";

const { asked, holds } = vi.hoisted(() => ({
  asked: [] as (readonly string[])[],
  holds: { current: new Map<string, EntryHolds>() },
}));
vi.mock("@admin/lib/plugins/action-holds", () => ({
  useActionHolds: (_collection: string, ids: readonly string[]) => {
    asked.push(ids);
    return holds.current;
  },
}));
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

const things: CollectionForColumns = {
  slug: "things",
  label: "Things",
  fields: [{ type: "text", name: "title", label: "Title" } as never],
};

const REASON = "Choose another one first.";

const FIRST_PAGE = [
  { id: "t1", title: "First" },
  { id: "t2", title: "Second" },
];

function table_(onDelete = vi.fn(), entries = FIRST_PAGE) {
  return (
    <EntryTable
      collection={things}
      entries={entries}
      pagination={{ page: 0, limit: 10, total: 2, totalPages: 1 }}
      onPageChange={vi.fn()}
      onLimitChange={vi.fn()}
      onSortChange={vi.fn()}
      onSearchChange={vi.fn()}
      onEdit={vi.fn()}
      entryHref={id => `/admin/collections/things/${id}`}
      onDelete={onDelete}
      onBulkDelete={vi.fn()}
    />
  );
}

function renderTable(onDelete = vi.fn()) {
  return render(table_(onDelete));
}

const table = () =>
  within(screen.getByRole("table", { name: "Entries table" }));

beforeEach(() => {
  asked.length = 0;
  holds.current = new Map([["t1", { delete: REASON }]]);
});

describe("EntryTable — a plugin's holds on Delete", () => {
  it("asks about the rows shown in one read", () => {
    renderTable();
    expect(asked.at(-1)).toEqual(["t1", "t2"]);
  });

  it("draws a held row's Delete disabled, with the plugin's reason", async () => {
    const onDelete = vi.fn();
    renderTable(onDelete);
    const user = userEvent.setup();
    await user.click(
      table().getAllByRole("button", { name: /^Actions for / })[0]
    );
    const item = await screen.findByRole("menuitem", { name: /Delete/ });
    expect(item).toHaveAttribute("data-disabled");
    expect(within(item).getByText(REASON)).toBeInTheDocument();
  });

  it("leaves another row's Delete as it is", async () => {
    renderTable();
    const user = userEvent.setup();
    await user.click(
      table().getAllByRole("button", { name: /^Actions for / })[1]
    );
    const item = await screen.findByRole("menuitem", { name: /Delete/ });
    expect(item).not.toHaveAttribute("data-disabled");
  });

  it("holds Delete selected while a held row is selected, saying why", async () => {
    renderTable();
    const user = userEvent.setup();
    await user.click(table().getAllByRole("checkbox")[1]);
    expect(
      screen.getByRole("button", { name: /Delete selected/ })
    ).toBeDisabled();
    expect(screen.getByText(REASON)).toBeInTheDocument();
  });

  it("keeps Delete selected held for a held row selected on another page", async () => {
    const view = renderTable();
    const user = userEvent.setup();
    await user.click(table().getAllByRole("checkbox")[1]);
    // The next page: t1 stays selected, off screen, and is still asked about.
    view.rerender(
      table_(vi.fn(), [
        { id: "t3", title: "Third" },
        { id: "t4", title: "Fourth" },
      ])
    );
    expect(asked.at(-1)).toEqual(["t3", "t4", "t1"]);
    expect(
      screen.getByRole("button", { name: /Delete selected/ })
    ).toBeDisabled();
  });

  it("asks only about the rows shown while the selection is among them", async () => {
    renderTable();
    const user = userEvent.setup();
    await user.click(table().getAllByRole("checkbox")[1]);
    expect(asked.at(-1)).toEqual(["t1", "t2"]);
  });
});
