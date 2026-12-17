// @vitest-environment jsdom

/**
 * The editor's state for a page the person may only look at refuses every
 * edit, through every door a surface has to one: a single op, a group, undo,
 * redo, a recorded step and a typing run put back. Selecting a block is
 * still the state's own. Each refusal is measured against the same state
 * unguarded, which takes the same edit.
 *
 * @module admin/editor/mount/read-only-guard.test
 */
import type { BlockDocument, BlockNode } from "@nextlyhq/blocks-engine";
import { useEditorState } from "@nextlyhq/builder/shell";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { readOnlyState, useReadOnlyGuard } from "./read-only-guard";

function node(id: string): BlockNode {
  return { id, type: "core/box", version: 1, props: {} };
}

const PAGE: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [node("a"), node("b")],
};

const INSERT = { kind: "insert", node: node("c"), at: { index: 2 } } as const;
const REMOVE = { kind: "remove", id: "a" } as const;

const ids = (document: BlockDocument): string[] =>
  document.nodes.map(each => each.id);

/** The page's state, guarded for `readOnly`, with the state behind it. */
function renderGuarded(readOnly: "access" | undefined) {
  return renderHook(() => {
    const state = useEditorState({ initialDocument: PAGE });
    return { state, guarded: useReadOnlyGuard(state, readOnly) };
  });
}

describe("the editor's state for a page that may only be looked at", () => {
  it("refuses a single edit and a group of edits, changing nothing", () => {
    const { result } = renderGuarded("access");

    let one: BlockDocument | null = PAGE;
    let group: BlockDocument | null = PAGE;
    act(() => {
      one = result.current.guarded.apply(INSERT);
      group = result.current.guarded.applyAll([INSERT, REMOVE]);
    });

    expect(one).toBeNull();
    expect(group).toBeNull();
    expect(ids(result.current.guarded.document)).toEqual(["a", "b"]);
    expect(result.current.state.undoDepth).toBe(0);
  });

  it("takes the same edits unguarded", () => {
    // CONTROL: the same state and ops, with nothing read-only.
    const { result } = renderGuarded(undefined);

    act(() => {
      result.current.guarded.apply(INSERT);
      result.current.guarded.applyAll([REMOVE]);
    });

    expect(ids(result.current.guarded.document)).toEqual(["b", "c"]);
    expect(result.current.guarded).toBe(result.current.state);
  });

  it("offers and runs no undo or redo, even over edits the state holds", () => {
    const { result } = renderGuarded("access");
    // An edit the state took before it was guarded, which an undo would
    // take back.
    act(() => {
      result.current.state.apply(INSERT);
    });
    const guarded = readOnlyState(result.current.state);

    expect(guarded.canUndo).toBe(false);
    expect(guarded.canRedo).toBe(false);
    let undone: boolean | Promise<boolean> = true;
    act(() => {
      undone = guarded.undo();
    });
    expect(undone).toBe(false);
    expect(guarded.redo()).toBe(false);
    expect(ids(result.current.state.document)).toEqual(["a", "b", "c"]);
  });

  it("records no step and puts back no typing run", () => {
    const { result } = renderGuarded("access");
    const undoStep = vi.fn(() => true);

    let withdraw: (() => void) | undefined;
    act(() => {
      withdraw = result.current.guarded.recordStep({
        undo: undoStep,
        redo: undoStep,
      } as never);
    });

    expect(result.current.state.canUndo).toBe(false);
    expect(() => withdraw?.()).not.toThrow();
    expect(result.current.guarded.cancelTyping({})).toBe(false);
  });

  it("still selects a block, which only looks", () => {
    const { result } = renderGuarded("access");

    act(() => {
      result.current.guarded.select("b");
    });

    expect(result.current.guarded.selectedId).toBe("b");
  });

  it("stays one object while the state behind it does", () => {
    const { result, rerender } = renderGuarded("access");
    const first = result.current.guarded;
    rerender();
    expect(result.current.guarded).toBe(first);
  });
});
