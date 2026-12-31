/**
 * An editor opened again on the same document, in the same page session (a
 * remount, or leaving the page and coming back), asks the server again for
 * the author's recovery point rather than offering the answer it read the
 * last time it opened.
 *
 * That earlier answer is old news: the editor recorded newer work into the
 * point since, or a save emptied it. Offered again, it shows work from
 * minutes ago as the "changes from your last visit", and a Save that keeps
 * it finds the point changed and stores nothing.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { VersionScope } from "@admin/services/versionApi";

const { getSpy } = vi.hoisted(() => ({ getSpy: vi.fn() }));
vi.mock("@admin/services/versionApi", () => ({
  versionApi: { getAutosave: getSpy },
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: "en", locales: [], enabled: true }),
}));
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "author-1",
}));

import {
  useAutosaveRecovery,
  useStartRecoveryPointRead,
} from "../useAutosaveRecovery";

const SCOPE: VersionScope = {
  kind: "collection",
  slug: "posts",
  entryId: "e1",
};

const EARLIER = {
  snapshot: { title: "earlier" },
  updatedAt: "2026-08-17T10:00:00.000Z",
  locale: null,
};
const NEWER = {
  snapshot: { title: "newer" },
  updatedAt: "2026-08-17T10:08:00.000Z",
  locale: null,
};

/** One client for every open, as the admin keeps one for the whole session. */
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

function useOffer(scope: VersionScope | null) {
  const form = useForm<Record<string, unknown>>({
    defaultValues: { title: "stored" },
  });
  return useAutosaveRecovery({ scope, form, locale: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe("an editor opened again on the same document", () => {
  it("offers the point the server holds now, not the one read when it last opened", async () => {
    const { wrapper } = setup();
    getSpy.mockResolvedValue(EARLIER);
    const first = renderHook(() => useOffer(SCOPE), { wrapper });
    await waitFor(() =>
      expect(first.result.current.offer?.snapshot).toEqual(EARLIER.snapshot)
    );
    first.unmount();

    // Recorded since: newer work in the same point.
    getSpy.mockResolvedValue(NEWER);
    const offered: unknown[] = [];
    const again = renderHook(
      () => {
        const recovery = useOffer(SCOPE);
        offered.push(recovery.offer?.snapshot ?? null);
        return recovery;
      },
      { wrapper }
    );

    await waitFor(() =>
      expect(again.result.current.offer?.snapshot).toEqual(NEWER.snapshot)
    );
    expect(again.result.current.offer?.savedAt).toEqual(
      new Date(NEWER.updatedAt)
    );
    // Never the earlier answer, not even while the read was on its way.
    expect(offered).not.toContainEqual(EARLIER.snapshot);
  });

  it("is not resolved, and offers nothing, until the new read answers", async () => {
    const { wrapper } = setup();
    getSpy.mockResolvedValue(EARLIER);
    const first = renderHook(() => useOffer(SCOPE), { wrapper });
    await waitFor(() => expect(first.result.current.offer).not.toBeNull());
    first.unmount();

    let answer: (point: typeof NEWER | null) => void = () => {};
    getSpy.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    const again = renderHook(() => useOffer(SCOPE), { wrapper });

    expect(again.result.current.isResolved).toBe(false);
    expect(again.result.current.offer).toBeNull();

    // A save since emptied the point: nothing to offer, and that is final.
    answer(null);
    await waitFor(() => expect(again.result.current.isResolved).toBe(true));
    expect(again.result.current.offer).toBeNull();
  });

  it("is read again by the page's early read, too", async () => {
    const { wrapper } = setup();
    getSpy.mockResolvedValue(EARLIER);
    const first = renderHook(() => useOffer(SCOPE), { wrapper });
    await waitFor(() => expect(first.result.current.offer).not.toBeNull());
    first.unmount();
    expect(getSpy).toHaveBeenCalledTimes(1);

    getSpy.mockResolvedValue(NEWER);
    renderHook(() => useStartRecoveryPointRead(SCOPE), { wrapper });
    expect(getSpy).toHaveBeenCalledTimes(2);

    // The editor takes that read rather than asking a third time.
    const again = renderHook(() => useOffer(SCOPE), { wrapper });
    await waitFor(() =>
      expect(again.result.current.offer?.snapshot).toEqual(NEWER.snapshot)
    );
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it("keeps the answer of another editor of the same document that is still open", async () => {
    // An entry's quick edit of itself: a second editor of the same document
    // opens and closes while the first stays open.
    const { wrapper } = setup();
    getSpy.mockResolvedValue(EARLIER);
    const page = renderHook(() => useOffer(SCOPE), { wrapper });
    await waitFor(() => expect(page.result.current.offer).not.toBeNull());
    const quickEdit = renderHook(() => useOffer(SCOPE), { wrapper });
    await waitFor(() => expect(quickEdit.result.current.offer).not.toBeNull());

    quickEdit.unmount();
    page.rerender();

    // Still offered, still the answer it opened with, and nothing read again.
    expect(page.result.current.offer?.snapshot).toEqual(EARLIER.snapshot);
    expect(page.result.current.isResolved).toBe(true);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("is not read again on every render of the page after the read failed", async () => {
    const { client, wrapper } = setup();
    getSpy.mockRejectedValue(new Error("network"));
    const page = renderHook(() => useStartRecoveryPointRead(SCOPE), {
      wrapper,
    });
    await waitFor(() =>
      expect(
        client.getQueryState(["autosave-recovery", "collection", "posts", "e1"])
          ?.status
      ).toBe("error")
    );

    page.rerender();
    page.rerender();

    expect(getSpy).toHaveBeenCalledTimes(1);
  });
});
