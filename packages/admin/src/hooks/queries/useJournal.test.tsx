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
import { journalApi } from "@admin/services/journalApi";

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
});
