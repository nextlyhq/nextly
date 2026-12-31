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
 *
 * A device pin the server has no room for stays on the device: the first move
 * that leaves pins over says so once, with View all pins; a later load moves
 * the leftovers only into the room the pins it read leave, without a word.
 *
 * The move's code is fetched only by a device that still keeps pins, and again
 * by a later mount where it did not arrive.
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

/** `count` entry pins, as the server answers them. */
function entryPins(count: number) {
  return Array.from({ length: count }, (_, n) => ({
    targetType: "collection",
    targetSlug: "posts",
    entryId: `p${n}`,
    title: `Post ${n}`,
    pinnedAt: "2026-12-01T00:00:00.000Z",
  }));
}
vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: (path: string) => {
      if (path !== "/dashboard/pins") {
        return Promise.reject(new Error(`unexpected ${path}`));
      }
      server.pinsReads += 1;
      return Promise.resolve({
        items: server.items,
        unreadableCount: 0,
        meta: { limit: 20 },
      });
    },
    post: () => server.write(),
    delete: () => server.write(),
  },
}));

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
}));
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

/** The server confirms `user` on this page. */
async function confirm(user: string): Promise<void> {
  const { confirmLabels } = await import(
    "@admin/lib/device-memory/device-memory"
  );
  act(() =>
    confirmLabels({ user, permissionVersion: "1", schemaVersion: "1" })
  );
}

/**
 * The hook, from a fresh module: the move of the device's pins runs once per
 * page, and each case here is a page of its own.
 */
async function renderPins(
  storageKey: string,
  client: QueryClient,
  /** Whom the server confirmed before the panel is drawn; null for nobody yet. */
  person: string | null = "ana"
) {
  vi.resetModules();
  const { useSidebarPins } = await import("../useSidebarPins");
  if (person !== null) await confirm(person);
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
  toast.warning.mockReset();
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

describe("the code of the move", () => {
  const MOVE = "../move-this-devices-pins";

  afterEach(() => vi.doUnmock(MOVE));

  it("is fetched by a device that keeps old pins, and by no other", async () => {
    const fetched = vi.fn();
    vi.doMock(MOVE, async importOriginal => {
      fetched();
      return importOriginal();
    });

    const without = await renderPins(SINGLES, newClient());
    await waitFor(() => expect(without.result.current.isLoaded).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(fetched).not.toHaveBeenCalled();
    without.unmount();

    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    await renderPins(SINGLES, newClient());
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(1));
  });

  it("is asked for again where it did not arrive, and the pins stay until then", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const writes = vi.fn<() => Promise<unknown>>().mockResolvedValue({});
    server.write = writes;
    vi.doMock(MOVE, () => {
      throw new Error("Failed to fetch dynamically imported module");
    });

    const first = await renderPins(SINGLES, newClient());
    await waitFor(() => expect(first.result.current.isLoaded).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(writes).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(SINGLES)).toBe(
      JSON.stringify(["homepage"])
    );
    first.unmount();

    // The same page, without a reload: the panel is drawn once more.
    vi.doUnmock(MOVE);
    const { useSidebarPins } = await import("../useSidebarPins");
    const client = newClient();
    renderHook(() => useSidebarPins({ storageKey: SINGLES }), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(window.localStorage.getItem(SINGLES)).toBeNull()
    );
  });
});

describe("someone else confirmed while the move's code is on its way", () => {
  const MOVE = "../move-this-devices-pins";

  afterEach(() => vi.doUnmock(MOVE));

  it("saves the earlier person's pins to nobody", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const writes = vi.fn<() => Promise<unknown>>().mockResolvedValue({});
    server.write = writes;
    let arrive: () => void = () => undefined;
    const coming = new Promise<void>(resolve => (arrive = resolve));
    const arrived = vi.fn();
    vi.doMock(MOVE, async importOriginal => {
      await coming;
      arrived();
      return importOriginal();
    });

    await renderPins(SINGLES, newClient());
    // A host app replaced the cookie: no sign-out, so nothing was forgotten.
    await confirm("ben");
    arrive();

    await waitFor(() => expect(arrived).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(writes).not.toHaveBeenCalled();
  });
});

describe("whose pins this device's are", () => {
  /** Past the fetch of the move's code and its first write. */
  const settle = () => new Promise(resolve => setTimeout(resolve, 80));

  it("sends none until the server has confirmed someone on this page", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const writes = vi.fn<() => Promise<unknown>>().mockResolvedValue({});
    server.write = writes;

    await renderPins(SINGLES, newClient(), null);
    await settle();
    expect(writes).not.toHaveBeenCalled();

    await confirm("ana");
    await waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
  });

  it("sends none on a later page as someone else, and all once the first person is back", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["homepage"]));
    const writes = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValue({});
    server.write = writes;
    // Ana's page, whose move the server never answered.
    const first = await renderPins(SINGLES, newClient(), "ana");
    await waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    first.unmount();

    const second = await renderPins(SINGLES, newClient(), "ben");
    await settle();
    expect(writes).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(SINGLES)).toBe(
      JSON.stringify(["homepage"])
    );
    second.unmount();

    await renderPins(SINGLES, newClient(), "ana");
    await waitFor(() => expect(writes).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(window.localStorage.getItem(SINGLES)).toBeNull()
    );
  });
});

describe("device pins the server has no room for", () => {
  it("are kept on the device, and the first move that leaves some over says so once, with View all pins", async () => {
    window.localStorage.setItem(
      SINGLES,
      JSON.stringify(["homepage", "settings", "about"])
    );
    // The first fits; the person is then at their limit.
    server.write = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({})
      .mockRejectedValue(
        apiError(409, "You can keep up to 20 pins. Unpin one first.")
      );

    await renderPins(SINGLES, newClient());

    // Fails against settling every refusal: nothing is said, and both are lost.
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    const [message, options] = toast.warning.mock.calls[0] as [
      string,
      { action?: { label: string } } | undefined,
    ];
    expect(message).toBe("2 pins were not moved. You can keep up to 20 pins.");
    expect(options?.action?.label).toBe("View all pins");
    expect(window.localStorage.getItem(SINGLES)).toBe(
      JSON.stringify(["settings", "about"])
    );
  });

  it("are not sent, and nothing is said, on a later load at the limit", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["settings", "about"]));
    window.localStorage.setItem("nextly:sidebar:pins-left", "1");
    server.items = entryPins(20);
    const writes = vi.fn<() => Promise<unknown>>().mockResolvedValue({});
    server.write = writes;

    const { result } = await renderPins(SINGLES, newClient());

    await waitFor(() => expect(result.current.isLoaded).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(writes).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(SINGLES)).toBe(
      JSON.stringify(["settings", "about"])
    );
  });

  it("move into the room an unpin left, oldest first, as many as fit, and nothing is said", async () => {
    window.localStorage.setItem(SINGLES, JSON.stringify(["settings", "about"]));
    window.localStorage.setItem("nextly:sidebar:pins-left", "1");
    // One pin removed since: room for one.
    server.items = entryPins(19);
    const writes = vi.fn<() => Promise<unknown>>().mockResolvedValue({});
    server.write = writes;

    await renderPins(SINGLES, newClient());

    await waitFor(() =>
      expect(window.localStorage.getItem(SINGLES)).toBe(
        JSON.stringify(["about"])
      )
    );
    expect(writes).toHaveBeenCalledTimes(1);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
