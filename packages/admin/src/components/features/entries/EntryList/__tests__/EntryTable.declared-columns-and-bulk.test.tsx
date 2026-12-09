/**
 * Plugins' declared columns and bulk actions in the entry table: columns drawn
 * after the collection's own, in the order delivered, a field column through
 * the field's own cell and a component column one cell at a time, each behind
 * its own boundary; bulk actions offered in the bulk bar on a selection, run
 * with the rows selected.
 *
 * The real table and bulk bar, as the offered-actions test renders them; only
 * the permission answers are stubbed.
 */
import userEvent from "@testing-library/user-event";
import type { DeliveredAdminEntry } from "nextly/config";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen, within } from "@admin/__tests__/utils";
import { registerComponent } from "@admin/lib/plugins/component-registry";

import { declaredColumns, declaredTitleMarks } from "../declared-columns";
import { EntryTable, type EntryTableProps } from "../EntryTable";
import type { CollectionForColumns } from "../EntryTableColumns";

/** The permissions the reader holds. */
const held = vi.hoisted(() => ({ slugs: ["delete-posts"] as string[] }));
vi.mock("@admin/hooks/useCan", () => ({
  // Deleting is allowed, so rows can be selected and the bulk bar shows.
  useCan: (slug: string) => held.slugs.includes(slug),
}));
afterEach(() => {
  held.slugs = ["delete-posts"];
});
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: false,
    locales: [],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));

const posts: CollectionForColumns = {
  slug: "posts",
  label: "Posts",
  status: true,
  fields: [
    { type: "text", name: "title", label: "Title" } as never,
    { type: "text", name: "excerpt", label: "Excerpt" } as never,
  ],
};
const CONTEXT = { userId: "u1", collection: "posts" };

const CELL = "@acme/a/admin#Cell";
registerComponent(CELL, ((props: { row: { id: string } }) => {
  if (props.row.id === "p1") throw new Error("this cell failed to draw");
  return <span>plugin cell {props.row.id}</span>;
}) as never);

const CONTROL_CELL = "@acme/a/admin#ControlCell";
const pressed = vi.fn();
registerComponent(CONTROL_CELL, ((props: { row: { id: string } }) => (
  <span>
    text of {props.row.id}{" "}
    <button type="button" onClick={() => pressed(props.row.id)}>
      Act on {props.row.id}
    </button>
  </span>
)) as never);

const PORTAL_CELL = "@acme/a/admin#PortalCell";
registerComponent(PORTAL_CELL, ((props: { row: { id: string } }) =>
  // What a menu or popover does: drawn elsewhere in the page.
  createPortal(
    <button type="button" onClick={() => pressed(props.row.id)}>
      Menu item for {props.row.id}
    </button>,
    document.body
  )) as never);

function column(id: string, label: string, extra: object): DeliveredAdminEntry {
  return {
    plugin: "@acme/a",
    id,
    kind: "column",
    label,
    ...extra,
  } as DeliveredAdminEntry;
}

function renderTable(props: Partial<EntryTableProps> = {}): void {
  render(
    <EntryTable
      collection={posts}
      entries={[
        { id: "p1", title: "First", excerpt: "One" },
        { id: "p2", title: "Second", excerpt: "Two" },
      ]}
      pagination={{ page: 0, limit: 10, total: 2, totalPages: 1 }}
      onPageChange={vi.fn()}
      onLimitChange={vi.fn()}
      onSortChange={vi.fn()}
      onSearchChange={vi.fn()}
      onEdit={vi.fn()}
      entryHref={id => `/admin/collections/posts/${id}`}
      onDelete={vi.fn()}
      onBulkDelete={vi.fn()}
      {...props}
    />
  );
}

const table = () =>
  within(screen.getByRole("table", { name: "Entries table" }));

