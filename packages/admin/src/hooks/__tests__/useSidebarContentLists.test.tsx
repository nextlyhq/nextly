/**
 * The sidebar's lists, which the Content panel, the Content page, the command
 * palette and the dashboard's Content card all read, come from the one
 * content-menu read and nothing else.
 *
 * The read answers the reader's content types whole, with the types a site or
 * plugin declares internal already left out. So a type the general
 * collections list still answers, such as a plugin's internal collection, is
 * never listed here, and a list is complete as soon as the read has arrived:
 * a search that matched nothing may then say so.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchContentMenu = vi.hoisted(() => vi.fn());
vi.mock("@admin/services/collectionApi", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/services/collectionApi")>()),
  fetchContentMenu,
}));
// The general collections list, which still answers a plugin's internal
// collection: the lists must not read it.
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollections: () => ({
    data: { items: [collection("form-uploads")], meta: { hasNext: false } },
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({}),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    // A Single's read permission sits in the same per-slug map as a
    // collection's.
    capabilities: {
      collections: {
        posts: { canRead: true },
        "form-uploads": { canRead: true },
        homepage: { canRead: true },
      },
    },
  }),
}));

import {
  useEveryListedCollection,
  useSidebarCollectionList,
  useSidebarSingleList,
} from "../useSidebarContentLists";

function collection(name: string) {
  return { id: name, name, label: name, admin: {} };
}

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  fetchContentMenu.mockReset();
});

describe("the sidebar's lists", () => {
  it("list what the content-menu read answers, never the general list's internal collection", async () => {
    fetchContentMenu.mockResolvedValue({
      collections: [collection("posts")],
      singles: [{ id: "homepage", slug: "homepage", label: "Homepage" }],
      // The headings the server arranges over them, which decide what is listed.
      groups: [
        { kind: "collections", items: [{ kind: "collection", slug: "posts" }] },
        { kind: "singles", items: [{ kind: "single", slug: "homepage" }] },
      ],
    });

    const { result } = renderHook(
      () => ({
        panel: useSidebarCollectionList(),
        everywhere: useEveryListedCollection(),
        singles: useSidebarSingleList(),
      }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.panel.isComplete).toBe(true));
    await waitFor(() => expect(result.current.singles.isComplete).toBe(true));
    expect(result.current.panel.items.map(item => item.name)).toEqual([
      "posts",
    ]);
    // The Content page and the palette read the same list as the panel.
    expect(result.current.everywhere.items.map(item => item.name)).toEqual([
      "posts",
    ]);
    expect(result.current.singles.items.map(item => item.slug)).toEqual([
      "homepage",
    ]);
  });

  it("aren't complete before the read arrives, and are once it has", async () => {
    // Each kind reads the menu under its own key, so every pending read is held.
    const pending: ((menu: unknown) => void)[] = [];
    const answer = (menu: unknown) => pending.forEach(resolve => resolve(menu));
    fetchContentMenu.mockImplementation(
      () => new Promise(resolve => pending.push(resolve))
    );

    const { result } = renderHook(
      () => ({
        collections: useSidebarCollectionList(),
        singles: useSidebarSingleList(),
      }),
      { wrapper }
    );

    expect(result.current.collections.isComplete).toBe(false);
    expect(result.current.singles.isComplete).toBe(false);
    answer({ collections: [], singles: [] });
    await waitFor(() =>
      expect(result.current.collections.isComplete).toBe(true)
    );
    await waitFor(() => expect(result.current.singles.isComplete).toBe(true));
  });

  it("isn't complete when the read fails, and says so", async () => {
    fetchContentMenu.mockRejectedValue(new Error("unreachable"));

    const { result } = renderHook(() => useSidebarSingleList(), { wrapper });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.isComplete).toBe(false);
    expect(result.current.items).toEqual([]);
  });

  it("asks for nothing while the Singles list is off", () => {
    renderHook(() => useSidebarSingleList({ enabled: false }), { wrapper });

    expect(fetchContentMenu).not.toHaveBeenCalled();
  });
});
