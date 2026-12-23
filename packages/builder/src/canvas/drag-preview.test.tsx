// @vitest-environment jsdom

/**
 * The preview a drag from a palette draws at the pointer.
 *
 * Driven through a host that mounts what the editor mounts, a palette row,
 * the canvas and the drop line in its overlay, so the preview is asserted
 * where an author would see it rather than as a value the hook returns.
 *
 * Rectangles are stubbed, as jsdom gives every element none; the geometry is
 * asserted in `drop-targets.test.ts`.
 *
 * @module drag-preview.test
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import * as React from "react";

import {
  clearBlocks,
  registerBlocks,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";

import { Canvas, CANVAS_ROOT_CLASS } from "./canvas";
import { DropIndicator, useCanvasDrag } from "./canvas-drag";
import { insertDragPreview } from "./drag-preview";
import type { DropTarget } from "./drop-targets";
import { useEditorState } from "../store/editor-state";
import { registrySlotSource } from "../panels/add/inserter";

afterEach(async () => {
  // A release arms a one-task click suppressor; let it run out before the
  // next case presses again.
  await new Promise(resolve => {
    setTimeout(resolve, 0);
  });
  cleanup();
  clearBlocks();
  buildsProps = {};
});

/** The props the row builds with, so a case can make the card refuse it. */
let buildsProps: Record<string, unknown> = {};

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.setPointerCapture = function setPointerCapture(): void {};
  element.releasePointerCapture = function releasePointerCapture(): void {};
  element.hasPointerCapture = function hasPointerCapture(): boolean {
    return true;
  };
  element.scrollIntoView = function scrollIntoView(): void {};
});

/** A heading, a link when its props say so, and a card refusing links. */
const BLOCKS: AnyBlockDefinition[] = [
  {
    name: "test/heading",
    version: 1,
    description: "A heading.",
    example: { props: {} },
    editor: { label: "Heading" },
    contentModel: (props: { link?: string }) => ({
      is: props.link ? ["flow", "interactive"] : ["flow"],
    }),
    render: () => React.createElement("h2", null, "heading"),
  },
  {
    name: "test/card",
    version: 1,
    description: "A card that refuses anything clickable inside it.",
    example: { props: {} },
    editor: { label: "Card" },
    slots: { children: {} },
    contentModel: () => ({
      is: ["flow", "interactive"],
      accepts: { without: ["interactive"] },
    }),
    render: () => React.createElement("div", null, "card"),
  },
] as never;

function node(id: string, type: string): BlockNode {
  return { id, type, version: 1, props: {} };
}

function documentOf(nodes: BlockNode[]): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes };
}

/** A palette row that names itself, the canvas, and the line with its preview. */
function Host({ document: doc }: { document: BlockDocument }) {
  const editor = useEditorState({ initialDocument: doc });
  const shell = React.useRef<HTMLDivElement | null>(null);
  const canvasRoot = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    canvasRoot.current =
      shell.current?.querySelector<HTMLElement>(`.${CANVAS_ROOT_CLASS}`) ??
      null;
  });
  const drag = useCanvasDrag({
    editor,
    slots: registrySlotSource(),
    nesting: { parentsOf: () => undefined, slotAllowOf: () => undefined },
    canvasRoot,
  });
  return (
    <div ref={shell}>
      <button
        type="button"
        data-testid="palette-row"
        onPointerDown={event =>
          drag.beginInsertDrag(event, {
            blockName: "test/heading",
            makeNode: () => ({
              ...node("brand-new", "test/heading"),
              props: buildsProps,
            }),
            shown: { label: "Heading", icon: "heading" },
          })
        }
      >
        Heading
      </button>
      <Canvas
        document={editor.document}
        siteStyles={false}
        selectedId={editor.selectedId}
        onSelect={editor.select}
        dragHandlers={drag.handlers}
        overlay={<DropIndicator target={drag.target} preview={drag.preview} />}
      />
    </div>
  );
}

/** Stack each rendered block beneath the last, as the real layout does. */
function layout(container: HTMLElement, heights: Record<string, number>): void {
  const root = container.querySelector<HTMLElement>(`.${CANVAS_ROOT_CLASS}`);
  if (root === null) throw new Error("no canvas root rendered");
  root.getBoundingClientRect = () =>
    ({ x: 0, y: 0, width: 400, height: 1000, top: 0, left: 0 }) as DOMRect;
  let top = 0;
  root
    .querySelectorAll<HTMLElement>(`[${NODE_ID_ATTRIBUTE}]`)
    .forEach(element => {
      const id = element.getAttribute(NODE_ID_ATTRIBUTE) ?? "";
      const height = heights[id] ?? 100;
      const box = { x: 0, y: top, width: 400, height, top, left: 0 } as DOMRect;
      element.getBoundingClientRect = () => box;
      top += height;
    });
}

function mount(nodes: BlockNode[], heights: Record<string, number>) {
  registerBlocks(BLOCKS, { source: "drag-preview-test" });
  const result = render(<Host document={documentOf(nodes)} />);
  layout(result.container, heights);
  return result;
}

