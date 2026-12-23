/**
 * The signed-in user the chrome reads says whether the account has a
 * password, as `GET /me` answers it, so Account settings offers a password
 * change only to an account that has one. A server that does not say keeps
 * the form, since the change itself is what an account without a password
 * would be refused.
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
  image: null,
  interfaceLanguage: null,
};

describe("whether the signed-in user has a password", () => {
  it.each([true, false])("carries the answer (%s)", async hasPassword => {
    const user = await fetchDashboardUser(apiAnswering({ ...ME, hasPassword }));
    expect(user.hasPassword).toBe(hasPassword);
  });

  it("counts an answer that does not say as having one", async () => {
    const user = await fetchDashboardUser(apiAnswering(ME));
    expect(user.hasPassword).toBe(true);
  });
});
