/**
 * Media's first page, read ahead of its screen into the screen's own cache
 * entry, with the real media service and query cache and only the network
 * stubbed.
 *
 * The screen must find that read there, on its way or answered, and ask
 * nothing more; the cache must treat it as any read (a change to the library
 * replaces it, a fresh answer is not asked again); and a refusal must neither
 * move the visitor to the sign-in page ahead of the route's guard nor reach
 * the screen as an error.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QUERY_STALE_TIME } from "@admin/constants/query";

/**
 * The network: every request reaches this. The screen's reads go through
 * `authFetch`, recorded apart (`viaAuthFetch`), so a read that may refresh a
 * session or move to the sign-in page is told from one that may not.
 */
const network = vi.hoisted(() => vi.fn());
const viaAuthFetch = vi.hoisted(() => [] as string[]);

vi.mock("@admin/lib/api/refreshInterceptor", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/lib/api/refreshInterceptor")>();
  return {
    ...actual,
    authFetch: (url: string, init?: RequestInit) => {
      viaAuthFetch.push(url);
      return network(url, init);
    },
  };
});

import { mediaListKey, useMedia } from "@admin/hooks/queries/useMedia";
import { setAdminQueryClient } from "@admin/lib/api/admin-query-client";

import { mediaFirstPageParams, startMediaFirstPage } from "../media-first-page";

const FIRST_PAGE_ADDRESS =
  "/admin/api/media?page=1&limit=24&sortBy=uploadedAt&sortOrder=desc";

