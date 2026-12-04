// @vitest-environment jsdom

/**
 * A shared style opened in the style editor from Design's Shared styles:
 * the bar's words, and the sample on the block wearing it, or on a Box
 * holding a heading and text while nothing on the page wears it.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { BLANK_PAGE_ATTRIBUTE } from "../canvas/canvas-frame-sheet";
import type { EditorState } from "../store/editor-state";
import { SHARED_LOOK_TYPE } from "../panels/design/block-look-rows";
import type { SampleRender } from "../specimen/sample-document";

import { InspectorPanel } from "./inspector-panel";
import type { SharedStylesHost } from "./style-inspector/style-target";

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "look-inspector-shared-test" });
});
afterAll(clearBlocks);
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const SITE = { viewport: [], container: [] };

const card: NamedClass = {
  id: "card-look",
  slug: "card-look",
  label: "Card look",
  orderIndex: 3,
  styles: {
    base: { [BASE_BREAKPOINT]: { opacity: 0.6 } },
  } as NodeStyles,
};

function editorOf(nodes: BlockNode[]): EditorState {
  const document = { formatVersion: 1, kind: "page", nodes } as BlockDocument;
  return {
    document,
    selectedId: null,
    selection: { ids: [], primary: null },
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

const inputs: SampleRender = {
  siteStyles: { breakpoints: SITE, classes: [card] },
  render: {
    styleContext: { breakpoints: SITE, namedClasses: [card] },
  },
};

function mount(nodes: BlockNode[], canvasRoot?: HTMLElement) {
  return render(
    <InspectorPanel
      editor={editorOf(nodes)}
      breakpoints={SITE}
      classLibrary={[card]}
      sharedStyles={{
        mayChange: true,
        writeStyles: vi.fn(
          async () => undefined
        ) as unknown as SharedStylesHost["writeStyles"],
      }}
      lookEditing={{
        look: { id: card.id, blockType: SHARED_LOOK_TYPE },
        onExit: () => {},
      }}
      sampleRender={inputs}
      {...(canvasRoot === undefined ? {} : { canvasRoot })}
    />
  );
}

/** The sample's frame, its page loaded as a browser loads it. */
function sampleFrame(container: ParentNode): Document {
  const frame = container.querySelector<HTMLIFrameElement>(
    "iframe.nx-style-sample__frame"
  );
  const doc = frame?.contentDocument;
  if (frame === null || doc === null || doc === undefined) {
    throw new Error("no sample frame");
  }
  act(() => {
    doc.documentElement.setAttribute(BLANK_PAGE_ATTRIBUTE, "");
    frame.dispatchEvent(new Event("load"));
  });
  return doc;
}

describe("a shared style in the style editor", () => {
  it("says what it is and what an edit changes, in the bar's words", () => {
    mount([]);
    expect(screen.getByText("A shared style")).toBeTruthy();
    const bar = screen.getByRole("group", { name: "Editing Card look" });
    expect(bar.querySelector(".nx-look-bar__note")?.textContent).toBe(
      "Changes every block using Card look, on every page"
    );
  });

  it("is drawn on a Box holding a heading and text while nothing on the page wears it", async () => {
    const { container } = mount([]);
    const frame = sampleFrame(container);
    await waitFor(() =>
      expect(
        frame.querySelector('[data-sample-state="base"] h2')
      ).not.toBeNull()
    );
    const box = frame.querySelector(
      '[data-sample-state="base"] [data-nx-node]'
    );
    expect(box?.classList.contains("nx-c-card-look")).toBe(true);
    expect(box?.querySelector("p")?.textContent).toBe("A paragraph of text.");
  });

  it("is drawn on the block that wears it on the page", async () => {
    const { container } = mount([
      {
        id: "worn",
        type: "core/button",
        version: 1,
        props: { label: "Go" },
        classes: [card.id],
      },
    ]);
    const frame = sampleFrame(container);
    await waitFor(() =>
      expect(
        frame.querySelector('[data-sample-state="base"] button')
      ).not.toBeNull()
    );
  });

  it("marks on the canvas the blocks wearing it, read with the types it is judged by", () => {
    const canvas = document.createElement("div");
    canvas.innerHTML =
      '<div data-nx-node="worn"></div><div data-nx-node="bare"></div>';
    mount(
      [
        {
          id: "worn",
          type: "core/button",
          version: 1,
          props: { label: "Go" },
          classes: [card.id],
        },
        { id: "bare", type: "core/button", version: 1, props: { label: "No" } },
      ],
      canvas
    );
    expect(
      Array.from(canvas.querySelectorAll("[data-nx-look-reach]")).map(element =>
        element.getAttribute("data-nx-node")
      )
    ).toEqual(["worn"]);
  });
});
