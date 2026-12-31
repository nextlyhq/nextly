// @vitest-environment jsdom
/**
 * A heading edited on the canvas: its words are handed to the shared
 * rich-text editor held to one paragraph, as a Text's are, and the format bar
 * offers them the same buttons as a Text's (B, I, Link, Word style, the
 * site's colours, Clear formatting and Turn into). A heading stored as plain text opens as its words and line
 * breaks. Enter still finishes the edit, as it did when a heading was typed
 * as plain text; Shift+Enter is the line break, which the editor types.
 *
 * The heading here is `core/heading` as the block library declares it, so
 * what is asserted is that declaration routed through the builder's half.
 * The editor is a fake: what it does with a key it is given (Shift+Enter as a
 * line break) is asserted against Lexical in the admin.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  registerBlocks,
  TEXT_FORMAT,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks, heading } from "@nextlyhq/blocks-react/blocks";

import type { EditorState } from "../store/editor-state";

import { formatBar } from "./format-bar-state";
import { inlinePropKind } from "./inline-prop-kind";
import { richInlineTarget, richInlineTextOp } from "./inline-rich-text";
import { useInlineEditing } from "./use-inline-editing";

const HEADING = "core/heading";

function registerHeading(): void {
  registerBlocks(coreBlocks.filter(each => each.name === HEADING) as never, {
    source: "heading-inline-marks-test",
  });
}

afterEach(() => {
  clearBlocks();
  document.body.innerHTML = "";
  formatBar.close(formatBar.get().target?.element ?? document.body);
});

const paragraph = (...children: unknown[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

const words = (text: string, format = 0) => ({ type: "text", text, format });

function documentWith(text: unknown): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "h",
        type: HEADING,
        version: 1,
        props: { text, level: "h2" },
      } as BlockNode,
    ],
  } as BlockDocument;
}

describe("which editor a heading is handed to", () => {
  it("is the one-paragraph line a Text is edited as", () => {
    registerHeading();
    const schema = heading.props?.text;
    expect(inlinePropKind(schema)).toBe("line");
  });

  it("opens a heading stored as plain text as its words and line breaks", () => {
    registerHeading();
    const target = richInlineTarget(
      documentWith("YOUR WORKING\nPARTNER."),
      "h",
      "text"
    );
    expect(target?.oneParagraph).toBe(true);
    expect(target?.lineBreaks).toBe(true);
    expect(target?.value).toEqual(
      paragraph(words("YOUR WORKING"), { type: "linebreak" }, words("PARTNER."))
    );
  });
});

describe("what a finished heading edit writes", () => {
  it("writes the words with their bold, italic and link, as one paragraph", () => {
    registerHeading();
    const doc = documentWith("Business Growth");
    const accented = paragraph(
      words("Business", TEXT_FORMAT.BOLD),
      words(" "),
      {
        type: "link",
        url: "https://example.com",
        children: [words("Growth", TEXT_FORMAT.ITALIC)],
      }
    );
    const op = richInlineTextOp(
      doc,
      "h",
      "text",
      accented,
      paragraph(words("Business Growth")),
      "Business Growth"
    );
    expect(op).toEqual({
      kind: "update",
      id: "h",
      patch: { props: { text: accented, level: "h2" } },
    });
  });

  it("writes nothing for a heading opened and left as it was", () => {
    registerHeading();
    const doc = documentWith("Business Growth");
    const same = paragraph(words("Business Growth"));
    expect(
      richInlineTextOp(doc, "h", "text", same, same, "Business Growth")
    ).toBeNull();
  });
});

/** A fake session with the format bar's verbs. */
function session() {
  return {
    focus: vi.fn(),
    read: vi.fn(() => paragraph(words("Business Growth"))),
    detach: vi.fn(),
    hold: vi.fn(),
    format: vi.fn(),
    link: vi.fn(),
    selection: vi.fn(() => ({
      collapsed: false,
      bold: false,
      italic: false,
      link: null,
    })),
  };
}

function editorFor(doc: BlockDocument): EditorState {
  return {
    document: doc,
    selectedId: "h",
    apply: vi.fn(() => doc),
  } as unknown as EditorState;
}

