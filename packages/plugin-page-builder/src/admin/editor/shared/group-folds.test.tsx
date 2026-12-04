// @vitest-environment jsdom

/**
 * The Design panel's folds, kept per author: on a first visit only a tab's
 * first group is open; once the author opens or closes one, what they left
 * is kept. A group the author's record has never named, such as a section
 * added to the tab since, follows the first-visit rule, so the tab's first
 * group is open for them too, until they fold it.
 *
 * @module admin/editor/shared/group-folds.test
 */
import type { PreferenceStore } from "@nextlyhq/builder";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useDesignFolds, type FirstGroup } from "./group-folds";

/** A store holding `text`, as the author's preferences would. */
function storeOf(
  text: string | null
): PreferenceStore & { text: () => string | null } {
  let held = text;
  return {
    read: () => held,
    write: next => {
      held = next;
    },
    text: () => held,
  } as PreferenceStore & { text: () => string | null };
}

const FIRST: FirstGroup = { shown: "font-roles", now: () => "font-roles" };

describe("a tab's folds", () => {
  it("opens only the first group on a first visit", () => {
    const { result } = renderHook(() =>
      useDesignFolds(storeOf(null), "type", FIRST)
    );
    expect(result.current.folded.has("font-roles")).toBe(false);
    expect(result.current.folded.has("type")).toBe(true);
  });

  it("opens the first group a kept record never named, and keeps the rest as left", () => {
    // Kept before the Fonts section could fold: only the type scale open.
    const store = storeOf(JSON.stringify({ type: ["type"] }));
    const { result } = renderHook(() => useDesignFolds(store, "type", FIRST));
    expect(result.current.folded.has("font-roles")).toBe(false);
    expect(result.current.folded.has("type")).toBe(false);
    expect(result.current.folded.has("text-styles")).toBe(true);
    expect(result.current.folded.has("fonts")).toBe(true);
  });

  it("keeps the first group folded once the author folds it, across a reload", () => {
    const store = storeOf(JSON.stringify({ type: ["type"] }));
    const { result } = renderHook(() => useDesignFolds(store, "type", FIRST));
    act(() => result.current.onFold("font-roles", true));
    expect(result.current.folded.has("font-roles")).toBe(true);
    const again = storeOf(store.text());
    const reloaded = renderHook(() => useDesignFolds(again, "type", FIRST));
    expect(reloaded.result.current.folded.has("font-roles")).toBe(true);
    expect(reloaded.result.current.folded.has("type")).toBe(false);
    // Opened again, it is open, and no longer kept folded.
    act(() => reloaded.result.current.onFold("font-roles", false));
    expect(reloaded.result.current.folded.has("font-roles")).toBe(false);
    // A record with nothing folded is the record of open groups alone.
    expect(JSON.parse(again.text() ?? "null")).toEqual({
      type: ["type", "font-roles"],
    });
  });
});
