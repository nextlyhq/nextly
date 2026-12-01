/**
 * The signed-in person's own profile (`GET /me`) carries the names of the
 * roles they hold, beside the role ids it always carried, so the admin can
 * say "Admin" beside their email without a permission to read roles. The
 * ids stay as they were for every existing reader.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

/** The role service the profile asks for names, watched. */
const roles = vi.hoisted(() => ({
  listUserRoleNames: vi.fn(async (_userId: string) => ["Editor", "", "Admin"]),
}));
vi.mock("../../../../services/service-container-for", () => ({
  serviceContainerFor: async () => ({ userRoles: roles }),
}));

import { UserAccountService } from "../user-account-service";
import { UserQueryService } from "../user-query-service";

const ADA = {
  id: "u-1",
  email: "ada@example.com",
  name: "Ada",
  roles: ["role-1", "role-2"],
};

const warn = vi.fn();

function accountService(): UserAccountService {
  // A database the profile never reaches: the user read and the role names
  // are both replaced, and only the dialect is asked for at construction.
  return new UserAccountService(
    { getCapabilities: () => ({ dialect: "sqlite" as const }) } as never,
    { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as never
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  warn.mockReset();
  roles.listUserRoleNames.mockClear();
});

describe("the current user's profile", () => {
  it("carries their roles' names, in one order and none unnamed, and keeps their role ids as they were", async () => {
    vi.spyOn(UserQueryService.prototype, "getUserById").mockResolvedValue(
      ADA as never
    );

    const profile = await accountService().getCurrentUser("u-1");

    expect(profile.roleNames).toEqual(["Admin", "Editor"]);
    expect(profile.roles).toEqual(["role-1", "role-2"]);
    expect(profile.email).toBe("ada@example.com");
    expect(roles.listUserRoleNames).toHaveBeenCalledWith("u-1");
  });

  it("is still answered, with no names, when the roles cannot be read", async () => {
    vi.spyOn(UserQueryService.prototype, "getUserById").mockResolvedValue(
      ADA as never
    );
    roles.listUserRoleNames.mockRejectedValueOnce(new Error("db down"));

    const profile = await accountService().getCurrentUser("u-1");

    expect(profile.roleNames).toEqual([]);
    expect(profile.name).toBe("Ada");
    expect(warn).toHaveBeenCalledWith(
      "The current user's role names could not be read.",
      expect.objectContaining({ userId: "u-1", error: "db down" })
    );
  });
});
