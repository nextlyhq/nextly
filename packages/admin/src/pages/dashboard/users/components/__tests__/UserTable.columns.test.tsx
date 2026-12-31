// @vitest-environment jsdom
/**
 * The properties under test: a hidden column's header and cells leave the
 * rendered table, and the pinned name column survives a stored choice that
 * hides everything else — the name is the one cell that says which row this
 * is, which is why the policy pins it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import { registerColumns } from "@admin/components/ui/table/data-table";

import UserTable from "../UserTable";

const { useUserFields, useUsers, useDeleteUser, useBulkDeleteUsers } =
  vi.hoisted(() => ({
    useUserFields: vi.fn(),
    useUsers: vi.fn(),
    useDeleteUser: vi.fn(),
    useBulkDeleteUsers: vi.fn(),
  }));

vi.mock("@admin/hooks/queries/useUserFields", () => ({
  useUserFields: () => useUserFields(),
}));

vi.mock("@admin/hooks/queries/useUsers", () => ({
  useUsers: (params: unknown) => useUsers(params),
  useDeleteUser: () => useDeleteUser(),
  useBulkDeleteUsers: () => useBulkDeleteUsers(),
}));

/** The users list's toggleable columns, in declaration order. */
const TOGGLEABLE = ["id", "roles", "createdAt"];

function seedStoredChoice(visible: string[]): void {
  localStorage.setItem(
    "nextly-column-visibility-users",
    JSON.stringify({
      columns: visible,
      defaultsHash: [...TOGGLEABLE].sort().join(","),
    })
  );
}

beforeEach(() => {
  localStorage.clear();
  useUserFields.mockReturnValue({ data: { items: [] } });
  useDeleteUser.mockReturnValue({ mutate: vi.fn(), isPending: false });
  useBulkDeleteUsers.mockReturnValue({ mutate: vi.fn(), isPending: false });
  useUsers.mockReturnValue({
    data: {
      items: [
        {
          id: "abcdefgh123456",
          name: "Mona Lisa",
          email: "mona@example.com",
          roles: [{ id: "role_1", name: "editor" }],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      meta: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
    },
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
  });
});

describe("UserTable columns", () => {
  it("omits the header and cells of a column the stored choice hides", () => {
    seedStoredChoice(TOGGLEABLE.filter(name => name !== "id"));
    render(<UserTable />);
    const table = screen.getByRole("table");
    // The ROLE header is the positive control: a header this query CAN find
    // inside the table, so the ID absence below is the hidden column and not
    // a string that never renders at all.
    expect(within(table).getAllByText("ROLE").length).toBeGreaterThan(0);
    expect(within(table).queryByText("ID")).toBeNull();
    expect(screen.queryByText("abcdefgh...")).toBeNull();
    expect(screen.getAllByText("Mona Lisa").length).toBeGreaterThan(0);
  });

  it("still renders the pinned column after every toggleable column is hidden", () => {
    seedStoredChoice([]);
    render(<UserTable />);
    const table = screen.getByRole("table");
    expect(within(table).getByText("NAME")).toBeDefined();
    expect(screen.getAllByText("Mona Lisa").length).toBeGreaterThan(0);
    expect(within(table).queryByText("ID")).toBeNull();
  });
});

describe("the users list's outline", () => {
  it("draws the columns a plugin adds to the users list, as the table will", () => {
    const remove = registerColumns("users", () => [
      { name: "plan", header: "Plan", width: 120 },
    ]);
    try {
      useUsers.mockReturnValue({
        data: undefined,
        isLoading: true,
        isFetching: true,
        isError: false,
        error: null,
      });
      render(<UserTable />);
      const outline = screen.getByTestId("screen-outline");
      // The positive control: a column of the list's own, in the outline.
      expect(within(outline).getAllByText("ROLE").length).toBeGreaterThan(0);
      expect(within(outline).getByText("Plan")).toBeTruthy();
    } finally {
      remove();
    }
  });
});

/**
 * A role's badge is a fixed height, so a long name wrapped inside it spilled
 * over the next badge, and a second role wrapped onto a second line made that
 * row taller than every other row and than the list's outline. Each user's
 * roles are one line: the first, cut short, and a count naming the rest.
 */
describe("the users list's roles", () => {
  function withRoles(roles: { id: string; name: string }[]): void {
    useUsers.mockReturnValue({
      data: {
        items: [
          {
            id: "abcdefgh123456",
            name: "Mona Lisa",
            email: "mona@example.com",
            roles,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        meta: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
    });
  }

  it("draws one badge for one role, its whole name on hover", () => {
    withRoles([{ id: "r1", name: "editor" }]);
    render(<UserTable />);
    const table = within(screen.getByRole("table"));
    const name = table.getByText("editor");
    expect(name.closest("[title]")?.getAttribute("title")).toBe("editor");
    expect(table.queryByText(/^\+\d/)).toBeNull();
  });

  it("draws the first role and a count naming the others, on one line", () => {
    withRoles([
      { id: "r1", name: "editor" },
      { id: "r2", name: "translator" },
      { id: "r3", name: "reviewer" },
    ]);
    render(<UserTable />);
    const table = within(screen.getByRole("table"));
    expect(table.getByText("editor")).toBeTruthy();
    // The others are not badges of their own, which is what wrapped.
    expect(table.queryByText("translator")).toBeNull();
    const count = table.getByText("+2");
    const badge = count.parentElement;
    expect(badge?.getAttribute("title")).toBe("translator, reviewer");
    // A reader who cannot see the count still hears who the others are.
    expect(
      within(badge as HTMLElement).getByText("and translator, reviewer")
    ).toBeTruthy();
    // One line: the cell lays its badges out in a row that never wraps.
    expect(count.closest(".flex")?.className).not.toMatch(/flex-wrap/);
  });

  it("cuts a long name short inside its badge rather than wrapping it", () => {
    withRoles([{ id: "r1", name: "E2E Limited 1796356031233-Bb15s3 1" }]);
    render(<UserTable />);
    const table = within(screen.getByRole("table"));
    expect(
      table.getByText("E2E Limited 1796356031233-Bb15s3 1").className
    ).toMatch(/\btruncate\b/);
  });

  it("says when a user has no role", () => {
    withRoles([]);
    render(<UserTable />);
    const table = within(screen.getByRole("table"));
    expect(table.getByText("No role")).toBeTruthy();
  });
});
