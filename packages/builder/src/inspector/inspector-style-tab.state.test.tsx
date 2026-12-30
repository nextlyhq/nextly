// @vitest-environment jsdom
/**
 * The Style tab's State menu follows what the bar edits: a Button's own
 * values or its Button style (a look, chosen from the bar's style chip)
 * offer Disabled, and keep it once chosen; a plain shared style, which any
 * block may wear, offers four states and drops a chosen Disabled.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";

import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type StyleState,
} from "@nextlyhq/blocks-engine";

import type { EditorState } from "../store/editor-state";
import { InspectorPanel } from "./inspector-panel";
import type { SharedStylesHost } from "./style-inspector/style-target";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A Button's look, which only Buttons wear. */
const LOOK = {
  id: "look:acme/push:ghost",
  slug: "push-ghost",
  label: "Ghost",
  orderIndex: 0,
  blockType: "acme/push",
  styles: {},
};
/** A shared style, which any block may wear. */
const SHARED = {
  id: "c-card",
  slug: "card",
  label: "Card",
  orderIndex: 1,
  styles: {},
};

function editorFor(document: BlockDocument): EditorState {
  return {
    document,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
}

/** A Button wearing the look and the shared style, its Style tab open. */
function mount(state: StyleState, onChange: (state: StyleState) => void) {
  registerBlocks(
    [
      {
        name: "acme/push",
        version: 1,
        description: "A button.",
        example: { props: {} },
        editor: { label: "Push" },
        props: {},
        supports: { color: true },
        mayBeDisabled: true,
        render: () => null,
      },
    ] as never,
    { source: "style-tab-state-test" }
  );
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "acme/push",
        version: 1,
        props: {},
        classes: [LOOK.id, SHARED.id],
      } as BlockNode,
    ],
  } as BlockDocument;
  render(
    <InspectorPanel
      editor={editorFor(document)}
      classLibrary={[LOOK, SHARED]}
      sharedStyles={{
        mayChange: true,
        writeStyles: vi.fn(
          async () => undefined
        ) as unknown as SharedStylesHost["writeStyles"],
      }}
      styleState={{ state, onChange }}
    />
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
}

const bar = () => screen.getByRole("region", { name: "What you're editing" });

/** Make a worn style the target, from the bar's style chip. */
function chooseTarget(name: string): void {
  fireEvent.pointerDown(
    within(bar()).getByRole("button", { name: /^Editing: / }),
    { button: 0, ctrlKey: false }
  );
  fireEvent.click(
    within(screen.getByRole("menu")).getByRole("menuitemradio", {
      name: new RegExp(`^.?\\s*Edit ${name} style`),
    })
  );
}

/** The State menu's items. */
function states(): string[] {
  fireEvent.pointerDown(
    within(bar()).getByRole("button", { name: /^State: / }),
    { button: 0, ctrlKey: false }
  );
  return screen
    .getAllByRole("menuitemradio")
    .map(item => item.textContent ?? "");
}

describe("the State menu for what the bar edits", () => {
  it("offers Disabled on the Button's own values", () => {
    mount("base", vi.fn());
    expect(states()).toEqual([
      "Normal",
      "Hover",
      "Focus",
      "Pressed",
      "Disabled",
    ]);
  });

  it("offers Disabled on the Button's style chosen from the chip, and keeps a chosen Disabled", () => {
    const onChange = vi.fn();
    mount("disabled", onChange);
    chooseTarget("Ghost");
    expect(onChange).not.toHaveBeenCalledWith("base");
    expect(states()).toEqual([
      "Normal",
      "Hover",
      "Focus",
      "Pressed",
      "Disabled",
    ]);
  });

  it("offers four states on a plain shared style, and drops a chosen Disabled", () => {
    const onChange = vi.fn();
    mount("disabled", onChange);
    chooseTarget("Card");
    expect(onChange).toHaveBeenCalledWith("base");
    expect(states()).toEqual(["Normal", "Hover", "Focus", "Pressed"]);
  });
});

describe("the state line over the Style tab (R-60)", () => {
  it("says the state in the bar, not over the sections, and goes back to Normal", () => {
    const onChange = vi.fn();
    mount("hover", onChange);
    const line = bar().querySelector("[data-editing-state-line]");
    expect(line?.textContent).toBe("Editing Hover · Back to Normal");
    // One line, in the pinned bar: the tinted sections say it no more.
    expect(document.querySelectorAll("[data-editing-state-line]")).toHaveLength(
      1
    );
    expect(
      document.querySelector(".nx-style-tab__body")?.getAttribute("data-state")
    ).toBe("hover");

    fireEvent.click(
      within(bar()).getByRole("button", { name: "Back to Normal" })
    );
    expect(onChange).toHaveBeenLastCalledWith("base");
    expect(document.activeElement).toBe(
      within(bar()).getByRole("button", { name: /^State: / })
    );
  });
});
