/**
 * The Content panel's pin and unpin, when the server does not save them, and
 * the move of this device's old pins, when it does.
 *
 * A pin the server refuses (the limit, a request that never arrived) is said
 * in a toast naming what was not saved, the limit's offering "View all pins",
 * where one can be unpinned; the panel goes on showing the pins as the server
 * has them, with no state of its own on the row. Once any of this device's
 * old pins is saved on the server, the move finished or not, the dashboard's
 * cards are asked again as well as the pins: Continue where you left off
 * draws the pins from its own answer, and either may have been read before
 * the move. A move that saved nothing asks for neither.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WIDGET_QUERIES_KEY } from "@admin/hooks/queries/widget-queries-key";

/** The person's pins on the server, and how it answers a write. */
const server = vi.hoisted(() => ({
  items: [] as {
    targetType: string;
    targetSlug: string;
    entryId: string;
    title: string;
    pinnedAt: string;
  }[],
  pinsReads: 0,
  write: (): Promise<unknown> => Promise.resolve({}),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: (path: string) => {
      if (path !== "/dashboard/pins") {
        return Promise.reject(new Error(`unexpected ${path}`));
      }
      server.pinsReads += 1;
      return Promise.resolve({ items: server.items, unreadableCount: 0 });
    },
    post: () => server.write(),
    delete: () => server.write(),
  },
}));

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("@admin/components/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui")>()),
  toast,
}));

const COLLECTIONS = "nextly:sidebar:pinned-collections";
const SINGLES = "nextly:sidebar:pinned-singles";

/** A refusal as the admin's API client throws one. */
function apiError(status: number, message: string): Error {
  return Object.assign(new Error(message), {
    status,
    code: status === 409 ? "CONFLICT" : "INTERNAL_ERROR",
  });
}

/**
 * The hook, from a fresh module: the move of the device's pins runs once per
 * page, and each case here is a page of its own.
 */
async function renderPins(storageKey: string, client: QueryClient) {
  vi.resetModules();
  const { useSidebarPins } = await import("../useSidebarPins");
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useSidebarPins({ storageKey }), { wrapper });
}

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => {
  window.localStorage.clear();
  server.items = [];
  server.pinsReads = 0;
  server.write = () => Promise.resolve({});
  toast.error.mockReset();
  toast.success.mockReset();
});

afterEach(cleanup);

describe("a Content panel pin the server does not save", () => {
  beforeEach(() => {
    // Nothing left on this device to move.
    window.localStorage.setItem("nextly:sidebar:pins-moved", "1");
  });

  it("at the limit, says what was not pinned in the server's words, offers View all pins, and leaves the pins as the server has them", async () => {
    server.write = () =>
      Promise.reject(
        apiError(409, "You can keep up to 20 pins. Unpin one first.")
      );
    const { result } = await renderPins(COLLECTIONS, newClient());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    act(() => result.current.togglePin("posts", "Posts"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const [message, options] = toast.error.mock.calls[0] as [
      string,
      { action?: { label: string } } | undefined,
    ];
    expect(message).toBe(
      "Posts was not pinned. You can keep up to 20 pins. Unpin one first."
    );
    expect(options?.action?.label).toBe("View all pins");
    // Read again from the server, which kept nothing: still not pinned.
    await waitFor(() => expect(server.pinsReads).toBe(2));
    expect(result.current.isPinned("posts")).toBe(false);
  });

  it("when the request fails, says what was not unpinned and to try again, and the pin stays", async () => {
    server.items = [
      {
        targetType: "single",
        targetSlug: "homepage",
        entryId: "",
        title: "Homepage",
        pinnedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    server.write = () => Promise.reject(new Error("Failed to fetch"));
    const { result } = await renderPins(SINGLES, newClient());
    await waitFor(() => expect(result.current.isPinned("homepage")).toBe(true));

    act(() => result.current.togglePin("homepage", "Homepage"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const [message, options] = toast.error.mock.calls[0] as [
      string,
      { action?: unknown } | undefined,
    ];
    expect(message).toBe("Homepage was not unpinned. Try again.");
    expect(options?.action).toBeUndefined();
    await waitFor(() => expect(server.pinsReads).toBe(2));
    expect(result.current.isPinned("homepage")).toBe(true);
  });
});

describe("moving this device's old pins to the server", () => {
  it("asks the dashboard's cards again, as well as the pins, once the pins are moved", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const client = newClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await renderPins(SINGLES, client);

    const asked = () =>
      invalidate.mock.calls.map(([filters]) =>
        JSON.stringify(filters?.queryKey)
      );
    await waitFor(() =>
      expect(asked()).toContain(JSON.stringify(["dashboard", "pins"]))
    );
    expect(asked()).toContain(JSON.stringify(WIDGET_QUERIES_KEY));
  });

  it("asks both again when the move saved a pin and then stopped, keeping the rest for a later load", async () => {
    window.localStorage.setItem(
      SINGLES,
      JSON.stringify(["homepage", "settings"])
    );
    // The first pin is saved; the second never arrives.
    const writes = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("Failed to fetch"));
    server.write = writes;
    const client = newClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await renderPins(SINGLES, client);

    const asked = () =>
      invalidate.mock.calls.map(([filters]) =>
        JSON.stringify(filters?.queryKey)
      );
    // Fails against reading again only after a finished move.
    await waitFor(() =>
      expect(asked()).toContain(JSON.stringify(["dashboard", "pins"]))
    );
    expect(asked()).toContain(JSON.stringify(WIDGET_QUERIES_KEY));
    expect(writes).toHaveBeenCalledTimes(2);
    // The device keeps its pins for the retry.
    expect(window.localStorage.getItem(SINGLES)).toBe(
      JSON.stringify(["homepage", "settings"])
    );
  });

  it("asks for neither when the move saved nothing", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const writes = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValue(new Error("Failed to fetch"));
    server.write = writes;
    const client = newClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await renderPins(SINGLES, client);

    await waitFor(() => expect(writes).toHaveBeenCalled());
    // Past the move's own answer.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(invalidate).not.toHaveBeenCalled();
  });
});
