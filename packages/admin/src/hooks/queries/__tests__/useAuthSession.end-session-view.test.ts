/**
 * Ending this browser's view of its session once the server has ended it:
 * the remembered session is dropped and the shared session query is asked
 * again, so a sign-out that never reached the server leaves neither the
 * guards nor the sign-in page acting on a session that is gone.
 */
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

const dropped = vi.hoisted(() => ({ count: 0 }));
vi.mock("@admin/lib/auth/session", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/auth/session")>()),
  invalidateSessionCache: () => {
    dropped.count += 1;
  },
}));

import { authSessionKey, endSessionView } from "../useAuthSession";

describe("ending this browser's view of its session", () => {
  it("drops the remembered session and marks the shared query to be asked again", () => {
    const client = new QueryClient();
    client.setQueryData(authSessionKey, {
      isSetup: true,
      isAuthenticated: true,
      hasRole: true,
      email: "ada@example.com",
    });
    expect(client.getQueryState(authSessionKey)?.isInvalidated).toBe(false);

    endSessionView(client);

    expect(dropped.count).toBe(1);
    expect(client.getQueryState(authSessionKey)?.isInvalidated).toBe(true);
  });
});
