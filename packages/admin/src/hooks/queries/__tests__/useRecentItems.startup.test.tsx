/**
 * The person's recent items arrive with the startup request, as the menu and
 * the preferences do: the Content panel waits for them before it draws, so a
 * read of their own would hold its first draw back by a round trip. Through
 * the real read path, with only the network stood in for: the startup
 * request is the one request sent.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminStartupPaths } from "@admin/context/providers/admin-startup";
import {
  beginStartupRequest,
  resetStartupRequestForTests,
  startupResponseHeaders,
} from "@admin/lib/api/startup-request";

import {
  RECENT_PATH,
  type RecentItem,
  useRecentItems,
} from "../useRecentItems";

const ITEMS: RecentItem[] = [
  {
    targetType: "entry",
    targetSlug: "posts",
    entryId: "p1",
    title: "Hello",
    openedAt: "2026-12-18T09:00:00.000Z",
  },
];

const network = vi.fn();

beforeEach(() => {
  resetStartupRequestForTests();
  network.mockReset();
  network.mockResolvedValue(
    new Response(
      JSON.stringify({
        parts: [{ path: RECENT_PATH, status: 200, body: { items: ITEMS } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  );
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetStartupRequestForTests();
});

describe("the person's recent items at startup", () => {
  it("are read from the startup request, with no request of their own", async () => {
    // The paths every screen's startup request names, as the admin sends it.
    beginStartupRequest("http://localhost/admin/api", adminStartupPaths());
    await startupResponseHeaders();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { result } = renderHook(() => useRecentItems(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => expect(result.current.data).toEqual(ITEMS));
    // The startup request alone.
    expect(network).toHaveBeenCalledTimes(1);
  });
});
