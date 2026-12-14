// @vitest-environment jsdom
/**
 * In-place editing asked of from outside the editor's body: a page's new
 * header starts being edited once the canvas draws it, and deleting a header
 * & footer that is being edited ends that editing.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RegionCardFacts } from "../../page-layout";

import {
  askToEditRegion,
  askToEndRegionEditing,
  forgetRegionEditAsk,
  isEditingRegionOf,
} from "./region-edit-asks";
import { useRegionAsks } from "./region-editing";

const card = (setId: string, area: "header" | "footer"): RegionCardFacts => ({
  area,
  componentId: `${setId}-${area}`,
  setId,
  setTitle: setId,
  starter: false,
});

interface Props {
  cards: readonly RegionCardFacts[];
  area: "header" | "footer" | undefined;
}

function harness(initial: Props) {
  const requestEdit = vi.fn();
  const done = vi.fn();
  const view = renderHook(
    (props: Props) => useRegionAsks({ ...props, requestEdit, done }),
    { initialProps: initial }
  );
  return { ...view, requestEdit, done };
}

afterEach(() => {
  forgetRegionEditAsk("pricing");
  forgetRegionEditAsk("site");
});

describe("in-place editing asked of from outside", () => {
  it("starts editing the new header once its header & footer is drawn, and only then", () => {
    const { rerender, requestEdit } = harness({
      cards: [card("site", "header"), card("site", "footer")],
      area: undefined,
    });
    act(() => askToEditRegion("pricing", "header"));
    // The site's own header is drawn still: editing it would change every page.
    expect(requestEdit).not.toHaveBeenCalled();
    rerender({
      cards: [card("pricing", "header"), card("site", "footer")],
      area: undefined,
    });
    expect(requestEdit).toHaveBeenCalledTimes(1);
    expect(requestEdit).toHaveBeenCalledWith("header");
    // Asked once: drawn again, it does not start again.
    rerender({ cards: [card("pricing", "header")], area: undefined });
    expect(requestEdit).toHaveBeenCalledTimes(1);
  });

  it("starts nothing once the ask is taken back", () => {
    const { rerender, requestEdit } = harness({ cards: [], area: undefined });
    act(() => askToEditRegion("pricing", "header"));
    act(() => forgetRegionEditAsk("pricing"));
    rerender({ cards: [card("pricing", "header")], area: undefined });
    expect(requestEdit).not.toHaveBeenCalled();
  });

  it("ends the editing of a header & footer deleted while it is edited, even once it is no longer drawn", () => {
    const { rerender, done } = harness({
      cards: [card("pricing", "header")],
      area: "header",
    });
    // Deleted: the page's canvas no longer draws it.
    rerender({ cards: [], area: "header" });
    act(() => askToEndRegionEditing("pricing"));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("leaves the editing of another header & footer alone", () => {
    const { done } = harness({
      cards: [card("site", "header")],
      area: "header",
    });
    act(() => askToEndRegionEditing("pricing"));
    expect(done).not.toHaveBeenCalled();
  });
});

describe("whether a header & footer is edited in place", () => {
  it("is said while its region is edited, and not once it is left", () => {
    const { rerender } = harness({
      cards: [card("pricing", "header")],
      area: "header",
    });
    expect(isEditingRegionOf("pricing")).toBe(true);
    expect(isEditingRegionOf("site")).toBe(false);
    rerender({ cards: [card("pricing", "header")], area: undefined });
    expect(isEditingRegionOf("pricing")).toBe(false);
  });
});
