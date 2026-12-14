// @vitest-environment jsdom
/**
 * Shift+Enter in a canvas value whose field takes line breaks (a heading's
 * text): the break is the browser's to type, and the edit goes on. Enter
 * still finishes the edit, and a value whose field takes no breaks finishes
 * on Shift+Enter too.
 */
import {
  clearBlocks,
  itemPropName,
  LINE_BREAKS_OPTION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";

import { CanvasFrameProvider } from "./canvas-frame-context";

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
      {
        name: "acme/list",
        version: 1,
        description: "A list.",
        example: { props: {} },
        props: { items: { type: "array", of: "text", inline: true } },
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
/** The document as the editor holds it now. */
let held: BlockDocument | null = null;

function Canvas({ initial }: { initial: BlockDocument }) {
  const state = useEditorState({ initialDocument: initial });
  inline = useInlineText(state);
  held = state.document;
  const props = state.document.nodes[0]?.props ?? {};
  return (
    <div data-nx-node="t">
      <h2 data-nx-prop="text">{String(props.text ?? "")}</h2>
      <p data-nx-prop="kicker">{String(props.kicker ?? "")}</p>
    </div>
  );
}

function open(prop: "text" | "kicker", text = "YOUR WORKING"): HTMLElement {
  const initial = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "t",
        type: "acme/title",
        version: 1,
        props: { text, kicker: "News" },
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

/** The heading's text as the editor holds it now. */
function storedText(): unknown {
  return held?.nodes[0]?.props?.text;
}

describe("a break typed on the canvas", () => {
  it("is stored as a newline when the edit finishes", () => {
    const element = open("text");
    // What the browser holds once Shift+Enter has broken the line.
    element.replaceChildren(
      "YOUR WORKING",
      document.createElement("br"),
      "PARTNER."
    );
    press(element, false);
    expect(inline?.editing).toBeNull();
    expect(storedText()).toBe("YOUR WORKING\nPARTNER.");
  });

  it("is drawn again as a break when the edit is cancelled, whichever newline it was stored as", () => {
    for (const stored of [
      "YOUR WORKING\rPARTNER.",
      "YOUR WORKING\r\nPARTNER.",
    ]) {
      const element = open("text", stored);
      element.replaceChildren("Typed, then cancelled");
      act(() => {
        inline?.cancel();
      });
      expect(element.innerHTML).toBe("YOUR WORKING<br>PARTNER.");
      cleanup();
    }
  });

  it("redraws its lines in one call however many there are, not one argument each", () => {
    // A call takes only so many arguments, and stored text may hold more
    // lines than that: the lines go in as one fragment.
    const element = open("text", "One\nTwo\nThree");
    element.replaceChildren("Typed, then cancelled");
    const replaced = vi.spyOn(element, "replaceChildren");
    act(() => {
      inline?.cancel();
    });
    expect(replaced).toHaveBeenCalledTimes(1);
    expect(replaced.mock.calls[0]).toHaveLength(1);
    expect(element.innerHTML).toBe("One<br>Two<br>Three");
  });

  it("is drawn again as a break when the edit is cancelled", () => {
    const element = open("text", "YOUR WORKING\nPARTNER.");
    element.replaceChildren("Typed, then cancelled");
    act(() => {
      inline?.cancel();
    });
    // The value put back is the stored one, its break drawn as a break: a
    // newline written as text would show as a space once the edit ends.
    expect(element.innerHTML).toBe("YOUR WORKING<br>PARTNER.");
    expect(storedText()).toBe("YOUR WORKING\nPARTNER.");
  });
});

describe("a break typed on a canvas in a frame, when the frame replaces its page", () => {
  const HEADING_PAGE = `
      <div class="nx-canvas">
        <div data-nx-node="t"><h2 data-nx-prop="text">YOUR WORKING</h2></div>
      </div>`;

  /** A frame holding a page, marked the way the renderer marks it. */
  function framedPage(html: string = HEADING_PAGE): {
    frame: HTMLIFrameElement;
    inside: Document;
  } {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const inside = frame.contentDocument;
    if (inside === null) throw new Error("no frame document");
    inside.body.innerHTML = html;
    return { frame, inside };
  }

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("goes on in the new page's element, break and all", () => {
    const state = {
      document: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "t",
            type: "acme/title",
            version: 1,
            props: { text: "YOUR WORKING" },
          },
        ],
      },
      selectedId: "t",
      apply: vi.fn(() => null),
    } as unknown as EditorState;
    const first = framedPage();
    let frame = first.frame;
    function Wrapper({ children }: { children?: React.ReactNode }) {
      return (
        <CanvasFrameProvider frame={frame}>{children}</CanvasFrameProvider>
      );
    }
    const { result, rerender } = renderHook(() => useInlineText(state), {
      wrapper: Wrapper,
    });
    const pressed = first.inside.querySelector('[data-nx-prop="text"]');
    act(() => {
      result.current.onDoubleClick({ target: pressed });
    });
    expect(pressed?.getAttribute("contenteditable")).toBe("plaintext-only");
    pressed?.replaceChildren(
      "YOUR WORKING",
      first.inside.createElement("br"),
      "PARTNER."
    );

    const second = framedPage();
    frame = second.frame;
    rerender();

    const redrawn = second.inside.querySelector('[data-nx-prop="text"]');
    expect(redrawn?.getAttribute("contenteditable")).toBe("plaintext-only");
    expect(redrawn?.innerHTML).toBe("YOUR WORKING<br>PARTNER.");
  });

  it("carries an emptied list item as empty, not as the browser's placeholder", () => {
    const item = itemPropName("items", 0);
    const LIST_PAGE = `
      <div class="nx-canvas">
        <div data-nx-node="l"><ul><li data-nx-prop="${item}">One</li></ul></div>
      </div>`;
    const state = {
      document: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          { id: "l", type: "acme/list", version: 1, props: { items: ["One"] } },
        ],
      },
      selectedId: "l",
      apply: vi.fn(() => null),
    } as unknown as EditorState;
    const first = framedPage(LIST_PAGE);
    let frame = first.frame;
    function Wrapper({ children }: { children?: React.ReactNode }) {
      return (
        <CanvasFrameProvider frame={frame}>{children}</CanvasFrameProvider>
      );
    }
    const { result, rerender } = renderHook(() => useInlineText(state), {
      wrapper: Wrapper,
    });
    const pressed = first.inside.querySelector(`[data-nx-prop="${item}"]`);
    act(() => {
      result.current.onDoubleClick({ target: pressed });
    });
    expect(pressed?.getAttribute("contenteditable")).toBe("plaintext-only");
    // Emptied: the browser holds the line open with a <br>, which is not a
    // break in a list item.
    pressed?.replaceChildren(first.inside.createElement("br"));

    const second = framedPage(LIST_PAGE);
    frame = second.frame;
    rerender();

    const redrawn = second.inside.querySelector(`[data-nx-prop="${item}"]`);
    expect(redrawn?.getAttribute("contenteditable")).toBe("plaintext-only");
    expect(redrawn?.innerHTML).toBe("");
  });
});
