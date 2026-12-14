/**
 * Where the reader is among a version's changes: every comparison chosen
 * starts at its first change, a return to an earlier one included.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useChangeNavigation } from "../useChangeNavigation";

const ORDER = ["title", "body", "slug"];

describe("useChangeNavigation", () => {
  it("moves through the changes and wraps round", () => {
    const { result } = renderHook(() => useChangeNavigation(ORDER, "previous"));

    act(() => result.current.move(1));
    expect(result.current.current).toBe("body");
    act(() => result.current.move(-1));
    act(() => result.current.move(-1));
    expect(result.current.current).toBe("slug");
  });

  it("starts at the first change of every comparison chosen, a return to an earlier one included", () => {
    const { result, rerender } = renderHook(
      ({ comparison }) => useChangeNavigation(ORDER, comparison),
      { initialProps: { comparison: "previous" } }
    );
    act(() => result.current.move(1));
    act(() => result.current.move(1));
    expect(result.current.position).toBe(2);

    rerender({ comparison: "published" });
    expect(result.current.position).toBe(0);

    // Back to the first comparison: its first change, not where it was left.
    rerender({ comparison: "previous" });
    expect(result.current.position).toBe(0);
    expect(result.current.current).toBe("title");
  });
});
