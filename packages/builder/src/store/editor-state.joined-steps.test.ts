// @vitest-environment jsdom
/**
 * Steps joined since a mark: what a popup that edits a block made while it
 * was open becomes ONE step of the history as it closes, so one undo takes
 * the popup's change back, however many writes it made on the way.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { BlockDocument, BlockNode } from "@nextlyhq/blocks-engine";

import type { KeptEditorState } from "./editor-keeping";
import { useEditorState } from "./editor-state";
import { endTypingRuns, joinTyping } from "./typing-run";

const box = (label: string): BlockNode => ({
  id: "t",
  type: "core/box",
  version: 1,
  props: { label },
});

const page = (node: BlockNode): BlockDocument => ({
  formatVersion: 1,
  kind: "page",
  nodes: [node],
});

const write = (label: string) => ({
  kind: "update" as const,
  id: "t",
  patch: { props: { label } },
});

const label = (document: BlockDocument): unknown =>
  document.nodes[0]?.props.label;

function editorAt(start: string) {
  return renderHook(() =>
    useEditorState({ initialDocument: page(box(start)) })
  );
}

describe("steps joined since a mark", () => {
  it("leave no step at all when they end where the mark began: an undo of it would change nothing", () => {
    const { result } = editorAt("64");
    act(() => {
      result.current.apply(write("40"));
    });
    const mark = result.current.steps.mark();
    for (const value of ["72", "40"]) {
      act(() => {
        result.current.apply(write(value));
      });
    }
    act(() => {
      result.current.steps.joinSince(mark);
    });
    expect(label(result.current.document)).toBe("40");
    // Only the edit from before the mark is left, so the next undo is it.
    expect(result.current.undoDepth).toBe(1);
    act(() => {
      void result.current.undo();
    });
    expect(label(result.current.document)).toBe("64");
  });

  it("become one step: one undo goes back to the mark, one redo forward", () => {
    const { result } = editorAt("64");
    act(() => {
      result.current.apply(write("40"));
    });
    const mark = result.current.steps.mark();
    for (const value of ["72", "80", "96"]) {
      act(() => {
        result.current.apply(write(value));
      });
    }
    expect(result.current.undoDepth).toBe(4);

    let joined = false;
    act(() => {
      joined = result.current.steps.joinSince(mark);
    });
    expect(joined).toBe(true);
    expect(result.current.undoDepth).toBe(2);
    expect(label(result.current.document)).toBe("96");

    act(() => {
      void result.current.undo();
    });
    expect(label(result.current.document)).toBe("40");
    act(() => {
      void result.current.redo();
    });
    expect(label(result.current.document)).toBe("96");
    act(() => {
      void result.current.undo();
      void result.current.undo();
    });
    expect(label(result.current.document)).toBe("64");
  });

  it("takes a run of typing in with the picks around it", () => {
    const { result } = editorAt("64");
    const mark = result.current.steps.mark();
    act(() => {
      result.current.apply(write("80"));
    });
    const run = {};
    for (const value of ["1", "12", "120"]) {
      act(() => {
        joinTyping(run, () => result.current.apply(write(value)));
      });
    }
    act(() => {
      result.current.apply(write("24"));
    });
    act(() => {
      result.current.steps.joinSince(mark);
    });
    expect(result.current.undoDepth).toBe(1);
    act(() => {
      void result.current.undo();
    });
    expect(label(result.current.document)).toBe("64");
  });

  it("is a control: without the join, each write is a step of its own", () => {
    const { result } = editorAt("64");
    for (const value of ["72", "80"]) {
      act(() => {
        result.current.apply(write(value));
      });
    }
    act(() => {
      void result.current.undo();
    });
    expect(label(result.current.document)).toBe("72");
  });

  it("leaves a single step, and no step, as they are", () => {
    const { result } = editorAt("64");
    let mark = result.current.steps.mark();
    let joined = true;
    act(() => {
      joined = result.current.steps.joinSince(mark);
    });
    expect(joined).toBe(false);
    expect(result.current.undoDepth).toBe(0);

    mark = result.current.steps.mark();
    act(() => {
      result.current.apply(write("80"));
    });
    act(() => {
      joined = result.current.steps.joinSince(mark);
    });
    expect(joined).toBe(false);
    expect(result.current.undoDepth).toBe(1);
  });

  it("joins nothing across a save, so the save point stays where it was", () => {
    const { result } = editorAt("64");
    const mark = result.current.steps.mark();
    act(() => {
      result.current.apply(write("72"));
    });
    // A store of the page ends every run, as it does each step's joining.
    endTypingRuns();
    act(() => {
      result.current.apply(write("80"));
    });
    let joined = true;
    act(() => {
      joined = result.current.steps.joinSince(mark);
    });
    expect(joined).toBe(false);
    expect(result.current.undoDepth).toBe(2);
  });

  it("joins nothing once an undo has gone back past the mark", () => {
    const { result } = editorAt("64");
    act(() => {
      result.current.apply(write("40"));
    });
    const mark = result.current.steps.mark();
    act(() => {
      void result.current.undo();
    });
    // Three edits, so two sit above the mark's depth: joining them would make
    // one step that stops at 72, a document the mark never saw.
    for (const value of ["72", "80", "96"]) {
      act(() => {
        result.current.apply(write(value));
      });
    }
    let joined = true;
    act(() => {
      joined = result.current.steps.joinSince(mark);
    });
    expect(joined).toBe(false);
    expect(result.current.undoDepth).toBe(3);
  });

  it("joins nothing over a step recorded from outside the document", () => {
    const { result } = editorAt("64");
    const mark = result.current.steps.mark();
    act(() => {
      result.current.apply(write("72"));
    });
    act(() => {
      result.current.recordStep({
        undo: () => Promise.resolve(true),
        redo: () => Promise.resolve(true),
      });
    });
    act(() => {
      result.current.apply(write("80"));
    });
    let joined = true;
    act(() => {
      joined = result.current.steps.joinSince(mark);
    });
    expect(joined).toBe(false);
    act(() => {
      void result.current.undo();
    });
    expect(label(result.current.document)).toBe("72");
  });

  it("keeps the joined step when the history is kept for a later mount", () => {
    let kept: KeptEditorState | undefined;
    const { result, unmount } = renderHook(() =>
      useEditorState({
        initialDocument: page(box("64")),
        keeping: { keep: state => (kept = state) },
      })
    );
    const mark = result.current.steps.mark();
    for (const value of ["72", "80"]) {
      act(() => {
        result.current.apply(write(value));
      });
    }
    act(() => {
      result.current.steps.joinSince(mark);
    });
    unmount();
    expect(kept?.history.undo).toHaveLength(1);
  });
});