/** Moves and releases go to the document, where a palette drag is followed. */
function moveTo(x: number, y: number): void {
  fireEvent.pointerMove(document, { pointerId: 7, clientX: x, clientY: y });
}

function release(x: number, y: number): void {
  fireEvent.pointerUp(document, { pointerId: 7, clientX: x, clientY: y });
}

function pressRow(row: HTMLElement): void {
  fireEvent.pointerDown(row, {
    button: 0,
    pointerId: 7,
    clientX: 300,
    clientY: 500,
  });
}

function previewIn(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>(".nx-drag-preview");
}

describe("the preview at the pointer during a drag from a palette", () => {
  it("shows the row's name and mark at the pointer, beside the line, and goes on the drop", () => {
    const { container, getByTestId } = mount(
      [node("a", "test/heading"), node("b", "test/heading")],
      { a: 100, b: 100 }
    );
    pressRow(getByTestId("palette-row"));
    moveTo(200, 90);

    const preview = previewIn(container);
    expect(container.querySelector(".nx-drop-indicator")).not.toBeNull();
    expect(preview?.textContent).toBe("Heading");
    // The tile's mark, drawn as Add draws it.
    expect(preview?.querySelector(".nx-block-icon")).not.toBeNull();
    // Beside the pointer rather than under it, so the hand cursor and the
    // line stay in sight: the canvas here is unscaled at the origin.
    expect(preview?.style.left).toBe("212px");
    expect(preview?.style.top).toBe("102px");
    // A pointer drag describes itself; the row's click and the keyboard
    // move are the routes that announce.
    expect(preview?.getAttribute("aria-hidden")).toBe("true");

    // It follows the pointer.
    moveTo(150, 180);
    expect(previewIn(container)?.style.left).toBe("162px");
    expect(previewIn(container)?.style.top).toBe("192px");

    release(150, 180);
    expect(previewIn(container)).toBeNull();
  });

  it("is hidden over a place the block may not go", () => {
    // The card refuses a linked heading, which is what this row builds.
    buildsProps = { link: "/go" };
    const { container, getByTestId } = mount([node("card", "test/card")], {
      card: 100,
    });
    pressRow(getByTestId("palette-row"));
    moveTo(200, 50);

    expect(previewIn(container)).toBeNull();
    release(200, 50);
  });

  it("is hidden as soon as the pointer crosses into a refusing place, while the line is still held", () => {
    // The switch rule holds the line after the first heading for a few
    // pixels past the card's edge; the card refuses the linked heading this
    // row builds, and the preview goes at once, as the refusal's notice
    // comes at once.
    buildsProps = { link: "/go" };
    const { container, getByTestId } = mount(
      [node("a", "test/heading"), node("card", "test/card")],
      { a: 100, card: 100 }
    );
    pressRow(getByTestId("palette-row"));
    moveTo(200, 95);
    expect(previewIn(container)?.textContent).toBe("Heading");

    moveTo(200, 101);
    expect(container.querySelector(".nx-drop-indicator")).not.toBeNull();
    expect(previewIn(container)).toBeNull();
    release(200, 101);
  });

  it("is drawn over the same place when the block may go there", () => {
    // The control for the case above: the same aim with a plain heading,
    // which the card takes, draws the preview.
    const { container, getByTestId } = mount([node("card", "test/card")], {
      card: 100,
    });
    pressRow(getByTestId("palette-row"));
    moveTo(200, 50);

    expect(previewIn(container)?.textContent).toBe("Heading");
    release(200, 50);
  });
});

describe("insertDragPreview", () => {
  const target = { id: "t", axis: "y" } as unknown as DropTarget;
  const subject = {
    kind: "insert",
    blockName: "test/heading",
    makeNode: () => null,
    shown: { label: "Heading", icon: "heading" },
  } as const;

  it("draws the row where the pointer is while the block has a place", () => {
    expect(
      insertDragPreview(subject, { x: 4, y: 5 }, { target, refused: false })
    ).toEqual({ label: "Heading", icon: "heading", at: { x: 4, y: 5 } });
  });

  it("draws nothing over a refusal, even while a line is still held", () => {
    // The switch rule can keep a committed line for a few pixels after the
    // pointer crosses into a refusing region; the preview follows the
    // refusal at once, as the notice does.
    expect(
      insertDragPreview(subject, { x: 4, y: 5 }, { target, refused: true })
    ).toBeNull();
  });

  it("draws nothing for a move, or for a row that names nothing", () => {
    expect(
      insertDragPreview(
        { kind: "move", nodeId: "a" },
        { x: 4, y: 5 },
        { target, refused: false }
      )
    ).toBeNull();
    const { shown: _shown, ...unnamed } = subject;
    expect(
      insertDragPreview(unnamed, { x: 4, y: 5 }, { target, refused: false })
    ).toBeNull();
  });
});
