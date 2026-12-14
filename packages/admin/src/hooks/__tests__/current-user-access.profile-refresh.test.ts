/**
 * A change to roles or role assignments asks again for the signed-in
 * person's own profile as well as for what they may do: the profile carries
 * the names of their roles, which the person's menu shows, so a renamed role,
 * or one given or taken by a bulk assignment, shows at once.
 */
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import {
  CURRENT_USER_PERMISSIONS_KEY,
  invalidateCurrentUserAccess,
} from "../current-user-access";
import { currentUserKey } from "../useDashboardUser";

describe("asking again what the current user may do", () => {
  it("asks again for their profile, which names their roles", async () => {
    const client = new QueryClient();
    client.setQueryData(currentUserKey, { id: "u1", roleNames: ["Editor"] });
    // POSITIVE CONTROL: the permissions it always refreshed.
    client.setQueryData(CURRENT_USER_PERMISSIONS_KEY, { permissions: [] });

    invalidateCurrentUserAccess(client);

    await expect
      .poll(() => client.getQueryState(currentUserKey)?.isInvalidated)
      .toBe(true);
    expect(
      client.getQueryState(CURRENT_USER_PERMISSIONS_KEY)?.isInvalidated
    ).toBe(true);
  });
});
