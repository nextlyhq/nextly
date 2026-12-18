// @vitest-environment jsdom

/**
 * A block's Margin, where the block sits in a container that spaces its
 * blocks in block flow: the gap is the top margin of every block after the
 * first, so a margin of the block's own OVERRIDES the gap rather than adding
 * to it. The container's gap says so already ("Note has its own margin,
 * which overrides this gap"); the block's Margin says it too, naming the gap
 * it overrides, and a block the gap reaches offers that gap as the number a
 * top margin starts from.
 *
 * The panel is the real one; the canvas is drawn by hand as the canvas draws
 * a Box in block flow, as the gap's own override line is tested.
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
import {
  createBlockResolver,
  NODE_ID_ATTRIBUTE,
  pageStyleTrace,
} from "@nextlyhq/blocks-react";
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

import { marginStartingNumber } from "./margin-gap";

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
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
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

/** A Box holding three named headings, the last with a top margin of its own. */
const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    nodeOf("box", "core/box", {
      name: "Tile",
      slots: {
        children: [
          nodeOf("a", "core/heading", { name: "Title" }),
          nodeOf("b", "core/heading", { name: "Lead" }),
          nodeOf("c", "core/heading", {
            name: "Note",
            styles: {
              base: { [BASE_BREAKPOINT]: { margin: { blockStart: "4px" } } },
            },
          }),
        ],
      },
    }),
  ],
};

/**
 * The canvas: the Box laid out as given, wearing the gap marker, its gap
 * 16px; each heading after the first spaced by it in block flow, but Note,
 * whose own 4px margin outranks it with the marker or without.
 */
function drawCanvas(boxDisplay: string): void {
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
      return {
        ...style,
        display: boxDisplay,
        rowGap: "16px",
      } as CSSStyleDeclaration;
    }
    if (element.tagName === "H2" && element.closest("[data-test-canvas]")) {
      const spaced =
        boxDisplay === "block" &&
        element.previousElementSibling !== null &&
        element.parentElement?.classList.contains(CHILD_GAP_CLASS) === true;
      const id = element.getAttribute(NODE_ID_ATTRIBUTE) ?? "";
      return {
        ...style,
        display: "block",
        writingMode: "horizontal-tb",
        marginTop: id === "c" ? "4px" : spaced ? "16px" : "0px",
      } as CSSStyleDeclaration;
    }
    return style;
  }) as typeof window.getComputedStyle);
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

const BLOCKS = createBlockResolver(coreBlocks as never);

/**
 * The panel over the cascade the canvas compiles for the page, as the editor
 * mounts it: the cascade gives a heading's top margin a value in force of its
 * own (the type's reset), which the gap, not that value, decides on screen.
 */
function Host(): React.JSX.Element {
  const state = useEditorState({ initialDocument: PAGE });
  editorRef = state;
  const cascade = React.useMemo(
    () =>
      pageStyleTrace({
        document: state.document,
        styleContext: {
          breakpoints: {
            viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
            container: [],
          },
          namedClasses: [],
        },
        site: undefined,
        blocks: BLOCKS,
      }),
    [state.document]
  );
  return (
    <InspectorPanel
      editor={state}
      breakpoint={BASE_BREAKPOINT}
      cascade={cascade}
      styleState={{ state: "base", onChange: () => {} }}
    />
  );
}

/** A block selected, its Style tab open on Spacing. */
function mount(id: string): void {
  render(<Host />);
  act(() => editor().select(id));
  fireEvent.mouseDown(screen.getByRole("tab", { name: /^Style/ }));
  const spacing = screen.getByRole("button", { name: /^Spacing/ });
  if (spacing.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(spacing);
  }
}

/** What the Margin's rows say about the gap, or `null` where they say nothing. */
function marginLine(): string | null {
  return (
    screen
      .getByRole("group", { name: "Margin" })
      .querySelector('[data-control="margin-gap"]')?.textContent ?? null
  );
}

/** "Custom…" opened on a Margin row, its number field. */
function customNumber(row: string): HTMLInputElement {
  const margin = screen.getByRole("group", { name: "Margin" });
  const label = [...margin.querySelectorAll(".nx-spacing-row__label")].find(
    each => each.textContent === row
  );
  const picker =
    label?.parentElement?.querySelector<HTMLElement>('[role="combobox"]');
  if (picker === null || picker === undefined) throw new Error(`no ${row}`);
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("option", { name: /^Custom/ }));
  const input = label?.parentElement?.querySelector("input");
  if (input === null || input === undefined) throw new Error("no number");
  return input;
}

describe("a block's Margin, in a container spacing its blocks in flow", () => {
  it("says the block's own margin overrides the container's gap, naming the gap", () => {
    drawCanvas("block");
    mount("c");
    expect(marginLine()).toBe(
      "This block's own margin overrides the 16 px gap from Tile."
    );
  });

  it("says nothing where the gap reaches the block, and offers the gap as a top margin's starting number", () => {
    drawCanvas("block");
    mount("b");
    expect(marginLine()).toBeNull();
    expect(customNumber("Top & bottom").placeholder).toBe("16");
  });

  it("says nothing for the first block, which no gap reaches", () => {
    drawCanvas("block");
    mount("a");
    expect(marginLine()).toBeNull();
    expect(customNumber("Top & bottom").placeholder).not.toBe("16");
  });

  it("says nothing laid out as flex, where a margin adds to the gap", () => {
    drawCanvas("flex");
    mount("c");
    expect(marginLine()).toBeNull();
  });
});

describe("the number a top margin starts from", () => {
  const gap = { kind: "gap", size: "20px", container: "Tile" } as const;

  it("is the gap where it is the block's top margin, over a value the cascade says is in force", () => {
    // Measured on a production build: a heading's top row read "None · H3
    // defaults" while the gap spaced it 20px, and "Custom…" started from 0.
    expect(marginStartingNumber(gap, true, "0")).toBe("20px");
  });

  it("is the value in force on a row not writing the top, or where the gap does not reach", () => {
    expect(marginStartingNumber(gap, false, "0")).toBe("0");
    expect(marginStartingNumber({ ...gap, kind: "own" }, true, "4px")).toBe(
      "4px"
    );
    expect(marginStartingNumber(undefined, true, undefined)).toBeUndefined();
  });

  it("rounds a fluid gap to a tenth", () => {
    expect(
      marginStartingNumber({ ...gap, size: "23.9937px" }, true, undefined)
    ).toBe("24px");
  });
});
