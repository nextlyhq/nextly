/**
 * A plugin write that names its holds route among the reads it makes stale
 * reads the holds again: the list's held Delete moves with the change the
 * write made, without a reload.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: { get, post } }));
vi.mock("@admin/lib/api/csrf", () => ({ csrfTokenForWrite: async () => "" }));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({
    plugins: [
      { name: "@acme/site", actionHolds: [{ slug: "pages", path: "/holds" }] },
    ],
  }),
}));

import { usePluginRouteMutation } from "@admin/hooks/queries/usePluginRouteMutation";

import { useActionHolds } from "../action-holds";

afterEach(() => {
  get.mockReset();
  post.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useActionHolds", () => {
  it("reads the holds again after a plugin write naming their route", async () => {
    get.mockResolvedValueOnce({
      items: [{ id: "a", action: "delete", reason: "Held." }],
    });
    get.mockResolvedValueOnce({ items: [] });
    post.mockResolvedValue({ item: {} });
    const { result } = renderHook(
      () => ({
        holds: useActionHolds("pages", ["a"]),
        writer: usePluginRouteMutation({
          plugin: "@acme/site",
          path: "/choose",
          invalidates: ["/holds"],
        }),
      }),
      { wrapper }
    );
    await waitFor(() =>
      expect(result.current.holds.get("a")).toEqual({ delete: "Held." })
    );
    await act(async () => {
      await result.current.writer.write({});
    });
    await waitFor(() => expect(result.current.holds.get("a")).toBeUndefined());
    expect(get).toHaveBeenCalledTimes(2);
  });
});
