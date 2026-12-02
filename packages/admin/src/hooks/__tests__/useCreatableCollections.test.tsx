/**
 * The types the New button and the palette offer come from the Content menu's
 * own read, which is whole rather than paged and leaves out the types a site
 * or plugin declares `internal`.
 *
 * A type the general collections list still carries, such as a plugin's
 * internal record of sends, is never offered for creation: the Content menu
 * does not list it, so nothing else may offer it either.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type React from "react";
import { describe, expect, it, vi } from "vitest";

const fetchContentMenu = vi.hoisted(() => vi.fn());
const fetchCollections = vi.hoisted(() => vi.fn());
vi.mock("@admin/services/collectionApi", () => ({
  fetchContentMenu,
  collectionApi: { fetchCollections },
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    canAccessCollection: (_slug: string, action: string) => action === "create",
    content: { isLoading: false, hasAnswer: true },
  }),
}));

import { useCreatableCollections } from "../useCreatableCollections";

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const named = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `c${from + i}`,
    name: `c${from + i}`,
    label: `C${from + i}`,
  }));

const collection = (name: string) => ({ id: name, name, label: name });

describe("the creatable collections", () => {
  it("are every collection the Content menu lists, past the first hundred", async () => {
    fetchContentMenu.mockResolvedValue({
      collections: named(0, 105),
      singles: [],
    });
    const { result } = renderHook(() => useCreatableCollections(), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isReady).toBe(true));
    const names = result.current.collections.map(c => c.name);
    expect(names).toHaveLength(105);
    expect(names.at(-1)).toBe("c104");
  });

  it("never offer an internal type the general list still carries", async () => {
    // The general list answers the plugin's internal records too; the
    // Content menu's read has already left them out.
    fetchCollections.mockResolvedValue({
      items: [collection("forms"), collection("submission-sends")],
      meta: { hasNext: false },
    });
    fetchContentMenu.mockResolvedValue({
      collections: [collection("forms")],
      singles: [],
    });
    const { result } = renderHook(() => useCreatableCollections(), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.collections.map(c => c.name)).toEqual(["forms"]);
  });
});
