/**
 * Media's view and its loading outline's view come from one answer,
 * `keptMediaViewMode()`: for every value a device may keep, Media's first
 * render starts from exactly what the outline drew, so the two never draw
 * different views. Choosing a view keeps it for the next visit.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  keptMediaViewMode,
  MEDIA_VIEW_MODE_KEY,
  useMediaViewMode,
} from "../media-library-view";

afterEach(() => window.localStorage.clear());

describe("Media's view", () => {
  it.each([
    ["nothing kept", null, "grid"],
    ["the list kept", "list", "list"],
    ["the grid kept", "grid", "grid"],
    ["something else kept", "table", "grid"],
  ] as const)(
    "starts from the outline's answer with %s",
    (_label, kept, view) => {
      if (kept !== null) window.localStorage.setItem(MEDIA_VIEW_MODE_KEY, kept);
      const seen: string[] = [];
      renderHook(() => {
        const [mode] = useMediaViewMode();
        seen.push(mode);
      });

      expect(keptMediaViewMode()).toBe(view);
      // Every render, the first included, holds that one answer.
      expect(new Set(seen)).toEqual(new Set([view]));
    }
  );

  it("keeps a chosen view for the next visit", () => {
    const { result } = renderHook(() => useMediaViewMode());
    act(() => result.current[1]("list"));

    expect(result.current[0]).toBe("list");
    expect(window.localStorage.getItem(MEDIA_VIEW_MODE_KEY)).toBe("list");
    expect(keptMediaViewMode()).toBe("list");
  });
});
