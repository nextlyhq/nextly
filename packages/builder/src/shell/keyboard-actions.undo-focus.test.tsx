// @vitest-environment jsdom

/**
 * Where Undo and Redo act on the page: everywhere but real text entry.
 *
 * In a text field, a box of text or a block's words being edited, Ctrl/Cmd+Z
 * is the field's own undo of what was typed, and the page's history must not
 * take it. Everywhere else it is the page's: on a menu's trigger (a spacing
 * row's picker, which focus returns to after its number or its Reset), a
 * button or a tile, the author's undo must reach the page, even though such a
 * trigger takes letters for type-ahead.
 *
 * @module keyboard-actions.undo-focus.test
 */
import { act, cleanup, render } from "@testing-library/react";
import { ShortcutProvider } from "@nextlyhq/ui";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BlockDocument } from "@nextlyhq/blocks-engine";

import type { EditorState } from "../store/editor-state";

import { BlockKeyboardActions } from "./keyboard-actions";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

function editorSpy(): EditorState & {
  undo: ReturnType<typeof vi.fn>;
  redo: ReturnType<typeof vi.fn>;
} {
  const doc = {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "a", type: "acme/text", version: 1, props: {} }],
  } as BlockDocument;
  return {
    document: doc,
    selectedId: null,
    selection: { ids: [], primary: null },
    select: vi.fn(),
    apply: vi.fn(() => doc),
    applyAll: vi.fn(() => doc),
    undo: vi.fn(() => Promise.resolve(true)),
    redo: vi.fn(() => Promise.resolve(true)),
    canUndo: true,
    canRedo: true,
    undoDepth: 1,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState & {
    undo: ReturnType<typeof vi.fn>;
    redo: ReturnType<typeof vi.fn>;
  };
}

function mount(editor: EditorState): void {
  render(
    <ShortcutProvider>
      <BlockKeyboardActions onSaveAsPattern={() => undefined} editor={editor} />
    </ShortcutProvider>
  );
}

/** Ctrl+Z (or Ctrl+Shift+Z) on what has focus, as a person presses it. */
function press(shift = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: shift ? "Z" : "z",
    ctrlKey: true,
    shiftKey: shift,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    (document.activeElement ?? document).dispatchEvent(event);
  });
  return event;
}

/** An element in a panel beside the canvas, focused. */
function focused<T extends HTMLElement>(element: T): T {
  const panel = document.createElement("aside");
  panel.append(element);
  document.body.append(panel);
  element.focus();
  return element;
}

/** A menu's trigger, as the shared Select draws one. */
function menuTrigger(): HTMLButtonElement {
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.setAttribute("role", "combobox");
  trigger.textContent = "Normal · site default";
  return trigger;
}

describe("Undo and Redo over a menu's trigger", () => {
  it("undo the page's last change", () => {
    const editor = editorSpy();
    mount(editor);
    focused(menuTrigger());
    const event = press();
    expect(editor.undo).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("redo it with Shift", () => {
    const editor = editorSpy();
    mount(editor);
    focused(menuTrigger());
    press(true);
    expect(editor.redo).toHaveBeenCalledTimes(1);
  });
});

describe("Undo and Redo in real text entry", () => {
  const entries: [string, () => HTMLElement][] = [
    [
      "a text field",
      () => {
        const input = document.createElement("input");
        input.type = "text";
        return input;
      },
    ],
    [
      "a combobox whose text is typed",
      () => {
        const input = document.createElement("input");
        input.setAttribute("role", "combobox");
        return input;
      },
    ],
    ["a box of text", () => document.createElement("textarea")],
    [
      "words being edited",
      () => {
        const words = document.createElement("div");
        words.setAttribute("contenteditable", "true");
        words.tabIndex = 0;
        return words;
      },
    ],
  ];

  for (const [name, make] of entries) {
    it(`leave the keys to ${name}`, () => {
      const editor = editorSpy();
      mount(editor);
      focused(make());
      const event = press();
      press(true);
      expect(editor.undo).not.toHaveBeenCalled();
      expect(editor.redo).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });
  }
});
