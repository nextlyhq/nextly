/**
 * The release screens' clock: moved on once a minute while it ticks, and
 * still, with no timer at all, while it does not; reading the time at once
 * when it starts.
 *
 * @module components/features/releases/__tests__/useMinuteClock.test
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { relativeTime } from "../release-time";
import { useMinuteClock } from "../useMinuteClock";

afterEach(() => {
  vi.useRealTimers();
});

describe("the minute clock", () => {
  it("moves on once a minute while it ticks", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { result } = renderHook(() => useMinuteClock());
    expect(result.current).toBe(0);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(60_000);
  });

  it("sets no timer and stays still while it does not tick", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const started = vi.spyOn(window, "setInterval");
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useMinuteClock(false);
    });
    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(started).not.toHaveBeenCalled();
    expect(renders).toBe(1);
    expect(result.current).toBe(0);
  });

  it("reads the time at once when it starts ticking", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { result, rerender } = renderHook(
      ({ ticking }: { ticking: boolean }) => useMinuteClock(ticking),
      { initialProps: { ticking: false } }
    );
    vi.setSystemTime(90_000);
    rerender({ ticking: true });
    expect(result.current).toBe(90_000);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(150_000);
  });

  it("reads the time again whenever the screen is drawn while it ticks", () => {
    // A release runs between two ticks, and its screen is drawn again when
    // its new state arrives. The time it says must be read then, not at the
    // last tick, or a release that just ran reads as still to come.
    vi.useFakeTimers();
    const ran = Date.parse("2026-11-25T23:43:00.000Z");
    vi.setSystemTime(ran - 50_000);
    const { result, rerender } = renderHook(() =>
      relativeTime(ran, useMinuteClock())
    );
    // The clock is held still from here: no tick falls between the reads.
    const at = (offset: number) => {
      vi.setSystemTime(ran + offset);
      rerender();
      return result.current;
    };
    expect(at(-30_000)).toBe("in under a minute");
    expect(at(0)).toBe("just now");
    expect(at(30_000)).toBe("just now");
    expect(at(59_000)).toBe("just now");
  });

  it("holds one time across draws less than a second apart", () => {
    // Query keys are built from this time, so two draws close together must
    // see one value, not a new one each, or each draw adds a cache entry.
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { result, rerender } = renderHook(() => useMinuteClock());
    const first = result.current;
    vi.setSystemTime(1_000_400);
    rerender();
    expect(result.current).toBe(first);
    vi.setSystemTime(1_000_900);
    rerender();
    expect(result.current).toBe(first);
  });
});
