/**
 * The signed-in user the chrome reads carries the names of their roles, as
 * `GET /me` answers them, so the person's menu can say "Admin" beside their
 * email. A server that answers no names yet leaves the list empty rather
 * than the user unread.
 */
import { describe, expect, it } from "vitest";

import { fetchDashboardUser } from "../useDashboardUser";

/** A `/me` answer, as the protected API hands it back. */
function apiAnswering(me: Record<string, unknown>) {
  return {
    protected: { get: async (_path: string) => me },
  } as unknown as Parameters<typeof fetchDashboardUser>[0];
}

const ME = {
  id: "u1",
  name: "Ada",
  email: "ada@example.com",
  roles: ["role-1"],
  image: null,
  interfaceLanguage: null,
};

describe("the signed-in user", () => {
  it("carries the names of their roles", async () => {
    const user = await fetchDashboardUser(
      apiAnswering({ ...ME, roleNames: ["Admin"] })
    );
    expect(user.roleNames).toEqual(["Admin"]);
  });

  it("carries no names where the answer has none", async () => {
    const user = await fetchDashboardUser(apiAnswering(ME));
    expect(user.roleNames).toEqual([]);
    expect(user.email).toBe("ada@example.com");
  });
});
