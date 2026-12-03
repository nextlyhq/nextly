/**
 * The Users page header offers the user fields screen beside "Create User",
 * and only to a reader that screen's route admits: the screen has no entry in
 * the Settings panel, so this action is the way to it. And only where the
 * schema builder is on, since user fields change the database's schema: the
 * server says it is off in production, and where `showBuilder` is false.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ROUTES } from "@admin/constants/routes";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { holdsPermission } from "@admin/lib/permissions/holds-permission";
import { routeConfig } from "@admin/pages/registry";

import UsersPage from "./index";

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: vi.fn(),
}));
vi.mock("./components/UserTable", () => ({ default: () => null }));
vi.mock("@admin/components/features/user-management/breadcrumbs", () => ({
  UserBreadcrumbs: () => null,
}));

/** What the server says of the schema builder, as the branding answer carries it. */
const branding = vi.hoisted(() => ({
  showBuilder: undefined as boolean | undefined,
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ showBuilder: branding.showBuilder }),
}));

beforeEach(() => {
  branding.showBuilder = true;
});

function holding(...slugs: string[]) {
  vi.mocked(useCurrentUserPermissions).mockReturnValue({
    // Asked as the product asks it.
    hasPermission: (slug: string) => holdsPermission(new Set(slugs), slug),
  } as unknown as ReturnType<typeof useCurrentUserPermissions>);
}

/** The grant the user fields route demands, read from the route table. */
const fieldsGrant = routeConfig[ROUTES.USERS_FIELDS]?.requiredPermission;

describe("the Users page header", () => {
  it("reads the grant from a route that declares a single one", () => {
    // The premise of the cases below: they hold exactly this grant.
    expect(typeof fieldsGrant).toBe("string");
  });

  it("offers Fields to a reader the user fields route admits, linking there", () => {
    holding("read-users", String(fieldsGrant));
    render(<UsersPage />);
    const fields = screen.getByRole("link", { name: "Fields" });
    // The user fields page lives under Builders.
    expect(fields.getAttribute("href")).toBe("/admin/builder/user-fields");
    expect(ROUTES.USERS_FIELDS).toBe("/admin/builder/user-fields");
  });

  it("does not offer Fields to a reader that route refuses", () => {
    holding("read-users");
    render(<UsersPage />);
    expect(screen.queryByRole("link", { name: "Fields" })).toBeNull();
    // The control: the header is drawn, its primary action with it.
    expect(screen.getByRole("link", { name: "Create User" })).toBeTruthy();
  });

  it("sits beside Create User, before it", () => {
    holding("read-users", String(fieldsGrant));
    render(<UsersPage />);
    const links = screen
      .getAllByRole("link")
      .map(link => link.textContent?.trim());
    expect(links.indexOf("Fields")).toBe(links.indexOf("Create User") - 1);
  });
});

describe("the Users page header where the schema builder is off", () => {
  it("does not offer Fields, even to a reader the route admits", () => {
    branding.showBuilder = false;
    holding("read-users", String(fieldsGrant));
    render(<UsersPage />);
    expect(screen.queryByRole("link", { name: "Fields" })).toBeNull();
    // The control: the header is drawn, its primary action with it.
    expect(screen.getByRole("link", { name: "Create User" })).toBeTruthy();
  });

  it("does not offer Fields before the server has said the builder is on", () => {
    // Pending, or a failed answer: the page's own guard would not open, so
    // the action is not offered.
    branding.showBuilder = undefined;
    holding("read-users", String(fieldsGrant));
    render(<UsersPage />);
    expect(screen.queryByRole("link", { name: "Fields" })).toBeNull();
    expect(screen.getByRole("link", { name: "Create User" })).toBeTruthy();
  });

  // The old addresses under Users too, which redirect to the new ones.
  it.each([
    ROUTES.USERS_FIELDS,
    ROUTES.USERS_FIELDS_CREATE,
    ROUTES.USERS_FIELDS_EDIT,
    ROUTES.USERS_FIELDS_LEGACY,
    ROUTES.USERS_FIELDS_CREATE_LEGACY,
    ROUTES.USERS_FIELDS_EDIT_LEGACY,
  ])("leaves %s as a builder address does", route => {
    // The route table's mark the admin wraps in the builder's guard, which
    // sends an address it marks to the dashboard where the builder is off.
    expect(routeConfig[route]?.requiresBuilder).toBe(true);
  });
});
