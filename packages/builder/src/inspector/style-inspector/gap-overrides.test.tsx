// @vitest-environment jsdom

/**
 * The line beside a container's gap naming the blocks inside whose own margin
 * overrides it. The panel is the real one; the canvas is drawn by hand as the
 * canvas draws a Box in block flow, its gap a top margin on every block after
 * the first, which a block's own margin outranks.
 */
import {
  BASE_BREAKPOINT,
  CHILD_GAP_CLASS,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { useEditorState, type EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      constructor(private readonly told: ResizeObserverCallback) {}
      observe(): void {
        resized.add(this.told);
      }
      unobserve(): void {}
      disconnect(): void {
        resized.delete(this.told);
      }
    };
});

/** What each live ResizeObserver calls, to stand in for a resize of the canvas. */
const resized = new Set<ResizeObserverCallback>();

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
  resized.clear();
  clearBlocks();
  vi.restoreAllMocks();
  document.querySelector("[data-test-canvas]")?.remove();
});

function nodeOf(
  id: string,
  type: string,
  extra: Partial<BlockNode> = {}
): BlockNode {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    id,
    type,
    version: block.version,
    props: { ...(block.defaultProps as object) },
    ...extra,
  } as BlockNode;
}

/** A Box holding three named headings, with the styles given of its own. */
const pageOf = (styles?: BlockNode["styles"]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    nodeOf("box", "core/box", {
      ...(styles === undefined ? {} : { styles }),
      slots: {
        children: [
          nodeOf("a", "core/heading", { name: "Title" }),
          nodeOf("b", "core/heading", { name: "Lead" }),
          nodeOf("c", "core/heading", { name: "Note" }),
        ],
      },
    }),
  ],
});

/**
 * The canvas, drawn beside the panel: the Box laid out as given, wearing the
 * gap marker, and the blocks whose ids are given carrying a top margin of
 * their own, which stays whether the marker is there or not.
 */
function drawCanvas(
  boxDisplay: string | (() => string),
  own: readonly string[]
): void {
  const displayOf = () =>
    typeof boxDisplay === "string" ? boxDisplay : boxDisplay();
  const canvas = document.createElement("div");
  canvas.setAttribute("data-test-canvas", "");
  canvas.innerHTML = `
    <div ${NODE_ID_ATTRIBUTE}="box" class="${CHILD_GAP_CLASS}">
      <h2 ${NODE_ID_ATTRIBUTE}="a">Title</h2><h2 ${NODE_ID_ATTRIBUTE}="b">Lead</h2><h2 ${NODE_ID_ATTRIBUTE}="c">Note</h2>
    </div>`;
  document.body.append(canvas);
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation(((
    element: Element
  ) => {
    const style = real(element);
    if (element.getAttribute(NODE_ID_ATTRIBUTE) === "box") {
      return { ...style, display: displayOf() } as CSSStyleDeclaration;
    }
    if (element.tagName === "H2" && element.closest("[data-test-canvas]")) {
      const spaced =
        displayOf() === "block" &&
        element.previousElementSibling !== null &&
        element.parentElement?.classList.contains(CHILD_GAP_CLASS) === true;
      const id = element.getAttribute(NODE_ID_ATTRIBUTE) ?? "";
      return {
        ...style,
        display: "block",
        writingMode: "horizontal-tb",
        marginTop: own.includes(id) ? "4px" : spaced ? "16px" : "0px",
      } as CSSStyleDeclaration;
    }
    return style;
  }) as typeof window.getComputedStyle);
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

function Host({ page }: { page: BlockDocument }): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      breakpoint={BASE_BREAKPOINT}
      styleState={{ state: "base", onChange: () => {} }}
    />
  );
}

/** The Box selected, its Style tab open on Layout. */
function mount(page: BlockDocument = pageOf()): void {
  render(<Host page={page} />);
  act(() => editor().select("box"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  const header = document.querySelector<HTMLElement>(
    '[role="tabpanel"]:not([hidden]) [data-section="layout"] [data-slot="accordion-trigger"]'
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** The line beside the gap, or `null` where none is said. */
function overridesLine(): string | null {
  return (
    document.querySelector('[data-control="gap-overrides"]')?.textContent ??
    null
  );
}

/** The Gap field's row, which the line is drawn under. */
function gapRow(): HTMLElement {
  const label = [
    ...document.querySelectorAll(".nx-style-inspector__field-label-text"),
  ].find(each => each.textContent?.trim() === "Gap");
  const row = label?.closest<HTMLElement>(".nx-inspector__field");
  if (row === null || row === undefined) throw new Error("no Gap");
  return row;
}

describe("the gap, where a block's own margin overrides it", () => {
  it("says so beside the gap, naming the block", () => {
    drawCanvas("block", ["c"]);
    mount();
    expect(overridesLine()).toBe(
      "Note has its own margin, which overrides this gap."
    );
    // Beside the gap: under its row.
    const line = document.querySelector('[data-control="gap-overrides"]');
    expect(gapRow().compareDocumentPosition(line!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("reads again when the canvas is resized, where a query lays the container out flex", () => {
    // The canvas's width crosses a query that turns the Box to flex, with no
    // element added or re-marked: only the resize says so.
    let display = "block";
    drawCanvas(() => display, ["c"]);
    mount();
    expect(overridesLine()).toBe(
      "Note has its own margin, which overrides this gap."
    );

    display = "flex";
    act(() => {
      for (const told of resized) {
        told([], {} as ResizeObserver);
      }
    });
    expect(overridesLine()).toBeNull();
  });

  it("names every such block", () => {
    drawCanvas("block", ["b", "c"]);
    mount();
    expect(overridesLine()).toBe(
      "Lead and Note have their own margins, which override this gap."
    );
  });

  it("says nothing where no block inside has a margin of its own", () => {
    drawCanvas("block", []);
    mount();
    expect(gapRow()).toBeDefined();
    expect(overridesLine()).toBeNull();
  });

  it("says nothing for the first block, which the gap never reaches", () => {
    drawCanvas("block", ["a"]);
    mount();
    expect(overridesLine()).toBeNull();
  });

  it("says so where the container holds a gap of its own in block flow, which spaces its blocks", () => {
    // A Stack's own gap is the top margin of each block after the first, as
    // the default is, so a block's own margin overrides it the same way.
    drawCanvas("block", ["c"]);
    mount(
      pageOf({
        base: { [BASE_BREAKPOINT]: { display: "block", gap: "24px" } },
      })
    );
    expect(gapRow()).toBeDefined();
    expect(overridesLine()).toBe(
      "Note has its own margin, which overrides this gap."
    );
  });

  it("follows the page: the line goes once the block's margin does", () => {
    const own = ["c"];
    drawCanvas("block", own);
    mount();
    expect(overridesLine()).not.toBeNull();
    own.length = 0;
    act(() => {
      editor().apply({ kind: "update", id: "c", patch: { cssId: "note" } });
    });
    expect(overridesLine()).toBeNull();
  });

  it("says nothing once the blocks are laid out flex, where a margin adds to the gap", () => {
    drawCanvas("flex", ["c"]);
    mount();
    expect(overridesLine()).toBeNull();
  });
});
