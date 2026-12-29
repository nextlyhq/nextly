/**
 * When the person's recent items are read again: after an entry is deleted
 * from its list, one row or several at once, so the Content panel's Recent
 * stops offering a link to it; and each time ⌘K opens. The cache holds an
 * answer as long as the admin's own default (five minutes), so only a read
 * these paths ask for can bring the server's newer list.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  confirmLabels,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

const { deleteByIDs } = vi.hoisted(() => ({ deleteByIDs: vi.fn() }));
vi.mock("@admin/services/entryApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/entryApi")>();
  return { ...actual, entryApi: { ...actual.entryApi, deleteByIDs } };
});
vi.mock("@admin/components/ui/toaster", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  },
}));

import { refreshAfterEntryDelete } from "../entry-cache";
import { useBulkDeleteEntries } from "../useBulkEntries";
import { type RecentItem, useRecentItems } from "../useRecentItems";

function item(entryId: string, title: string): RecentItem {
  return {
    targetType: "entry",
    targetSlug: "posts",
    entryId,
    title,
    openedAt: "2026-12-18T09:00:00.000Z",
  };
}
const KEPT = item("p2", "Kept");
const DELETED = item("p1", "Deleted");

let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockReset();
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 5 * 60 * 1000 },
      mutations: { retry: false },
    },
  });
  resetDeviceMemoryForTests();
  confirmLabels({ user: "ana", schemaVersion: "1", permissionVersion: "p1" });
  // The server's list before the delete, then after it (it leaves deleted
  // items out).
  api.get
    .mockResolvedValueOnce({ items: [DELETED, KEPT] })
    .mockResolvedValue({ items: [KEPT] });
});

/** Recent as the panel holds it, once its first read has come back. */
async function shownRecent() {
  const shown = renderHook(() => useRecentItems(), { wrapper });
  await waitFor(() => expect(shown.result.current.data).toHaveLength(2));
  return shown;
}

describe("Recent read again", () => {
  it("drops an entry deleted from its list's row", async () => {
    const { result } = await shownRecent();

    act(() => refreshAfterEntryDelete(client, "posts", "p1"));

    await waitFor(() => expect(result.current.data).toEqual([KEPT]));
  });

  it("drops the entries of a bulk delete", async () => {
    const { result } = await shownRecent();
    deleteByIDs.mockResolvedValue({
      message: "Deleted 1 entry.",
      items: [{ id: "p1" }],
      errors: [],
    });
    const bulk = renderHook(
      () => useBulkDeleteEntries({ collectionSlug: "posts" }),
      { wrapper }
    );

    await act(() => bulk.result.current.mutateAsync(["p1"]));

    await waitFor(() => expect(result.current.data).toEqual([KEPT]));
  });

  it("asks the server again each time ⌘K opens", async () => {
    const panel = await shownRecent();

    const palette = renderHook(() => useRecentItems({ readOnMount: true }), {
      wrapper,
    });

    await waitFor(() => expect(palette.result.current.data).toEqual([KEPT]));
    expect(api.get).toHaveBeenCalledTimes(2);
    // The panel, drawn with the cache's answer, now holds the new one too.
    expect(panel.result.current.data).toEqual([KEPT]);
  });

  it("answers from the cache for a reader that does not ask to read again", async () => {
    await shownRecent();

    const other = renderHook(() => useRecentItems(), { wrapper });

    expect(other.result.current.data).toEqual([DELETED, KEPT]);
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});