describe("the entry table's declared columns", () => {
  it("a declared column appears in order", () => {
    // Delivered component first, field second: drawn as sent, after the
    // collection's own columns.
    renderTable({
      declaredColumns: declaredColumns(
        [
          column("acme-a.cell", "Fixture: cell", { component: CELL }),
          column("acme-a.excerpt", "Fixture: excerpt", { field: "excerpt" }),
        ],
        posts,
        CONTEXT
      ),
    });

    const headers = table()
      .getAllByRole("columnheader")
      .map(header => header.textContent?.trim() ?? "");
    const at = (label: string) => headers.indexOf(label);
    expect(at("Fixture: cell")).toBeGreaterThan(at("Title"));
    expect(at("Fixture: excerpt")).toBe(at("Fixture: cell") + 1);
    // The field column draws the field's value through the field's own cell.
    expect(table().getAllByText("Two").length).toBeGreaterThan(0);
  });

  it("a column declared beside the title is drawn in the title's cell, not as a column", () => {
    const MARK = "@acme/a/admin#Mark";
    registerComponent(MARK, ((props: { row: { id: string } }) =>
      props.row.id === "p2" ? <span>Featured</span> : null) as never);
    const delivered = [
      column("acme-a.mark", "Fixture: mark", {
        component: MARK,
        beside: "title",
      }),
    ];
    const marks = declaredTitleMarks(delivered, CONTEXT);
    renderTable({
      declaredColumns: declaredColumns(delivered, posts, CONTEXT),
      ...(marks === undefined ? {} : { titleMarks: marks }),
    });
    const headers = table()
      .getAllByRole("columnheader")
      .map(header => header.textContent?.trim() ?? "");
    expect(headers).not.toContain("Fixture: mark");
    const second = table().getByText("Second").closest("td");
    expect(second?.textContent).toContain("Featured");
    const first = table().getByText("First").closest("td");
    expect(first?.textContent).not.toContain("Featured");
  });

  it("a throwing cell draws its fallback in that cell only", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderTable({
      declaredColumns: declaredColumns(
        [column("acme-a.cell", "Fixture: cell", { component: CELL })],
        posts,
        CONTEXT
      ),
    });

    // The second row's cell draws; the first row's failed alone, its own
    // fallback naming the component, and the rest of the row stands.
    expect(table().getByText("plugin cell p2")).toBeTruthy();
    expect(table().queryByText("plugin cell p1")).toBeNull();
    expect(table().getByText(CELL, { exact: false })).toBeTruthy();
    expect(table().getByText("First")).toBeTruthy();
  });
});

describe("the entry table's declared columns, beside the row", () => {
  it("a control in a cell runs without opening the row's entry", async () => {
    const user = userEvent.setup();
    window.history.pushState(null, "", "/admin/collections/posts");
    renderTable({
      declaredColumns: declaredColumns(
        [
          column("acme-a.control", "Fixture: control", {
            component: CONTROL_CELL,
          }),
        ],
        posts,
        CONTEXT
      ),
    });

    await user.click(table().getByRole("button", { name: "Act on p2" }));
    expect(pressed).toHaveBeenCalledWith("p2");
    expect(window.location.pathname).toBe("/admin/collections/posts");
    // Enter on the focused control stays in the cell too.
    fireEvent.keyDown(table().getByRole("button", { name: "Act on p2" }), {
      key: "Enter",
    });
    expect(window.location.pathname).toBe("/admin/collections/posts");

    // The cell's plain text is the row's: a click there opens the entry.
    await user.click(table().getByText("text of p2", { exact: false }));
    expect(window.location.pathname).toBe("/admin/collections/posts/p2");
  });

  it("a control the cell draws elsewhere through a portal runs without opening the row's entry", async () => {
    const user = userEvent.setup();
    window.history.pushState(null, "", "/admin/collections/posts");
    renderTable({
      declaredColumns: declaredColumns(
        [column("acme-a.menu", "Fixture: menu", { component: PORTAL_CELL })],
        posts,
        CONTEXT
      ),
    });

    // The table and the narrow screens' cards both draw the cell: the first.
    await user.click(
      screen.getAllByRole("button", { name: "Menu item for p2" })[0]!
    );
    expect(pressed).toHaveBeenCalledWith("p2");
    expect(window.location.pathname).toBe("/admin/collections/posts");
  });

  it("a declared column is drawn but not offered in the column chooser", async () => {
    const user = userEvent.setup();
    renderTable({
      columnsControl: {
        columns: [],
        isColumnVisible: () => true,
        onToggleColumn: vi.fn(),
      },
      declaredColumns: declaredColumns(
        [column("acme-a.cell", "Fixture: cell", { component: CELL })],
        posts,
        CONTEXT
      ),
    });

    expect(
      table().getByRole("columnheader", { name: "Fixture: cell" })
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /columns/i }));
    const offered = screen
      .getAllByRole("menuitemcheckbox")
      .map(item => item.textContent?.trim());
    expect(offered).toContain("Title");
    expect(offered).not.toContain("Fixture: cell");
  });

  it("a field inside a group is not drawn as a column of its own", () => {
    const withGroup: CollectionForColumns = {
      ...posts,
      fields: [
        ...posts.fields,
        {
          type: "group",
          name: "seo",
          label: "SEO",
          fields: [{ type: "text", name: "metaTitle", label: "Meta title" }],
        } as never,
      ],
    };
    const drawn = declaredColumns(
      [
        column("acme-a.meta", "Fixture: meta", { field: "metaTitle" }),
        column("acme-a.excerpt", "Fixture: excerpt", { field: "excerpt" }),
      ],
      withGroup,
      CONTEXT
    );
    expect(drawn.map(c => c.header)).toEqual(["Fixture: excerpt"]);
  });
});

