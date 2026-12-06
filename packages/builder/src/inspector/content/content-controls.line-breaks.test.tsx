// @vitest-environment jsdom

/**
 * A text prop whose field takes line breaks (a heading's text) in the
 * panel: a box that keeps a break typed with Shift+Enter, where Enter alone
 * still ends the edit. A text prop without the option stays a one-line field.
 */
import {
  clearBlocks,
  findNode,
  LINE_BREAKS_OPTION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

beforeEach(() => {
  registerBlocks(
    [
      {
        name: "acme/title",
        version: 1,
        description: "A title.",
        example: { props: {} },
        editor: { label: "Title" },
        props: {
          text: {
            label: "Text",
            role: "content",
            type: "text",
            [LINE_BREAKS_OPTION]: true,
          },
          kicker: { label: "Kicker", role: "content", type: "text" },
        },
        defaultProps: {},
        render: () => null,
      },
    ] as never,
    { source: "content-controls-line-breaks-test" }
  );
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

let editorRef: EditorState | null = null;

function Host(): React.JSX.Element {
  const state = useEditorState({
    initialDocument: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "t",
          type: "acme/title",
          version: 1,
          props: { text: "YOUR WORKING", kicker: "News" },
        } as BlockNode,
      ],
    } as BlockDocument,
  });
  editorRef = state;
  return <InspectorPanel editor={state} />;
}

function mount(): void {
  render(<Host />);
  act(() => editorRef?.select("t"));
}

const stored = (prop: string) =>
  findNode(editorRef?.document.nodes ?? [], "t")?.props[prop];

function enter(field: HTMLElement, shiftKey: boolean): boolean {
  // `fireEvent` answers whether the event was NOT prevented.
  return !fireEvent.keyDown(field, { key: "Enter", shiftKey });
}

describe("a text field that takes line breaks", () => {
  it("is a box that keeps a typed break", () => {
    mount();
    const field = screen.getByLabelText("Text");
    expect(field.tagName).toBe("TEXTAREA");
    fireEvent.change(field, { target: { value: "YOUR WORKING\nPARTNER." } });
    expect(stored("text")).toBe("YOUR WORKING\nPARTNER.");
  });

  it("leaves Shift+Enter to the box, and ends the edit on Enter", () => {
    mount();
    const field = screen.getByLabelText("Text");
    expect(enter(field, true)).toBe(false);
    expect(enter(field, false)).toBe(true);
  });

  it("ends the edit on Enter, so what is typed next is a new undo step", () => {
    mount();
    const field = screen.getByLabelText("Text");
    fireEvent.change(field, { target: { value: "YOUR WORKING\nPARTNER." } });
    enter(field, false);
    fireEvent.change(field, { target: { value: "YOUR WORKING\nPARTNER!" } });
    expect(editorRef?.undoDepth).toBe(2);
  });

  it("keeps the edit open on Shift+Enter: the break and the words after it are one undo step", () => {
    mount();
    const field = screen.getByLabelText("Text");
    fireEvent.change(field, { target: { value: "YOUR WORKING\n" } });
    enter(field, true);
    fireEvent.change(field, { target: { value: "YOUR WORKING\nPARTNER." } });
    expect(editorRef?.undoDepth).toBe(1);
    expect(stored("text")).toBe("YOUR WORKING\nPARTNER.");
  });
});

describe("a text field that takes no line breaks", () => {
  it("stays one line", () => {
    mount();
    expect(screen.getByLabelText("Kicker").tagName).toBe("INPUT");
  });
});
