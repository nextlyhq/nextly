/**
 * The signed-in person's recent items: the read, which names its limit and
 * is the person's own session's, and the record of an open, sent once per
 * item an editor shows. The requests are asserted as they leave the page,
 * through the mocked `protectedApi`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  confirmLabels,
  forgetPerson,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";
import type { OpenedOutcome } from "@admin/lib/navigation/opened-document";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

import {
  type RecentItem,
  type RecentTarget,
  useRecentItems,
  useRecordOpen,
} from "../useRecentItems";

const ITEM: RecentItem = {
  targetType: "entry",
  targetSlug: "posts",
  entryId: "p1",
  title: "Hello",
  openedAt: "2026-12-18T09:00:00.000Z",
};

/** An editor's document on screen. */
const SHOWN = { title: "Hello" };
type Shown = { outcome: OpenedOutcome | undefined };

let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** Let every settled promise's handlers run. */
async function settle() {
  await act(async () => {
    await new Promise(done => setTimeout(done, 0));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockReset();
  api.post.mockReset();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  resetDeviceMemoryForTests();
  confirmLabels({ user: "ana", schemaVersion: "1", permissionVersion: "p1" });
  api.get.mockResolvedValue({ items: [ITEM] });
  api.post.mockResolvedValue({ message: "Recorded.", recorded: true });
});

describe("the person's recent items", () => {
  it("reads the person's newest, as the server answers them", async () => {
    const { result } = renderHook(() => useRecentItems(), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual([ITEM]));
    expect(api.get).toHaveBeenCalledWith("/me/recent");
  });

  it("never draws the last person's for the next one confirmed in the page", async () => {
    const { result } = renderHook(() => useRecentItems(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([ITEM]));

    // The next person's own read is still on its way.
    api.get.mockReturnValue(new Promise(() => {}));
    act(() => {
      forgetPerson();
      confirmLabels({
        user: "ben",
        schemaVersion: "1",
        permissionVersion: "p1",
      });
    });

    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });
});

describe("recording an open", () => {
  const entry = (entryId: string): RecentTarget => ({
    targetType: "entry",
    targetSlug: "posts",
    entryId,
  });

  it("records the item once while the editor stays on it, and again for another", async () => {
    const { rerender } = renderHook(
      ({ target }: { target: RecentTarget }) =>
        useRecordOpen(target, { title: "Hello" }),
      { wrapper, initialProps: { target: entry("p1") } }
    );
    await settle();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenLastCalledWith("/me/recent", entry("p1"));

    // Drawn again with an equal target: not a second open.
    rerender({ target: entry("p1") });
    await settle();
    expect(api.post).toHaveBeenCalledTimes(1);

    // Another entry, then a Single.
    rerender({ target: entry("p2") });
    await settle();
    rerender({ target: { targetType: "single", targetSlug: "home" } });
    await settle();
    expect(api.post.mock.calls.map(call => call[1])).toEqual([
      entry("p1"),
      entry("p2"),
      { targetType: "single", targetSlug: "home" },
    ]);
  });

  it("records nothing until the editor shows its document", async () => {
    const { rerender } = renderHook(
      ({ outcome }: { outcome: OpenedOutcome | undefined }) =>
        useRecordOpen(entry("p1"), outcome),
      { wrapper, initialProps: { outcome: undefined } as Shown }
    );
    await settle();
    expect(api.post).not.toHaveBeenCalled();

    // Refused, missing, or its read failed.
    rerender({ outcome: "not-opened" });
    await settle();
    expect(api.post).not.toHaveBeenCalled();

    rerender({ outcome: { title: "Hello" } });
    await settle();
    expect(api.post).toHaveBeenCalledTimes(1);

    // A title changed while the editor stays on the entry: the same open.
    rerender({ outcome: { title: "Hello again" } });
    await settle();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("reads the person's recent items again once an open is recorded", async () => {
    renderHook(() => useRecentItems(), { wrapper });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    renderHook(() => useRecordOpen(entry("p1"), SHOWN), { wrapper });

    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("says nothing when the record fails, and throws nowhere", async () => {
    api.post.mockRejectedValue(new Error("offline"));
    renderHook(() => useRecordOpen(entry("p1"), SHOWN), { wrapper });
    await settle();
    expect(api.post).toHaveBeenCalledTimes(1);
  });
});
