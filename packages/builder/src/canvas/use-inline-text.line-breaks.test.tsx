// @vitest-environment jsdom
/**
 * Shift+Enter in a canvas value whose field takes line breaks (a heading's
 * text): the break is the browser's to type, and the edit goes on. Enter
 * still finishes the edit, and a value whose field takes no breaks finishes
 * on Shift+Enter too.
 */
import {
  clearBlocks,
  LINE_BREAKS_OPTION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useEditorState } from "../editor-state";

import { useInlineText, type UseInlineTextResult } from "./use-inline-text";

beforeEach(() => {
  registerBlocks(
    [
      {
        name: "acme/title",
        version: 1,
        description: "A title.",
        example: { props: {} },
        props: {
          text: { type: "text", inline: true, [LINE_BREAKS_OPTION]: true },
          kicker: { type: "text", inline: true },
        },
        render: () => null,
      },
    ] as never,
    { source: "inline-line-breaks-test" }
  );
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

let inline: UseInlineTextResult | null = null;

function Canvas({ initial }: { initial: BlockDocument }) {
  const state = useEditorState({ initialDocument: initial });
  inline = useInlineText(state);
  const props = state.document.nodes[0]?.props ?? {};
  return (
    <div data-nx-node="t">
      <h2 data-nx-prop="text">{String(props.text ?? "")}</h2>
      <p data-nx-prop="kicker">{String(props.kicker ?? "")}</p>
    </div>
  );
}

function open(prop: "text" | "kicker"): HTMLElement {
  const initial = {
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
  } as BlockDocument;
  render(<Canvas initial={initial} />);
  act(() => {
    inline?.begin("t", prop);
  });
  return document.querySelector<HTMLElement>(`[data-nx-prop="${prop}"]`)!;
}

function press(element: HTMLElement, shiftKey: boolean): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

describe("Shift+Enter in a value that takes line breaks", () => {
  it("leaves the break to the browser, and the edit goes on", () => {
    const element = open("text");
    const event = press(element, true);
    expect(event.defaultPrevented).toBe(false);
    expect(inline?.editing?.prop).toBe("text");
  });

  it("still finishes the edit on Enter", () => {
    const element = open("text");
    const event = press(element, false);
    expect(event.defaultPrevented).toBe(true);
    expect(inline?.editing).toBeNull();
  });
});

describe("Shift+Enter in a value that takes no line breaks", () => {
  it("finishes the edit, as Enter does", () => {
    const element = open("kicker");
    const event = press(element, true);
    expect(event.defaultPrevented).toBe(true);
    expect(inline?.editing).toBeNull();
  });
});
