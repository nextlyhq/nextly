// @vitest-environment jsdom

/**
 * Where focus lets the block keys act: Delete and Backspace, and Ctrl/Cmd+A
 * selecting every block.
 *
 * On the canvas, or with nothing focused, they are the editor's. On a Layers
 * row Delete is too, since the row stands for its block. On a control in the
 * right panel, a menu or a field they are the author's: a block must not
 * vanish, or every block be selected, because a style tile had focus.
 *
 * @module keyboard-actions.focus.test
 */
import { act, cleanup, render } from "@testing-library/react";
import { ShortcutProvider } from "@nextlyhq/ui";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BlockDocument } from "@nextlyhq/blocks-engine";

import { CanvasFrameProvider } from "../canvas/canvas-frame-context";
import type { EditorState } from "../store/editor-state";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { BlockKeyboardActions } from "./keyboard-actions";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

/** Three top-level blocks, one of them holding a child. */
function page(): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "a", type: "acme/text", version: 1, props: {} },
      {
        id: "b",
        type: "acme/box",
        version: 1,
        props: {},
        children: [{ id: "b1", type: "acme/text", version: 1, props: {} }],
      },
      { id: "c", type: "acme/text", version: 1, props: {} },
    ],
  } as BlockDocument;
}

type EditorSpy = EditorState & {
  applyAll: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
};

function editorSpy(selectedId: string | null): EditorSpy {
  const doc = page();
  return {
    document: doc,
    selectedId,
    selection: {
      ids: selectedId === null ? [] : [selectedId],
      primary: selectedId,
    },
    select: vi.fn(),
    apply: vi.fn(() => doc),
    applyAll: vi.fn(() => doc),
    undo: vi.fn(() => Promise.resolve(true)),
    redo: vi.fn(() => Promise.resolve(true)),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorSpy;
}

function mount(editor: EditorState, frame?: HTMLIFrameElement): void {
  const actions = (
    <ShortcutProvider>
      <BlockKeyboardActions onSaveAsPattern={() => undefined} editor={editor} />
    </ShortcutProvider>
  );
  render(
    frame === undefined ? (
      actions
    ) : (
      <CanvasFrameProvider frame={frame}>{actions}</CanvasFrameProvider>
    )
  );
}

/** Press a key on what has focus, as a person does. */
function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    (document.activeElement ?? document).dispatchEvent(event);
  });
  return event;
}

/** A control in a panel beside the canvas, focused: a style tile. */
function focusPanelButton(): HTMLButtonElement {
  const panel = document.createElement("aside");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Hero";
  panel.append(button);
  document.body.append(panel);
  button.focus();
  return button;
}

/** The canvas drawn in the editor's own document, focused. */
function focusCanvas(): HTMLElement {
  const region = document.createElement("section");
  region.tabIndex = 0;
  const root = document.createElement("div");
  root.className = CANVAS_ROOT_CLASS;
  region.append(root);
  document.body.append(region);
  region.focus();
  return region;
}

describe("Delete and Backspace", () => {
  it("leave the block alone while a control in the right panel has focus", () => {
    const editor = editorSpy("a");
    mount(editor);
    focusPanelButton();

    const backspace = press("Backspace");
    const del = press("Delete");

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(backspace.defaultPrevented).toBe(false);
    expect(del.defaultPrevented).toBe(false);
  });

  it("delete the selected block from the canvas", () => {
    const editor = editorSpy("a");
    mount(editor);
    focusCanvas();

    press("Delete");

    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]?.kind).toBe("remove");
  });

  it("delete it from a Layers row, which stands for the block", () => {
    const editor = editorSpy("a");
    mount(editor);
    const row = document.createElement("div");
    row.setAttribute("role", "treeitem");
    row.tabIndex = 0;
    const label = document.createElement("span");
    label.setAttribute("data-nx-layer", "a");
    row.append(label);
    document.body.append(row);
    row.focus();

    press("Backspace");

    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]?.kind).toBe("remove");
  });
});

describe("Ctrl/Cmd+A", () => {
  it("selects every top-level block from the canvas, which is every block", () => {
    const editor = editorSpy(null);
    mount(editor);
    focusCanvas();

    const event = press("a", { ctrlKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(editor.select.mock.calls).toEqual([["a"], ["c", "extend"]]);
  });

  it("selects them from inside the canvas's frame", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const editor = editorSpy(null);
    mount(editor, frame);
    act(() => frame.focus());
    expect(document.activeElement).toBe(frame);

    press("a", { ctrlKey: true });

    expect(editor.select.mock.calls).toEqual([["a"], ["c", "extend"]]);
  });

  it("selects them from a canvas frame no provider has registered", () => {
    // A frame that provides for itself: the editor's document reads focus
    // inside it as the frame, and the page in it is the canvas.
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const root = frame.contentDocument?.createElement("div");
    if (root === undefined) throw new Error("no frame document");
    root.className = CANVAS_ROOT_CLASS;
    frame.contentDocument?.body.append(root);
    const editor = editorSpy(null);
    mount(editor);
    act(() => frame.focus());

    press("a", { ctrlKey: true });

    expect(editor.select.mock.calls).toEqual([["a"], ["c", "extend"]]);
  });

  it("is left to the browser from a control in the right panel", () => {
    const editor = editorSpy("a");
    mount(editor);
    focusPanelButton();

    const event = press("a", { ctrlKey: true });

    expect(editor.select).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("selects a field's own text there, not blocks", () => {
    const editor = editorSpy("a");
    mount(editor);
    const panel = document.createElement("aside");
    const field = document.createElement("input");
    field.value = "Get a quote";
    panel.append(field);
    document.body.append(panel);
    field.focus();

    const event = press("a", { ctrlKey: true });

    // Not prevented, so the browser selects the field's text.
    expect(event.defaultPrevented).toBe(false);
    expect(editor.select).not.toHaveBeenCalled();
  });
});
