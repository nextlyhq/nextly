/**
 * The signed-in person's own profile (`GET /me`) carries the names of the
 * roles they hold, beside the role ids it always carried, so the admin can
 * say "Admin" beside their email without a permission to read roles. The
 * names are read for the ids the profile itself carries, so the two always
 * describe the same roles; the ids stay as they were for every reader.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { UserAccountService } from "../user-account-service";
import { UserQueryService } from "../user-query-service";

/**
 * The database the names are read from: it answers every read with `rows`,
 * and records the table each read is from.
 */
function databaseAnswering(rows: Array<{ name: string | null }> | Error) {
  const reads: unknown[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          reads.push(table);
          return rows instanceof Error
            ? Promise.reject(rows)
            : Promise.resolve(rows);
        },
      }),
    }),
  };
  return { db, reads };
}

const warn = vi.fn();

function accountService(db: unknown): UserAccountService {
  return new UserAccountService(
    {
      getCapabilities: () => ({ dialect: "sqlite" as const }),
      getDrizzle: () => db,
    } as never,
    { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as never
  );
}

function profileWithRoles(roles: string[] | null) {
  // The profile's one read of the person, which also answers whether the
  // account has a password.
  vi.spyOn(UserQueryService.prototype, "getOwnUserById").mockResolvedValue({
    id: "u-1",
    email: "ada@example.com",
    name: "Ada",
    image: null,
    roles,
    hasPassword: true,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  warn.mockReset();
});

describe("the current user's profile", () => {
  it("carries the names of the roles it lists, in one order and none unnamed, and keeps the ids as they were", async () => {
    profileWithRoles(["role-1", "role-2", "role-3"]);
    const { db, reads } = databaseAnswering([
      { name: "Editor" },
      { name: null },
      { name: "Admin" },
    ]);

    const profile = await accountService(db).getCurrentUser("u-1");

    expect(profile.roleNames).toEqual(["Admin", "Editor"]);
    expect(profile.roles).toEqual(["role-1", "role-2", "role-3"]);
    // One read, of the roles themselves: never the person's assignments
    // read a second time, which could have changed since the ids were read.
    expect(reads).toHaveLength(1);
  });

  it("reads no names for a person who holds no role", async () => {
    profileWithRoles(null);
    const { db, reads } = databaseAnswering([{ name: "Admin" }]);

    const profile = await accountService(db).getCurrentUser("u-1");

    expect(profile.roleNames).toEqual([]);
    expect(reads).toHaveLength(0);
  });

  it("is still answered, with no names, when the names cannot be read, and says so", async () => {
    profileWithRoles(["role-1"]);
    const { db } = databaseAnswering(new Error("db down"));

    const profile = await accountService(db).getCurrentUser("u-1");

    expect(profile.roleNames).toEqual([]);
    expect(profile.name).toBe("Ada");
    expect(warn).toHaveBeenCalledWith(
      "The current user's role names could not be read.",
      expect.objectContaining({ roleIds: ["role-1"], error: "db down" })
    );
  });
});
