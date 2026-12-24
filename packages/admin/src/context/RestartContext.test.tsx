// What: tests for the minimum display time behaviour of RestartContext.
// Why: apply operations can finish in under 100 ms (metadata-only changes),
// and without a minimum display time React batches the isRestarting
// false -> true -> false transition in the same render cycle and the
// RestartOverlay never actually paints. These tests lock in the 800 ms
// minimum so users always get visual feedback.
import { toast } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CURRENT_USER_CAPABILITIES_KEY } from "@admin/hooks/current-user-access";

import { RestartProvider, useRestart } from "./RestartContext";

// Minimal wrapper: RestartProvider uses useQueryClient for cache invalidation.
function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <RestartProvider>{children}</RestartProvider>
      </QueryClientProvider>
    );
  };
}

describe("RestartContext minimum display time", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps isRestarting true for at least 800ms after startRestart even if stopRestart is called immediately", () => {
    const { result } = renderHook(() => useRestart(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.startRestart();
    });
    expect(result.current.isRestarting).toBe(true);

    act(() => {
      result.current.stopRestart(true, "done");
    });
    // Still true right after stop: min display time has not elapsed.
    expect(result.current.isRestarting).toBe(true);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    // Still true at 500ms.
    expect(result.current.isRestarting).toBe(true);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    // Now past 800ms - should flip to false.
    expect(result.current.isRestarting).toBe(false);
  });

  it("flips to false immediately when 800ms has already elapsed by the time stopRestart is called", () => {
    const { result } = renderHook(() => useRestart(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.startRestart();
    });

    // Simulate a long apply: 1000ms elapses before stop is called.
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    act(() => {
      result.current.stopRestart(true, "done");
    });
    // Min display already satisfied, should flip immediately.
    expect(result.current.isRestarting).toBe(false);
  });
});

describe("RestartContext after an apply", () => {
  it("asks again what the user may do with each collection and Single", async () => {
    // A collection just created is missing from that answer, and filtered out
    // of the navigation, until it is asked again.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const refetch = vi.spyOn(queryClient, "refetchQueries");
    const { result } = renderHook(() => useRestart(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <RestartProvider>{children}</RestartProvider>
        </QueryClientProvider>
      ),
    });

    act(() => {
      result.current.startRestart();
      result.current.stopRestart(true, "done");
    });

    // Asked afresh, in place of any request under way.
    await waitFor(() =>
      expect(refetch).toHaveBeenCalledWith(
        { queryKey: CURRENT_USER_CAPABILITIES_KEY, type: "active" },
        { cancelRefetch: true }
      )
    );
  });
});

// The provider's two timers (the overlay's minimum display, and the 30 s
// safety hide) belong to one apply each. A timer that outlives its apply hides
// a later apply's overlay or reports a later apply as timed out, and one that
// outlives the provider sets state after it has gone, which in a test throws
// once the test's window has been torn down.
describe("RestartContext timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("leaves no timer behind once the provider unmounts with an overlay still showing", () => {
    const { result, unmount } = renderHook(() => useRestart(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.startRestart();
      result.current.stopRestart(true, "done");
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer behind once the provider unmounts during an apply", () => {
    const { result, unmount } = renderHook(() => useRestart(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.startRestart();
    });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a second apply's overlay up when the first apply's minimum display runs out", () => {
    const { result } = renderHook(() => useRestart(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.startRestart();
      result.current.stopRestart(true, "first");
    });
    act(() => {
      vi.advanceTimersByTime(100);
      result.current.startRestart();
    });
    act(() => {
      vi.advanceTimersByTime(800);
    });
    // The first apply's hide was due at 800 ms; the second apply is still
    // under way, so its overlay stays.
    expect(result.current.isRestarting).toBe(true);
  });

  it("does not report a finished apply as timed out when it was started twice", () => {
    const timedOut = vi.spyOn(toast, "error");
    const { result } = renderHook(() => useRestart(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.startRestart();
      result.current.startRestart();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
      result.current.stopRestart(true, "done");
    });
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(timedOut).not.toHaveBeenCalled();
    expect(result.current.isRestarting).toBe(false);
  });
});