/** A list answer naming `id`, so each request's answer can be told apart. */
function listOf(id: string): Response {
  return new Response(
    JSON.stringify({
      items: [{ id }],
      meta: {
        total: 1,
        page: 1,
        limit: 24,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

function refusal(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: { code, message: code } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A request held until `answer` is called with what it receives. */
function held(): {
  response: Promise<Response>;
  answer: (r: Response) => void;
} {
  let answer: (r: Response) => void = () => {};
  const response = new Promise<Response>(resolve => {
    answer = resolve;
  });
  return { response, answer };
}

const asked = (): string[] => network.mock.calls.map(call => call[0]);

/** A client as the admin's, registered as `QueryProvider` registers it. */
function adminClient(staleTime = QUERY_STALE_TIME): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime } },
  });
  setAdminQueryClient(client);
  return client;
}

/** The screen's read of its first page, as Media's list mounts it. */
function screenReads(client: QueryClient) {
  return renderHook(() => useMedia(mediaFirstPageParams()), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const ids = (data: { data: Array<{ id: string }> } | undefined) =>
  data?.data.map(item => item.id);

beforeEach(() => {
  network.mockReset();
  viaAuthFetch.length = 0;
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Media's first page, read ahead", () => {
  it("is the screen's read: the screen finds it on its way and asks nothing more", async () => {
    const client = adminClient();
    const early = held();
    network.mockImplementationOnce(() => early.response);
    startMediaFirstPage();
    expect(asked()).toEqual([FIRST_PAGE_ADDRESS]);
    // POPULATION CONTROL: the read went out as is, not through authFetch.
    expect(viaAuthFetch).toEqual([]);

    const screen = screenReads(client);
    early.answer(listOf("early"));
    await waitFor(() =>
      expect(ids(screen.result.current.data)).toEqual(["early"])
    );
    expect(asked()).toHaveLength(1);
  });

  it("asks nothing where a fresh answer is there, or the read is on its way", async () => {
    const client = adminClient();
    network.mockImplementation(() => Promise.resolve(listOf("first")));
    startMediaFirstPage();
    startMediaFirstPage();
    expect(asked()).toHaveLength(1);
    await waitFor(() =>
      expect(
        client.getQueryState(mediaListKey(mediaFirstPageParams()))?.status
      ).toBe("success")
    );
    startMediaFirstPage();
    expect(asked()).toHaveLength(1);
  });

  it("is replaced by a change to the library while it is on its way", async () => {
    // Media is open and its answer stale; a pointer crossing Media's link
    // starts a read; an upload then refreshes the list. The screen must end
    // on the answer asked after the upload, never the one from before it.
    const client = adminClient(0);
    network.mockImplementationOnce(() => Promise.resolve(listOf("before")));
    const screen = screenReads(client);
    await waitFor(() =>
      expect(ids(screen.result.current.data)).toEqual(["before"])
    );

    const early = held();
    network.mockImplementationOnce(() => early.response);
    startMediaFirstPage();
    expect(asked()).toHaveLength(2);
    network.mockImplementationOnce(() =>
      Promise.resolve(listOf("after upload"))
    );
    await act(() => client.invalidateQueries({ queryKey: ["media"] }));
    // The read from before the upload lands late; it is not what is shown.
    early.answer(listOf("from before the upload"));
    await waitFor(() =>
      expect(ids(screen.result.current.data)).toEqual(["after upload"])
    );
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(ids(screen.result.current.data)).toEqual(["after upload"]);
  });

  it("refused while the screen reads it, is asked again as the screen asks, never shown as an error", async () => {
    const client = adminClient();
    const early = held();
    network
      .mockImplementationOnce(() => early.response)
      .mockImplementationOnce(() => Promise.resolve(listOf("refreshed")));
    startMediaFirstPage();
    const screen = screenReads(client);
    // An expired session: the early read is refused.
    early.answer(refusal(401, "TOKEN_EXPIRED"));
    await waitFor(() =>
      expect(ids(screen.result.current.data)).toEqual(["refreshed"])
    );
    expect(screen.result.current.isError).toBe(false);
    // Asked again through authFetch, which refreshes a session or signs in.
    expect(viaAuthFetch).toEqual([FIRST_PAGE_ADDRESS]);
  });

  /**
   * A reader who may not read Media is refused for good: asked again, the
   * read is only refused again, a second request the route's guard already
   * answered. The control is the case above, a refusal a refreshed session
   * changes, which is asked again.
   */
  it("refused as forbidden while the screen reads it, is not asked again", async () => {
    const client = adminClient();
    const early = held();
    network.mockImplementationOnce(() => early.response);
    startMediaFirstPage();
    const screen = screenReads(client);
    early.answer(refusal(403, "FORBIDDEN"));
    await waitFor(() => expect(screen.result.current.isError).toBe(true));
    expect(asked()).toHaveLength(1);
    expect(viaAuthFetch).toEqual([]);
  });

  /**
   * The route is preloaded by each way into it, a link's hover and the visit
   * itself among them, and each start asks again where nothing is kept. A
   * refusal for good is kept, so the next start asks nothing; a refusal a
   * session could change is not, and the next start asks again (the case
   * below).
   */
  it("refused for good with no screen reading it, is not asked again by the next start", async () => {
    const client = adminClient();
    network.mockImplementation(() =>
      Promise.resolve(refusal(403, "FORBIDDEN"))
    );
    startMediaFirstPage();
    await waitFor(() =>
      expect(
        client.getQueryState(mediaListKey(mediaFirstPageParams()))?.status
      ).toBe("error")
    );
    startMediaFirstPage();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(asked()).toHaveLength(1);
  });

  /**
   * A passing failure is not the answer: the admin's reads retry a 503 by
   * their own rule, so the screen waiting on the entry asks again as it asks,
   * as it would after an expired session.
   */
  it("failed for a passing reason while the screen reads it, is asked again as the screen asks", async () => {
    const client = adminClient();
    const early = held();
    network
      .mockImplementationOnce(() => early.response)
      .mockImplementationOnce(() => Promise.resolve(listOf("recovered")));
    startMediaFirstPage();
    const screen = screenReads(client);
    early.answer(refusal(503, "SERVICE_UNAVAILABLE"));
    await waitFor(() =>
      expect(ids(screen.result.current.data)).toEqual(["recovered"])
    );
    expect(screen.result.current.isError).toBe(false);
  });

  it("failed for a passing reason with no screen reading it, is asked again by the next start", async () => {
    adminClient();
    network.mockImplementation(() =>
      Promise.resolve(refusal(503, "SERVICE_UNAVAILABLE"))
    );
    startMediaFirstPage();
    await waitFor(() => expect(asked()).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    startMediaFirstPage();
    await waitFor(() => expect(asked()).toHaveLength(2));
  });

  it("refused with no screen reading it, leaves nothing behind and moves no one", async () => {
    const client = adminClient();
    network.mockImplementationOnce(() =>
      Promise.resolve(refusal(401, "AUTH_REQUIRED"))
    );
    startMediaFirstPage();
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .find({ queryKey: mediaListKey(mediaFirstPageParams()), exact: true })
      ).toBeUndefined()
    );
    // Never through authFetch: its 401 would move the visitor to sign in.
    expect(viaAuthFetch).toEqual([]);
    // A screen mounted later asks for itself, with no failure to draw.
    network.mockImplementationOnce(() => Promise.resolve(listOf("signed in")));
    const screen = screenReads(client);
    await waitFor(() =>
      expect(ids(screen.result.current.data)).toEqual(["signed in"])
    );
  });
});
