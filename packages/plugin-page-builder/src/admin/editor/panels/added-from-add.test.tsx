// @vitest-environment jsdom
/**
 * A block added from a panel, carried to the canvas and to the right panel:
 * the count the right panel shows Content by, and the reveal on the canvas,
 * against a real canvas root rather than a mocked reveal.
 *
 * @module admin/editor/panels/added-from-add.test
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAddedFromAdd } from "./added-from-add";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

/** A canvas root drawing the given blocks, each recording its scrolls. */
function canvasWith(ids: readonly string[]): {
  root: HTMLElement;
  scrolled: string[];
} {
  const root = document.createElement("div");
  const scrolled: string[] = [];
  for (const id of ids) {
    const element = document.createElement("section");
    element.setAttribute(NODE_ID_ATTRIBUTE, id);
    element.scrollIntoView = () => {
      scrolled.push(id);
    };
    root.append(element);
  }
  document.body.append(root);
  return { root, scrolled };
}

function added(id: string): BlockNode {
  return { id, type: "core/list", version: 1, props: {} } as BlockNode;
}

describe("useAddedFromAdd", () => {
  it("counts nothing before the first add, so the right panel keeps its tab", () => {
    const { root } = canvasWith([]);
    const { result } = renderHook(() => useAddedFromAdd(root));

    expect(result.current.addedFromAdd).toBeUndefined();
  });

  it("counts each add, and reveals and outlines the block once it is drawn", () => {
    vi.useFakeTimers();
    const { root, scrolled } = canvasWith(["hero", "list"]);
    const { result } = renderHook(() => useAddedFromAdd(root));

    act(() => {
      result.current.onAddedFromAdd(added("list"));
    });
    expect(result.current.addedFromAdd).toBe(1);
    // Not before the frame after the add, when the canvas has drawn it.
    expect(scrolled).toEqual([]);

    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(scrolled).toEqual(["list"]);
    expect(
      root
        .querySelector(`[${NODE_ID_ATTRIBUTE}="list"]`)
        ?.hasAttribute("data-nx-just-added")
    ).toBe(true);

    // A second add of the same block is a new count, shown again.
    act(() => {
      result.current.onAddedFromAdd(added("list"));
    });
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(result.current.addedFromAdd).toBe(2);
    expect(scrolled).toEqual(["list", "list"]);
  });

  it("reveals nothing again when the canvas root is replaced", () => {
    // A frame reloading hands a new root; the block added before it was
    // already shown.
    vi.useFakeTimers();
    const first = canvasWith(["list"]);
    const second = canvasWith(["list"]);
    const { result, rerender } = renderHook(
      ({ root }) => useAddedFromAdd(root),
      { initialProps: { root: first.root } }
    );
    act(() => {
      result.current.onAddedFromAdd(added("list"));
    });
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    rerender({ root: second.root });
    act(() => {
      vi.advanceTimersToNextFrame();
    });

    expect(first.scrolled).toEqual(["list"]);
    expect(second.scrolled).toEqual([]);
  });
});
