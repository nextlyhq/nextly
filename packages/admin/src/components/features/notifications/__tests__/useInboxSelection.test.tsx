/**
 * The Inbox page's chosen items: at most as many as one mark may name, and
 * each one judged by its latest state when a newer answer lists it.
 *
 * @module components/features/notifications/__tests__/useInboxSelection.test
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Notice } from "../notices-api";
import { MAX_CHOSEN, refreshed, useInboxSelection } from "../useInboxSelection";

function alert(id: string, fixed: boolean): Notice {
  const at = new Date().toISOString();
  return {
    id,
    kind: "releases.overdue",
    title: `Alert ${id}`,
    subject: { type: "release", id: `r-${id}`, link: null, gone: false },
    createdAt: at,
    updatedAt: at,
    readAt: null,
    intent: "operational",
    critical: false,
    resolvedAt: fixed ? at : null,
    doneAt: null,
    group: null,
  };
}

describe("the Inbox page's chosen items", () => {
  it("chooses no more than one mark may name, and lets go of one to choose another", () => {
    const { result } = renderHook(() => useInboxSelection(undefined));
    act(() => {
      for (let n = 0; n < MAX_CHOSEN; n += 1) {
        result.current.choose(alert(`a${n}`, true), true);
      }
    });
    expect(result.current.chosen.size).toBe(MAX_CHOSEN);
    expect(result.current.full).toBe(true);
    act(() => result.current.choose(alert("extra", true), true));
    expect(result.current.chosen.has("extra")).toBe(false);
    act(() => result.current.choose(alert("a0", true), false));
    act(() => result.current.choose(alert("extra", true), true));
    expect(result.current.chosen.has("extra")).toBe(true);
    expect(result.current.chosen.size).toBe(MAX_CHOSEN);
  });

  it("takes a chosen item's state from a newer answer that lists it", () => {
    const open = alert("x", false);
    const { result, rerender } = renderHook(
      ({ rows }: { rows: Notice[] | undefined }) => useInboxSelection(rows),
      { initialProps: { rows: undefined as Notice[] | undefined } }
    );
    act(() => result.current.choose(open, true));
    expect(result.current.chosen.get("x")?.resolvedAt).toBe(null);
    // Fixed since it was chosen: the next answer says so.
    rerender({ rows: [alert("x", true), alert("y", true)] });
    expect(result.current.chosen.get("x")?.resolvedAt).not.toBe(null);
    // An item not chosen is not chosen by being listed.
    expect(result.current.chosen.has("y")).toBe(false);
  });

  it("keeps the same map when an answer changes nothing chosen", () => {
    const one = alert("x", false);
    const chosen = new Map([["x", one]]);
    expect(refreshed(chosen, [one, alert("y", true)])).toBe(chosen);
  });
});
