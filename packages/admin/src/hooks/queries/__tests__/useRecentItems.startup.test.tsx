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
  useRecordOpen,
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

  it("are read afresh once an open is recorded before anything read them", async () => {
    const opened: RecentItem = { ...ITEMS[0]!, entryId: "p2", title: "Opened" };
    // The startup request answers the list from before; the server's own
    // answer after the record holds the item opened.
    network.mockImplementation(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (String(url).includes("/startup?")) {
        return json({
          parts: [{ path: RECENT_PATH, status: 200, body: { items: ITEMS } }],
        });
      }
      return init?.method === "POST"
        ? json({ message: "Recorded.", recorded: true })
        : json({ items: [opened, ...ITEMS] });
    });
    beginStartupRequest("http://localhost/admin/api", adminStartupPaths());
    await startupResponseHeaders();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    // An editor records its open while nothing shows the person's items.
    renderHook(
      () =>
        useRecordOpen(
          { targetType: "entry", targetSlug: "posts", entryId: "p2" },
          { title: "Opened" }
        ),
      { wrapper }
    );
    await waitFor(() =>
      expect(
        network.mock.calls.some(
          ([, init]) => (init as RequestInit | undefined)?.method === "POST"
        )
      ).toBe(true)
    );

    // Then ⌘K reads them for the first time.
    const { result } = renderHook(() => useRecentItems(), { wrapper });
    await waitFor(() => expect(result.current.data?.[0]?.title).toBe("Opened"));
  });
});
