// @vitest-environment jsdom
/**
 * A settings page is seen on `read-settings` and used on the permission each
 * change asks. A role holding only `read-settings` sees General and User
 * Fields read-only: no Save, no add, no edit, no delete and no reorder, since
 * the server refuses every one of them. It may open a user field to see it,
 * as the server lets it read one. A role holding the change's permission is
 * offered it. (The Image
 * Sizes screen these once covered was removed with image sizes.)
 *
 * The permission hook is replaced by one that checks as the product checks
 * (`holdsPermission`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@admin/__tests__/utils";

const held = vi.hoisted(() => new Set<string>());

vi.mock("@admin/hooks/useCurrentUserPermissions", async () => {
  const { holdsPermission } = await import(
    "@admin/lib/permissions/holds-permission"
  );
  return {
    useCurrentUserPermissions: () => ({
      hasPermission: (slug: string) => holdsPermission(held, slug),
      isLoading: false,
    }),
  };
});

// One object for every render, as a query's cached data is: a new one each
// time would have the page reset its form on every render.
const generalSettings = vi.hoisted(() => ({
  applicationName: "Site",
  timezone: "UTC",
}));
vi.mock("@admin/hooks/queries/useGeneralSettings", () => ({
  useGeneralSettings: () => ({ data: generalSettings, isLoading: false }),
  useUpdateGeneralSettings: () => ({ mutate: vi.fn(), isPending: false }),
}));

// The id an edit page is opened on, as its route carries it.

// One object for every render, for the same reason: the page copies the
// fields into its own state whenever the data changes.
const company = vi.hoisted(() => ({
  id: "field_1",
  name: "company",
  label: "Company",
  type: "text",
  required: false,
  source: "ui",
  isActive: true,
  sortOrder: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
}));
const userFields = vi.hoisted(() => ({ fields: [company] }));
const oneField = vi.hoisted(() => ({
  data: company,
  isLoading: false,
  error: null,
  refetch: () => undefined,
}));
vi.mock("@admin/hooks/queries/useUserFields", () => ({
  userFieldKeys: { all: () => ["userFields"] },
  useUserFields: () => ({
    data: userFields,
    isLoading: false,
    isError: false,
    error: null,
  }),
  useUserField: () => oneField,
  useUpdateUserField: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateUserField: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteUserField: () => ({ mutate: vi.fn(), isPending: false }),
  useReorderUserFields: () => ({ mutate: vi.fn() }),
}));

import SettingsGeneralPage from "../dashboard/settings/index";
import UserFieldsPage from "../dashboard/users/fields/index";

/** Opens the one field's menu, as a pointer press opens it. */
function openFieldMenu(): void {
  const trigger = screen.getByRole("button", { name: "Actions for Company" });
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
}

function holding(...grants: string[]): void {
  held.clear();
  for (const grant of grants) held.add(grant);
}

beforeEach(() => {
  localStorage.clear();
  held.clear();
});

describe("General settings", () => {
  it("offers no Save to a role that may only read settings", () => {
    holding("read-settings");
    render(<SettingsGeneralPage />);
    expect(
      screen.queryByRole("button", { name: "Save Changes" })
    ).not.toBeInTheDocument();
  });

  it("offers Save to a role that may update settings", () => {
    // The control: the same page with the permission the save asks.
    holding("read-settings", "update-settings");
    render(<SettingsGeneralPage />);
    expect(
      screen.getByRole("button", { name: "Save Changes" })
    ).toBeInTheDocument();
  });
});

// The user fields pages also ask read-users (the Users page that reaches them
// asks it), so each role here holds it beside the settings grants under test.
describe("User Fields", () => {
  it("offers nothing to change to a role that may only read settings", async () => {
    holding("read-settings", "read-users");
    render(<UserFieldsPage />);
    expect(screen.getAllByText("company").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Add field" })
    ).not.toBeInTheDocument();
    // The field's menu offers it to see, and nothing to change.
    openFieldMenu();
    expect(
      await screen.findByRole("menuitem", { name: "View settings" })
    ).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Edit settings" })
    ).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Move down" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Turn off" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  });

  it("offers adding, reordering and the field's changes to a role holding every settings permission", async () => {
    // The control: read, create, update and delete on settings offer it all.
    holding(
      "read-users",
      "read-settings",
      "create-settings",
      "update-settings",
      "delete-settings"
    );
    render(<UserFieldsPage />);
    expect(
      screen.getByRole("button", { name: "Add field" })
    ).toBeInTheDocument();
    openFieldMenu();
    expect(
      await screen.findByRole("menuitem", { name: "Edit settings" })
    ).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Turn off" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "View settings" })
    ).toBeNull();
  });
});

// Each user fields page, rendered as exported: its own `UserFieldsGuard` refuses
// a role holding every settings grant but not read-users, the grant the Users
// page (their only entry) asks. Dropping the wrapper from a page fails its case.
describe("the user fields pages ask read-users as well", () => {
  const ALL_SETTINGS = [
    "read-settings",
    "create-settings",
    "update-settings",
    "delete-settings",
  ];

  it.each([["the list", UserFieldsPage]])(
    "%s refuses a role with every settings grant but no read-users",
    (_what, Page) => {
      holding(...ALL_SETTINGS);
      render(<Page />);
      expect(
        screen.getByText("You don't have access to this page")
      ).toBeInTheDocument();
    }
  );

  it.each([["the list", UserFieldsPage]])(
    "%s opens with read-users beside the settings grants",
    (_what, Page) => {
      // The control: the same page and grants, plus read-users.
      holding(...ALL_SETTINGS, "read-users");
      render(<Page />);
      expect(
        screen.queryByText("You don't have access to this page")
      ).not.toBeInTheDocument();
    }
  );
});