async function openHeading(
  options: { typed?: string; refused?: boolean } = {}
) {
  registerHeading();
  document.body.innerHTML = `<div data-nx-node="h"><h2 data-nx-prop="text">Business Growth</h2></div>`;
  const live = session();
  if (options.typed !== undefined) {
    // Opened with the stored words, read back with the typed ones after.
    const typed = paragraph(words(options.typed));
    live.read
      .mockReturnValueOnce(paragraph(words("Business Growth")))
      .mockReturnValue(typed);
  }
  const attach = vi.fn(
    (element: HTMLElement, _value: unknown, _options?: unknown) => {
      // The editor's own key handling on the passage, as Lexical's is: it
      // types Enter as a line break in one paragraph.
      element.addEventListener("keydown", editorKeys);
      return { status: "attached" as const, session: live };
    }
  );
  const editorKeys = vi.fn();
  const load = vi.fn(() => Promise.resolve({ attach }));
  const editor = editorFor(documentWith("Business Growth"));
  // A write the page refuses (a size cap, a lock that arrived).
  if (options.refused === true) vi.mocked(editor.apply).mockReturnValue(null);
  const hook = renderHook(() => useInlineEditing(editor, load as never));
  const element = document.querySelector<HTMLElement>("[data-nx-prop]");
  await act(async () => {
    hook.result.current.onDoubleClick({ target: element });
  });
  return { hook, attach, live, element, editorKeys, editor };
}

function press(
  element: HTMLElement | null,
  shiftKey: boolean,
  keyCode = 13
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    shiftKey,
    keyCode,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    element?.dispatchEvent(event);
  });
  return event;
}

describe("a heading opened on the canvas", () => {
  it("is offered the same buttons as a Text: B, I, Link, Word style, the site's colours, Clear formatting and Turn into", async () => {
    const { attach, element } = await openHeading();
    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach.mock.calls[0]?.[1]).toEqual(
      paragraph(words("Business Growth"))
    );
    expect(formatBar.get().target?.element).toBe(element);
    expect(formatBar.get().target?.actions).toEqual([
      "bold",
      "italic",
      "link",
      "wordStyle",
      "colour",
      "highlight",
      "clear",
      "turnInto",
    ]);
  });

  it("presses the editor's bold, italic and link from the bar", async () => {
    const { live } = await openHeading();
    const bar = formatBar.get().target?.session;
    bar?.format("bold");
    bar?.format("italic");
    bar?.link("https://example.com", { newTab: false });
    expect(live.format).toHaveBeenCalledWith("bold");
    expect(live.format).toHaveBeenCalledWith("italic");
    expect(live.link).toHaveBeenCalledWith("https://example.com", {
      newTab: false,
    });
  });

  it("finishes the edit on Enter, before the editor can type it as a line break", async () => {
    const { element, live, editorKeys } = await openHeading();
    const event = press(element, false);
    expect(event.defaultPrevented).toBe(true);
    expect(editorKeys).not.toHaveBeenCalled();
    expect(live.detach).toHaveBeenCalled();
    expect(formatBar.get().target).toBeNull();
  });

  it("keeps the typed words open when the write is refused, however often Enter is pressed", async () => {
    // Enter only finishes: it tries the write again, and never lets the
    // words go. Escape stays the one deliberate way out of a refused write.
    const { element, live, editor } = await openHeading({
      typed: "Business Growth, typed",
      refused: true,
    });
    press(element, false);
    press(element, false);
    expect(editor.apply).toHaveBeenCalledTimes(2);
    expect(live.detach).not.toHaveBeenCalled();
    expect(formatBar.get().target?.element).toBe(element);
  });

  it("leaves the Enter that confirms an input method's word to the editor, and the edit goes on", async () => {
    // Safari sends that Enter as key 229 without marking it composing.
    const { element, live, editorKeys } = await openHeading();
    const event = press(element, false, 229);
    expect(event.defaultPrevented).toBe(false);
    expect(editorKeys).toHaveBeenCalledTimes(1);
    expect(live.detach).not.toHaveBeenCalled();
    expect(formatBar.get().target?.element).toBe(element);
  });

  it("leaves Shift+Enter to the editor, which types the line break, and the edit goes on", async () => {
    const { element, live, editorKeys } = await openHeading();
    const event = press(element, true);
    expect(event.defaultPrevented).toBe(false);
    expect(editorKeys).toHaveBeenCalledTimes(1);
    expect(live.detach).not.toHaveBeenCalled();
    expect(formatBar.get().target?.element).toBe(element);
  });
});
