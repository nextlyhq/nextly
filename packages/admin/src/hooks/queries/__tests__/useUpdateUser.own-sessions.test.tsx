// @vitest-environment jsdom
/**
 * Saving a user who is the person saving, where that ends their own sessions:
 * a request refused before the save is answered waits for the answer, and the
 * sign-in page then has the reason to say. Any other save changes nothing of
 * what a refused request does.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const updateUser = vi.hoisted(() => vi.fn());
vi.mock("@admin/services/userApi", async importActual => ({
  ...(await importActual<typeof import("@admin/services/userApi")>()),
  updateUser,
}));

import { redirectToLogin } from "@admin/lib/api/refreshInterceptor";
import { takeSignInNotice } from "@admin/lib/auth/sign-in-notice";

import { useUpdateUser } from "../useUsers";

let opened: string[] = [];

beforeEach(() => {
  opened = [];
  window.sessionStorage.clear();
  vi.stubGlobal("location", {
    pathname: "/admin/users/1/edit",
    set href(value: string) {
      opened.push(value);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A save that is out, and the way to answer it. */
async function saving(signInNotice?: string) {
  let answer = () => {};
  updateUser.mockReturnValueOnce(
    new Promise<void>(resolve => {
      answer = resolve;
    })
  );
  const client = new QueryClient();
  const { result } = renderHook(() => useUpdateUser(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  act(() =>
    result.current.mutate({
      userId: "1",
      updates: {},
      ...(signInNotice === undefined ? {} : { signInNotice }),
    })
  );
  await vi.waitFor(() => expect(updateUser).toHaveBeenCalled());
  updateUser.mockClear();
  return () => act(async () => answer());
}

describe("saving a user", () => {
  it("that ends one's own sessions keeps the reason, and a refused request waits for it", async () => {
    const answer = await saving("Your account was deactivated.");
    redirectToLogin();
    expect(opened).toEqual([]);
    await answer();
    await vi.waitFor(() => expect(opened).toEqual(["/admin/login"]));
    expect(takeSignInNotice()).toBe("Your account was deactivated.");
    expect(takeSignInNotice()).toBeNull();
  });

  it("of anyone else holds nothing back and keeps nothing", async () => {
    const answer = await saving();
    redirectToLogin();
    expect(opened).toEqual(["/admin/login"]);
    await answer();
    expect(takeSignInNotice()).toBeNull();
  });
});
