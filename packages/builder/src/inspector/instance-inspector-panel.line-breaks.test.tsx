// @vitest-environment jsdom

/**
 * A component placement's text whose field takes line breaks (a heading's
 * text), in the instance inspector: a box where Shift+Enter breaks the line
 * and Enter alone ends the edit, as the block's own panel does. A text whose
 * field takes no breaks stays a one-line field.
 *
 * @module instance-inspector-panel.line-breaks.test
 */
import {
  clearBlocks,
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  LINE_BREAKS_OPTION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
  type ComponentLookup,
} from "@nextlyhq/blocks-engine";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EditorState } from "../store/editor-state";
import type { SavedComponent } from "../panels/add/inserter";
import { InspectorPanel } from "./inspector-panel";

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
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
    { source: "instance-line-breaks-test" }
  );
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A component whose title is a heading's text and whose kicker is not. */
function header(text: string): ComponentDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "component",
    nodes: [
      {
        id: "h1",
        type: "acme/title",
        version: 1,
        props: { text, kicker: "News" },
      },
    ],
    exposed: [
      {
        id: "title",
        label: "Title",
        nodeId: "h1",
        propPath: "text",
        type: "text",
      },
      {
        id: "kicker",
        label: "Kicker",
        nodeId: "h1",
        propPath: "kicker",
        type: "text",
      },
    ],
  } as ComponentDocument;
}

const PLACED: BlockNode = {
  id: "i1",
  type: COMPONENT_INSTANCE_TYPE,
  version: 1,
  props: { componentId: "header" },
};

function mount(text = "YOUR WORKING") {
  const definition = header(text);
  const lookup: ComponentLookup = new Map([["header", definition]]);
  const components: readonly SavedComponent[] = [
    { id: "header", title: "Header", usedOn: 1, document: definition },
  ];
  const document = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [PLACED],
  } as BlockDocument;
  const editor = {
    document,
    selectedId: "i1",
    selection: { ids: ["i1"], primary: "i1" },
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
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
  render(
    <InspectorPanel
      editor={editor}
      componentLibrary={{ definitions: lookup, components }}
    />
  );
  return editor;
}

/** Whether a keydown of Enter was prevented. */
function enter(field: HTMLElement, shiftKey: boolean): boolean {
  return !fireEvent.keyDown(field, { key: "Enter", shiftKey });
}

/** The overrides the one applied op writes. */
function written(editor: { apply: ReturnType<typeof vi.fn> }): unknown {
  expect(editor.apply).toHaveBeenCalledTimes(1);
  const op = editor.apply.mock.calls[0]?.[0] as {
    patch: { props: { overrides?: unknown } };
  };
  return op.patch.props.overrides;
}

describe("a placement's text whose field takes line breaks", () => {
  it("is a box: Shift+Enter breaks the line, Enter ends the edit and writes it", () => {
    const editor = mount();
    const field = screen.getByRole("textbox", { name: "Title" });
    expect(field.localName).toBe("textarea");
    expect(enter(field, true)).toBe(false);
    expect(editor.apply).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "YOUR WORKING\nPARTNER." } });
    expect(enter(field, false)).toBe(true);
    expect(written(editor)).toEqual({ title: "YOUR WORKING\nPARTNER." });
  });

  it("ends the edit on Enter when it already holds a break, adding no line", () => {
    const editor = mount("YOUR WORKING\nPARTNER.");
    const field = screen.getByRole("textbox", { name: "Title" });
    expect((field as HTMLTextAreaElement).value).toBe("YOUR WORKING\nPARTNER.");
    fireEvent.change(field, { target: { value: "YOUR WORKING\nPARTNERS." } });
    expect(enter(field, false)).toBe(true);
    expect(written(editor)).toEqual({ title: "YOUR WORKING\nPARTNERS." });
  });
});

describe("a placement's text whose field takes no line breaks", () => {
  it("stays a one-line field", () => {
    mount();
    expect(screen.getByRole("textbox", { name: "Kicker" }).localName).toBe(
      "input"
    );
  });
});
