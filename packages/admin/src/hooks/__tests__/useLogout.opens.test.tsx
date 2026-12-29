/**
 * Where signing out leads: to the address a page gives for the next person,
 * once this one is signed out, and to the sign-in page for anything that isn't
 * a path inside this site's admin.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, renderHook } from "@admin/__tests__/utils";

const post = vi.hoisted(() => vi.fn(async () => undefined));
const navigateTo = vi.hoisted(() => vi.fn());

vi.mock("@admin/hooks/useApi", () => ({
  useApi: () => ({ api: { protected: { post } } }),
}));
vi.mock("@admin/lib/api/csrf", () => ({
  getCsrfToken: async () => "csrf-token",
}));
vi.mock("@admin/lib/navigation", async importActual => ({
  ...(await importActual<typeof import("@admin/lib/navigation")>()),
  navigateTo,
}));

import { useLogout } from "../useLogout";

const assign = vi.fn();

beforeEach(() => {
  vi.stubGlobal("location", {
    origin: "https://cms.example.com",
    href: "https://cms.example.com/admin",
    pathname: "/admin",
    search: "",
    assign,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function signOut(opens?: string): Promise<void> {
  const client = new QueryClient();
  const { result } = renderHook(() => useLogout(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await act(() => result.current(opens === undefined ? undefined : { opens }));
}

describe("signing out", () => {
  it("opens the address given for the next person, once signed out", async () => {
    const opens = "/admin/api/mcp/oauth/authorize?state=a%26b";
    await signOut(opens);
    // Asked out here: the hook catches what is thrown while it opens an address.
    expect(post).toHaveBeenCalledExactlyOnceWith("/auth/logout", {
      csrfToken: "csrf-token",
    });
    expect(assign).toHaveBeenCalledExactlyOnceWith(opens);
    expect(post).toHaveBeenCalledBefore(assign);
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it.each([
    ["no address", undefined],
    ["another site", "https://evil.example/admin/x"],
    ["another site without its scheme", "//evil.example/admin/x"],
    ["a backslash a browser reads as a slash", "/\\evil.example/admin/x"],
    ["a script", "javascript:alert(1)"],
    ["no leading slash", "admin/x"],
    ["a tab a browser drops", "/\t/evil.example/admin/x"],
    ["a page outside the admin", "/blog"],
    ["a way out of the admin", "/admin/../blog"],
  ])("opens the sign-in page for %s", async (_what, opens) => {
    await signOut(opens);
    expect(assign).not.toHaveBeenCalled();
    expect(navigateTo).toHaveBeenCalledExactlyOnceWith("/admin/login");
  });

  it("opens nothing when this person couldn't be signed out", async () => {
    post.mockRejectedValueOnce(new Error("offline"));
    await signOut("/admin/api/mcp/oauth/authorize");
    expect(assign).not.toHaveBeenCalled();
    expect(navigateTo).not.toHaveBeenCalled();
  });
});
