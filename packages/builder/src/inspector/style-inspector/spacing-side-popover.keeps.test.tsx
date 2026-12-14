// @vitest-environment jsdom

/**
 * A spacing side's popover over a real editor, as the block's settings draw
 * it: what it changes is on the page as it is made, it is kept however the
 * popover closes, one undo takes the popover's change back, and Escape while
 * typing the number puts the number back without closing it.
 *
 * @module spacing-side-popover.keeps.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type NodeStyles,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { BlockPopupSteps } from "../../popups/block-popover";
import { useEditorState, type EditorState } from "../../store/editor-state";
import { FieldsOfDocument } from "../../store/field-edit";
import { TypingCancel } from "../../store/live-draft";

import { StyleInspectorPanel } from "./style-inspector-panel";

afterEach(() => {
  cleanup();
  clearBlocks();
});

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;

const TOKENS: SiteTokenSet = {
  tokens: [
    { name: "space.sm", kind: "dimension", values: { light: "8px" } },
    { name: "space.xl", kind: "dimension", values: { light: "64px" } },
  ],
};

const START: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "a",
      type: "acme/box",
      version: 1,
      props: {},
      styles: {
        base: { [BASE_BREAKPOINT]: { padding: { blockStart: "64px" } } },
      } as unknown as NodeStyles,
    },
  ],
};

let editor: EditorState | undefined;

/** The block's settings as the inspector draws them over the editor. */
function Settings(): React.JSX.Element {
  const state = useEditorState({ initialDocument: START });
  const selected: EditorState = {
    ...state,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
  };
  editor = selected;
  return (
    <TypingCancel.Provider value={state.cancelTyping}>
      <FieldsOfDocument.Provider value={true}>
        <BlockPopupSteps.Provider value={state.steps}>
          <StyleInspectorPanel
            editor={selected}
            tokens={TOKENS}
            sideOrientation={LTR}
          />
        </BlockPopupSteps.Provider>
      </FieldsOfDocument.Provider>
    </TypingCancel.Provider>
  );
}

function mount(): void {
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        editor: { label: "Box" },
        props: { text: { type: "text" } },
        supports: { spacing: true },
        render: () => null,
      },
    ] as never,
    { source: "spacing-side-popover-keeps-test" }
  );
  render(<Settings />);
}

const current = (): EditorState => {
  if (editor === undefined) throw new Error("the editor is not drawn");
  return editor;
};

/** The padding at the top as the page holds it. */
function paddingTop(): unknown {
  const styles = current().document.nodes[0]?.styles as
    | {
        base?: Record<string, { padding?: { blockStart?: unknown } }>;
      }
    | undefined;
  return styles?.base?.[BASE_BREAKPOINT]?.padding?.blockStart;
}

function side(): HTMLButtonElement {
  const box = document.querySelector(".nx-spacing-box") as HTMLElement;
  return within(box).getByRole("button", {
    name: /^Padding top /,
  }) as HTMLButtonElement;
}

const popover = (): HTMLElement | null =>
  screen.queryByRole("dialog", { name: "Padding top" });

const numberField = (): HTMLInputElement =>
  within(popover() as HTMLElement).getByLabelText(
    "Value for Padding top"
  ) as HTMLInputElement;

/** Open the popover, and wait the tick after which it hears a press outside. */
async function open(): Promise<void> {
  fireEvent.click(side());
  expect(popover()).not.toBeNull();
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
}

/** The author types `text` into the number, focus in it. */
function typeNumber(text: string): void {
  act(() => numberField().focus());
  fireEvent.change(numberField(), { target: { value: text } });
}

function choosePreset(name: RegExp): void {
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Presets" })).getByRole(
      "radio",
      { name }
    )
  );
}

describe("a spacing side's popover", () => {
  it("shows a typed number on the page at once, and keeps it on a click outside", async () => {
    mount();
    await open();
    typeNumber("80");
    expect(paddingTop()).toBe("80px");
    act(() => {
      fireEvent.pointerDown(document.body);
    });
    expect(popover()).toBeNull();
    expect(paddingTop()).toBe("80px");
  });

  it("keeps a preset when the close button closes it", async () => {
    mount();
    await open();
    choosePreset(/^Sm /);
    fireEvent.click(
      within(popover() as HTMLElement).getByRole("button", { name: "Close" })
    );
    expect(popover()).toBeNull();
    expect(paddingTop()).toEqual({ $token: "space.sm" });
  });

  it("keeps a preset when Escape closes it", async () => {
    mount();
    await open();
    choosePreset(/^Sm /);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(popover()).toBeNull();
    expect(paddingTop()).toEqual({ $token: "space.sm" });
  });

  it("is one step: one undo takes a preset and a typed number back together", async () => {
    mount();
    await open();
    choosePreset(/^Sm /);
    typeNumber("120");
    expect(paddingTop()).toBe("120px");
    act(() => {
      fireEvent.pointerDown(document.body);
    });
    expect(popover()).toBeNull();
    act(() => {
      void current().undo();
    });
    expect(paddingTop()).toBe("64px");
  });

  it("puts a number being typed back on Escape, on the page too, and stays open", async () => {
    mount();
    await open();
    typeNumber("80");
    expect(paddingTop()).toBe("80px");
    fireEvent.keyDown(numberField(), { key: "Escape" });
    expect(popover()).not.toBeNull();
    expect(numberField().value).toBe("64");
    expect(paddingTop()).toBe("64px");
    fireEvent.keyDown(numberField(), { key: "Escape" });
    expect(popover()).toBeNull();
    expect(current().canUndo).toBe(false);
  });
});
