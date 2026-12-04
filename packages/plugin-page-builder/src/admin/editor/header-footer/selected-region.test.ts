// @vitest-environment jsdom

/**
 * A look edited on its own and a selected header or footer both take the
 * sidebar, so choosing one leaves the other: the sidebar never shows the
 * region's card over the look the author just chose, or the look over the
 * region they just clicked.
 *
 * @module admin/editor/header-footer/selected-region.test
 */
import { useRegionSelection } from "@nextlyhq/builder/shell";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useLookEditing } from "../design/look-editing";
import { useLookBesideRegion, useOpenAtPart } from "./selected-region";

/** An editor with nothing selected, as one is while either is open. */
const editor = { selectedId: null, select: vi.fn() };

function harness() {
  return renderHook(() => {
    const look = useLookEditing(editor);
    const region = useRegionSelection(editor, ["header", "footer"]);
    return useLookBesideRegion(look, region);
  });
}

const aLook = { id: "card", blockType: "acme/card" };

describe("a look and a selected header or footer", () => {
  it("leaves the selected region when a look is chosen", () => {
    const { result } = harness();
    act(() => result.current.selection.select("header"));
    expect(result.current.selection.area).toBe("header");
    act(() => result.current.lookEditing.edit(aLook));
    expect(result.current.lookEditing.look).toBe(aLook);
    expect(result.current.selection.area).toBeNull();
  });

  it("leaves the look when a region is selected", () => {
    const { result } = harness();
    act(() => result.current.lookEditing.edit(aLook));
    act(() => result.current.selection.select("footer"));
    expect(result.current.selection.area).toBe("footer");
    expect(result.current.lookEditing.look).toBeNull();
  });
});

describe("a set's screen opened at its header or footer", () => {
  function opened(part: "header" | "footer" | undefined, drawn: boolean) {
    return renderHook(
      ({ areas }: { areas: readonly ("header" | "footer")[] }) => {
        const region = useRegionSelection(editor, areas);
        useOpenAtPart(part, areas, region.select);
        return region;
      },
      { initialProps: { areas: drawn ? ["header", "footer"] : [] } }
    );
  }

  it("selects the part its address names once that part is drawn", () => {
    const { result, rerender } = opened("footer", false);
    expect(result.current.area).toBeNull();
    rerender({ areas: ["header", "footer"] });
    expect(result.current.area).toBe("footer");
  });

  it("selects it once only: a later click elsewhere is the author's", () => {
    const { result, rerender } = opened("header", true);
    expect(result.current.area).toBe("header");
    act(() => result.current.clear());
    rerender({ areas: ["footer", "header"] });
    expect(result.current.area).toBeNull();
  });

  it("selects nothing where no part is named", () => {
    const { result } = opened(undefined, true);
    expect(result.current.area).toBeNull();
  });
});