describe("the entry table's declared bulk actions", () => {
  it("with no bulk action allowed, rows are not selectable", () => {
    // No built-in bulk action is allowed and none is declared: there is
    // nothing to select for.
    held.slugs = [];
    renderTable();
    expect(table().queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("rows are selectable when only a declared bulk action is offered", () => {
    held.slugs = [];
    renderTable({
      declaredBulkActions: [
        {
          id: "declared:acme-a.inspect",
          label: "Fixture: inspect selected",
          isDisabled: () => false,
          heldBackNote: () => undefined,
          onSelect: vi.fn(),
        },
      ],
    });
    expect(table().getAllByRole("checkbox").length).toBeGreaterThan(0);
  });

  it("offers a declared row action before Delete, which comes last, set apart", async () => {
    const user = userEvent.setup();
    renderTable({
      declaredRowActions: [
        {
          id: "declared:acme-a.flag",
          label: "Fixture: flag",
          onSelect: vi.fn(),
        },
      ],
    });
    await user.click(
      table().getAllByRole("button", { name: /^Actions for / })[0]!
    );
    const menu = await screen.findByRole("menu");
    const parts = [...menu.children].map(part =>
      part.getAttribute("role") === "separator" ? "|" : (part.textContent ?? "")
    );
    expect(parts.slice(-3)).toEqual(["Fixture: flag", "|", "Delete"]);
  });

  it("says why a declared action is held back", async () => {
    const user = userEvent.setup();
    renderTable({
      declaredBulkActions: [
        {
          id: "declared:acme-a.inspect",
          label: "Fixture: inspect selected",
          isDisabled: () => true,
          heldBackNote: () =>
            "Fixture: inspect selected runs on at most 100 entries at a time.",
          onSelect: vi.fn(),
        },
      ],
    });
    await user.click(table().getAllByRole("checkbox")[1]!);
    expect(
      within(screen.getByRole("region", { name: "Bulk actions" })).getByText(
        "Fixture: inspect selected runs on at most 100 entries at a time."
      )
    ).toBeTruthy();
  });

  it("a declared bulk action shows with a selection and runs with the selected rows", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    renderTable({
      declaredBulkActions: [
        {
          id: "declared:acme-a.inspect",
          label: "Fixture: inspect selected",
          isDisabled: () => false,
          heldBackNote: () => undefined,
          onSelect,
        },
      ],
    });

    // Nothing selected, no bulk bar, so no action.
    expect(
      screen.queryByRole("button", { name: "Fixture: inspect selected" })
    ).toBeNull();

    for (const box of table().getAllByRole("checkbox").slice(1)) {
      await user.click(box);
    }
    const bar = within(screen.getByRole("region", { name: "Bulk actions" }));
    await user.click(
      bar.getByRole("button", { name: "Fixture: inspect selected" })
    );

    expect(onSelect).toHaveBeenCalledWith(["p1", "p2"]);
  });

  it("is held back on a selection it is not offered on", async () => {
    const user = userEvent.setup();
    renderTable({
      declaredBulkActions: [
        {
          id: "declared:acme-a.inspect",
          label: "Fixture: inspect selected",
          isDisabled: ids => ids.includes("p2"),
          heldBackNote: () => undefined,
          onSelect: vi.fn(),
        },
      ],
    });

    const boxes = table().getAllByRole("checkbox").slice(1);
    await user.click(boxes[0]!);
    const action = () =>
      within(screen.getByRole("region", { name: "Bulk actions" })).getByRole(
        "button",
        { name: "Fixture: inspect selected" }
      );
    expect(action()).not.toBeDisabled();
    await user.click(boxes[1]!);
    expect(action()).toBeDisabled();
  });
});
