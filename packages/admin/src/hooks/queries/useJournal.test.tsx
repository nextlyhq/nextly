// @vitest-environment jsdom
/**
 * The Schema changes page reads the journal again each time it opens, and
 * when its tab is returned to: a save made since, in this tab or another,
 * is shown, whatever the admin's default freshness says.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { QUERY_STALE_TIME } from "@admin/constants/query";
import { journalApi, type JournalRow } from "@admin/services/journalApi";

import { useJournal } from "./useJournal";

vi.mock("@admin/services/journalApi", () => ({
  journalApi: { list: vi.fn() },
}));

const list = vi.mocked(journalApi.list);

/** A client with the admin's own defaults: answers kept fresh for minutes, no focus refetch. */
function adminClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: QUERY_STALE_TIME,
        refetchOnWindowFocus: false,
        retry: false,
      },
    },
  });
}

function mount(client: QueryClient) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useJournal(), { wrapper });
}

beforeEach(() => {
  list.mockReset();
  list.mockResolvedValue({ rows: [], hasMore: false });
});

describe("useJournal", () => {
  it("reads the journal again when the page opens again", async () => {
    const client = adminClient();
    const first = mount(client);
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    first.unmount();

    // Opened again, as after a save made in the Schema Builder.
    const second = mount(client);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    second.unmount();
  });

  it("reads the journal again when its tab is returned to", async () => {
    const client = adminClient();
    const page = mount(client);
    await waitFor(() => expect(page.result.current.isSuccess).toBe(true));

    window.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    page.unmount();
  });

  it("asks for the page after the last change shown by its time and its id", async () => {
    // Two changes written in the same millisecond: the time alone cannot say
    // which of them the next page starts after.
    const change = (id: string): JournalRow => ({
      id,
      source: "code",
      event: "db_sync",
      status: "success",
      scope: null,
      appliedBy: null,
      startedAt: "2026-04-29T18:00:00.002Z",
      endedAt: null,
      durationMs: null,
      errorCode: null,
      errorMessage: null,
    });
    list.mockReset();
    list
      .mockResolvedValueOnce({
        rows: [change("change-b"), change("change-a")],
        hasMore: true,
      })
      .mockResolvedValueOnce({ rows: [], hasMore: false });

    const page = mount(adminClient());
    await waitFor(() => expect(page.result.current.isSuccess).toBe(true));
    expect(list).toHaveBeenLastCalledWith({ limit: 20 });

    await page.result.current.fetchNextPage();

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(list).toHaveBeenLastCalledWith({
      limit: 20,
      before: "2026-04-29T18:00:00.002Z",
      beforeId: "change-a",
    });
    page.unmount();
  });
});
