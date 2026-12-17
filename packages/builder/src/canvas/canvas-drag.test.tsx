// @vitest-environment jsdom

/**
 * Dragging a block, driven through a host that renders a real canvas.
 *
 * The harness mounts what a consumer mounts — an editor state, a canvas
 * carrying the handlers, and the indicator in its overlay — rather than the
 * smallest thing that makes the hook execute. A harness that mounted the hook
 * and returned null would exercise every pointer path while the rendering never
 * ran, which is precisely how a dropped field survives review in this package.
 *
 * **Rectangles are stubbed, because jsdom reports every element as zero-sized.**
 * That is not a limitation being worked around: the geometry is deliberately
 * pure and asserted in `drop-targets.test.ts`, so what remains for this file is
 * the GESTURE — when a press becomes a drag, what a release commits, and what
 * abandons one. Each of those is real here.
 *
 * @module canvas-drag.test
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";

import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type ComponentLookup,
  type DocumentLimits,
  type NestingSource,
  DEFAULT_LIMITS,
} from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";

import { Canvas, CANVAS_ROOT_CLASS } from "./canvas";
import { DropIndicator, useCanvasDrag } from "./canvas-drag";
import { useEditorState, type EditorState } from "../store/editor-state";
import { registrySlotSource, type SlotSource } from "../panels/add/inserter";

afterEach(() => {
  cleanup();
  clearBlocks();
  captured = [];
});

/** Pointer ids the canvas has taken capture of, newest last. */
let captured: number[] = [];

beforeAll(() => {
  // Absent from jsdom entirely. Without them the first pointerdown throws and
  // every case below fails on the harness rather than on the behaviour.
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.setPointerCapture = function setPointerCapture(id: number): void {
    captured.push(id);
  };
  element.releasePointerCapture = function releasePointerCapture(): void {};
  element.hasPointerCapture = function hasPointerCapture(): boolean {
    return true;
  };
  element.scrollIntoView = function scrollIntoView(): void {};
});

/** A block that renders its children inside a wrapper, so slots are reachable. */
const BLOCKS = [
  {
    name: "test/heading",
    version: 1,
    description: "A heading.",
    example: { props: {} },
    editor: { label: "Heading" },
    render: () => React.createElement("h2", null, "heading"),
  },
  {
    name: "test/box",
    version: 1,
    description: "A container.",
    example: { props: {} },
    editor: { label: "Box" },
    slots: { children: {} },
    render: () => React.createElement("div", null, "box"),
  },
];

function node(id: string, type: string, slots?: Record<string, BlockNode[]>) {
  return {
    id,
    type,
    version: 1,
    props: {},
    ...(slots ? { slots } : {}),
  } as BlockNode;
}

function documentOf(nodes: BlockNode[]): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes } as BlockDocument;
}

/** The editor the last render produced, for asserting what a drop did. */
let editorRef: EditorState | null = null;
/** The drag state the last render produced, for what it says it refuses. */
let dragRef: ReturnType<typeof useCanvasDrag> | null = null;

/**
 * Everything is permitted, so a refused placement never masks a case that is
 * about the gesture rather than about nesting.
 */
const PERMISSIVE: NestingSource = {
  parentsOf: () => undefined,
  slotAllowOf: () => undefined,
};

function Host({
  document,
  nesting = PERMISSIVE,
  slots = registrySlotSource(),
  definitions,
  limits,
  onRefused,
}: {
  document: BlockDocument;
  nesting?: NestingSource;
  slots?: SlotSource;
  definitions?: ComponentLookup;
  limits?: DocumentLimits;
  onRefused?: (refusal: { sentence: string }) => void;
}): React.JSX.Element {
  // The editor is where room is judged; the drag hands it the move and the
  // editor tells the host why when it refuses.
  const editor = useEditorState({
    initialDocument: document,
    ...(limits === undefined ? {} : { limits }),
    ...(definitions === undefined ? {} : { definitions }),
    ...(onRefused === undefined ? {} : { onRefused }),
  });
  editorRef = editor;
  const drag = useCanvasDrag({
    editor,
    slots,
    nesting,
    ...(definitions === undefined ? {} : { definitions }),
  });
  dragRef = drag;

  return (
    <Canvas
      document={editor.document}
      siteStyles={{ css: "" } as never}
      selectedId={editor.selectedId}
      onSelect={editor.select}
      dragHandlers={drag.handlers}
      overlay={<DropIndicator target={drag.target} />}
    />
  );
}

/**
 * Give every rendered element a rectangle, since jsdom gives them none.
 *
 * The canvas root spans the viewport and each block is stacked beneath the last,
 * which is what the real layout does and what the axis derivation reads.
 */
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

function rootOf(container: HTMLElement): HTMLElement {
  const root = container.querySelector<HTMLElement>(`.${CANVAS_ROOT_CLASS}`);
  if (root === null) throw new Error("no canvas root rendered");
  return root;
}

function indicator(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>(".nx-drop-indicator");
}

function press(root: HTMLElement, target: Element, x: number, y: number): void {
  fireEvent.pointerDown(target, {
    button: 0,
    pointerId: 1,
    clientX: x,
    clientY: y,
  });
  void root;
}

function moveTo(root: HTMLElement, x: number, y: number): void {
  fireEvent.pointerMove(root, { pointerId: 1, clientX: x, clientY: y });
}

function release(root: HTMLElement, x: number, y: number): void {
  fireEvent.pointerUp(root, { pointerId: 1, clientX: x, clientY: y });
}

function blockElement(container: HTMLElement, id: string): Element {
  const element = container.querySelector(`[${NODE_ID_ATTRIBUTE}="${id}"]`);
  if (element === null) throw new Error(`no element for ${id}`);
  return element;
}

/** Three stacked blocks: 0-100, 100-200, 200-300. */
function renderThree() {
  registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
  const result = render(
    <Host
      document={documentOf([
        node("a", "test/heading"),
        node("b", "test/heading"),
        node("c", "test/heading"),
      ])}
    />
  );
  layout(result.container, { a: 100, b: 100, c: 100 });
  return { ...result, root: rootOf(result.container) };
}

describe("useCanvasDrag", () => {
  it("does not start a drag, or move anything, on a click", () => {
    // A press that never travels is a click. Without the activation threshold
    // every click on a block commits a move to the position it already occupies,
    // and the undo history fills with edits the author never made.
    const { container, root } = renderThree();
    const before = editorRef?.undoDepth ?? -1;

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 201, 51);
    release(root, 201, 51);

    expect(indicator(container)).toBeNull();
    expect(editorRef?.undoDepth).toBe(before);
  });

  it("does not capture the pointer for a press that stays a click", () => {
    /*
     * The mechanism behind a regression that made every canvas click CLEAR the
     * selection instead of setting it.
     *
     * Capture retargets later pointer events to the capturing element, and the
     * browser derives a click's target from where the press and the release
     * landed — so capturing on `pointerdown` made every click report the canvas
     * ROOT as its target, and the canvas read "no block above this target" as a
     * click on the background.
     *
     * jsdom implements no capture retargeting and synthesises no click from a
     * press, so the SYMPTOM cannot be reproduced here. When capture is taken is
     * observable, and it is what the defect actually was.
     */
    const { container, root } = renderThree();

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 201, 51);
    release(root, 201, 51);

    expect(captured).toEqual([]);
  });

  it("captures the pointer once the drag activates", () => {
    // The positive control, and the reason capture exists at all: a drag may
    // leave the canvas and has to keep receiving moves. Without this, "never
    // captures" would also pass on a canvas that never captures.
    const { container, root } = renderThree();

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 250);

    expect(captured).toEqual([1]);
  });

  it("shows an indicator once the pointer has travelled far enough", () => {
    const { container, root } = renderThree();

    press(root, blockElement(container, "a"), 200, 50);
    expect(indicator(container)).toBeNull();

    moveTo(root, 200, 250);

    // The presence of the line is asserted BEFORE anything about where it is:
    // every later assertion about a position would be satisfied by absence, and
    // an indicator that never appears would certify them all.
    expect(indicator(container)).not.toBeNull();
  });

  it("measures the activation threshold in CLIENT pixels, not canvas ones", () => {
    /*
     * The threshold separates a click from an intent to move, which is a fact
     * about the hand rather than about the canvas's coordinate system. The
     * canvas is scaled so a tier wider than the region stays editable, and
     * every client rectangle then comes back in painted pixels — so a distance
     * converted into canvas coordinates is LARGER than the hand moved.
     *
     * Measured in that space the threshold shrinks with the canvas: painted at
     * half size, the 4px separating a click from a drag needs only 2px of real
     * movement, and ordinary click jitter starts committing moves the author
     * never made.
     */
    const { container, root } = renderThree();
    // Painted 400 wide against 800 laid out: the canvas is drawn at half size.
    Object.defineProperty(root, "offsetWidth", { value: 800 });
    Object.defineProperty(root, "offsetHeight", { value: 2000 });

    press(root, blockElement(container, "a"), 200, 50);
    // Three pixels of hand movement, below the four the threshold asks for —
    // but six once converted into the canvas's own coordinates.
    moveTo(root, 200, 53);

    expect(indicator(container)).toBeNull();
  });

  it("still activates on a real drag while the canvas is scaled", () => {
    /*
     * The control on the case above, and it has to be here: a threshold that
     * had become unreachable — or a drag that never starts under a scaled
     * canvas at all — satisfies that assertion perfectly, because it is
     * satisfied by absence.
     */
    const { container, root } = renderThree();
    Object.defineProperty(root, "offsetWidth", { value: 800 });
    Object.defineProperty(root, "offsetHeight", { value: 2000 });

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 250);

    expect(indicator(container)).not.toBeNull();
  });

  it("advances the target when the page SCROLLS under a still pointer", () => {
    /*
     * What autoscroll does: the pointer rests in the edge band and the content
     * travels beneath it. The drag re-aims every frame from the same client
     * coordinates, so the only thing that moves is the canvas's own rectangle.
     *
     * The target-switch rule needs a coordinate that MOVES in that situation,
     * or a rival target's distance from its anchor stays zero however far the
     * page travels — the committed target never advances and the indicator
     * stays on a position that has scrolled off screen. It also needs one that
     * is not divided by the canvas scale, or the threshold asks for less hand
     * movement the further the canvas is zoomed out. Painted coordinates are
     * the only space that is both.
     *
     * Driven by moving the ROOT's rectangle rather than by running the
     * autoscroll frame: jsdom lays nothing out, so the pump has no scroller to
     * move and no rectangle to re-read. Moving the rectangle under a fixed
     * pointer is precisely what a scroll does to the numbers this reads.
     */
    const { container, root } = renderThree();

    // The root starts at the origin; blocks a/b/c stack at y 0, 100, 200.
    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 250);
    expect(indicator(container)).not.toBeNull();
    const before = indicator(container)?.getAttribute("style") ?? "";

    /*
     * The page scrolls: everything moves UP, so the root's rectangle starts
     * higher while the pointer has not moved at all.
     *
     * TWICE, because the rule anchors on the move where the candidate first
     * differs and then measures travel FROM that anchor — one step sets the
     * anchor and cannot also have travelled from it. Autoscroll is many small
     * frames, so two is the smallest faithful model of it rather than a
     * concession.
     */
    const scrollTo = (offset: number): void => {
      root.getBoundingClientRect = () =>
        ({
          x: 0,
          y: -offset,
          width: 400,
          height: 1000,
          top: -offset,
          left: 0,
        }) as DOMRect;
      moveTo(root, 200, 250);
    };
    scrollTo(200);
    scrollTo(400);

    const after = indicator(container)?.getAttribute("style") ?? "";
    expect(after).not.toBe("");
    // The line has moved, because a different position is now under the
    // pointer. Read from the drawn indicator rather than from internal state:
    // what an author sees is the thing this rule exists to keep honest.
    expect(after).not.toBe(before);
  });

  it("commits a move to the position the line was drawn at", () => {
    const { container, root } = renderThree();

    press(root, blockElement(container, "a"), 200, 50);
    // Past the middle of the last block, so the line is the document end.
    moveTo(root, 200, 290);
    expect(indicator(container)).not.toBeNull();
    release(root, 200, 290);

    // "a" removed from the front and re-inserted at the end.
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(["b", "c", "a"]);
  });

  it("leaves the document alone when the pointer is released off the canvas", () => {
    // Committing "the last valid target" from a pointer that has since left
    // would drop the block somewhere the author was not pointing when they let
    // go.
    const { container, root } = renderThree();
    const order = editorRef?.document.nodes.map(n => n.id);

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 250);
    moveTo(root, 200, 5000);
    release(root, 200, 5000);

    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(order);
    expect(indicator(container)).toBeNull();
  });

  it("abandons the drag on Escape, and commits nothing after it", () => {
    const { container, root } = renderThree();
    const order = editorRef?.document.nodes.map(n => n.id);

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 290);
    expect(indicator(container)).not.toBeNull();

    // Dispatched on the DOCUMENT, which is the point: pointer capture does not
    // move focus, so a handler bound to the canvas would never see this.
    fireEvent.keyDown(document, { key: "Escape" });

    expect(indicator(container)).toBeNull();
    release(root, 200, 290);
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(order);
  });

  it("abandons the drag when the browser cancels the gesture", () => {
    // A cancel is the pointer being taken away — captured elsewhere, or a touch
    // that became a scroll. Dropping there would commit a move the author never
    // released.
    const { container, root } = renderThree();
    const order = editorRef?.document.nodes.map(n => n.id);

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 290);
    fireEvent.pointerCancel(root, { pointerId: 1 });

    expect(indicator(container)).toBeNull();
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(order);
  });

  it("refuses to drag a locked block", () => {
    // The engine declares `locked` as "the editor command layer must not let the
    // author move or delete this node", and a drag is that layer.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const locked = { ...node("a", "test/heading"), locked: true } as BlockNode;
    const { container } = render(
      <Host document={documentOf([locked, node("b", "test/heading")])} />
    );
    layout(container, { a: 100, b: 100 });
    const root = rootOf(container);
    const order = editorRef?.document.nodes.map(n => n.id);

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 190);

    expect(indicator(container)).toBeNull();
    release(root, 200, 190);
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(order);
  });

  it("says why a block holding a locked block will not move, over the block, and lets go on release", () => {
    // The press still selects; a drag that cannot happen draws the lock's
    // reason over the held block rather than nothing, and moves nothing.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const holder = {
      ...node("a", "test/box", {
        children: [{ ...node("a1", "test/heading"), locked: true }],
      }),
    } as BlockNode;
    const { container } = render(
      <Host document={documentOf([holder, node("b", "test/heading")])} />
    );
    layout(container, { a: 100, a1: 50, b: 100 });
    const root = rootOf(container);
    const order = editorRef?.document.nodes.map(n => n.id);

    press(root, blockElement(container, "a"), 200, 10);
    // A press that has not travelled far enough says nothing yet.
    moveTo(root, 201, 11);
    expect(dragRef?.refusal ?? null).toBeNull();
    moveTo(root, 200, 190);

    expect(indicator(container)).toBeNull();
    expect(dragRef?.refusal).toMatchObject({
      parentId: "a",
      lock: { code: "layers-locked", relation: "inside", verb: "move" },
    });
    release(root, 200, 190);
    expect(dragRef?.refusal ?? null).toBeNull();
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(order);
  });

  it("lets go of a held block's reason on a release outside the canvas, and on Escape", () => {
    // Once the reason is drawn the hand may leave the canvas, as any drag
    // may: its release lands on the document, and Escape abandons it there.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const locked = { ...node("a", "test/heading"), locked: true } as BlockNode;
    const { container } = render(
      <Host document={documentOf([locked, node("b", "test/heading")])} />
    );
    layout(container, { a: 100, b: 100 });
    const root = rootOf(container);

    press(root, blockElement(container, "a"), 200, 10);
    moveTo(root, 200, 190);
    expect(dragRef?.refusal).toMatchObject({ parentId: "a" });
    fireEvent.pointerUp(document, { pointerId: 1, clientX: 900, clientY: 900 });
    expect(dragRef?.refusal ?? null).toBeNull();

    press(root, blockElement(container, "a"), 200, 10);
    moveTo(root, 200, 190);
    expect(dragRef?.refusal).toMatchObject({ parentId: "a" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(dragRef?.refusal ?? null).toBeNull();
    // Abandoned, not merely hidden: the same press draws nothing more.
    moveTo(root, 200, 10);
    moveTo(root, 200, 190);
    expect(dragRef?.refusal ?? null).toBeNull();
  });

  it("forgets a held press released outside the canvas before it meant a drag", () => {
    // The press never travelled far enough to draw the reason, and its
    // release landed off the canvas: a hover back afterwards is no press.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const locked = { ...node("a", "test/heading"), locked: true } as BlockNode;
    const { container } = render(
      <Host document={documentOf([locked, node("b", "test/heading")])} />
    );
    layout(container, { a: 100, b: 100 });
    const root = rootOf(container);

    press(root, blockElement(container, "a"), 200, 10);
    moveTo(root, 201, 11);
    fireEvent.pointerUp(document, { pointerId: 1, clientX: 900, clientY: 900 });
    moveTo(root, 200, 190);

    expect(dragRef?.refusal ?? null).toBeNull();
  });

  it("refuses a drop into a locked block, in the lock's words", () => {
    // The drop indicator asks the editor's lock question, which answers for a
    // block locked in Layers now that its refusal is no longer swallowed.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const locked = {
      ...node("box", "test/box", { children: [node("in", "test/heading")] }),
      locked: true,
    } as BlockNode;
    const { container } = render(
      <Host document={documentOf([node("a", "test/heading"), locked])} />
    );
    layout(container, { a: 100, box: 200, in: 50 });
    const root = rootOf(container);

    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 140);
    moveTo(root, 200, 145);

    expect(dragRef?.refusal).toMatchObject({
      lock: { code: "layers-locked", relation: "destination" },
    });
    release(root, 200, 145);
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(["a", "box"]);
  });

  it("judges a moved component instance by the roots of its definition", () => {
    // The instance node's type is not a registered block, and the nesting
    // rule answers "no restriction" for it — so a component whose root
    // belongs only inside a Columns, refused at the insert, could be dragged
    // into the page root afterwards. Judged by what it draws, the same move
    // is refused; without the definitions there is nothing to judge it by,
    // and it moves — which is the control that proves the roots did it.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const nesting: NestingSource = {
      parentsOf: type => (type === "test/item" ? ["test/columns"] : undefined),
      slotAllowOf: () => undefined,
    };
    const definitions: ComponentLookup = new Map([
      [
        "c",
        {
          formatVersion: 1,
          kind: "component",
          nodes: [node("d1", "test/item")],
        } as BlockDocument,
      ],
    ]);
    const instance = {
      ...node("i1", "nextly/component-instance"),
      props: { componentId: "c" },
    } as BlockNode;
    const page = () => documentOf([instance, node("b", "test/heading")]);

    const judged = render(
      <Host document={page()} nesting={nesting} definitions={definitions} />
    );
    layout(judged.container, { i1: 100, b: 100 });
    const root = rootOf(judged.container);
    press(root, blockElement(judged.container, "i1"), 200, 50);
    moveTo(root, 200, 190);
    release(root, 200, 190);
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(["i1", "b"]);
    judged.unmount();

    const unjudged = render(<Host document={page()} nesting={nesting} />);
    layout(unjudged.container, { i1: 100, b: 100 });
    const root2 = rootOf(unjudged.container);
    press(root2, blockElement(unjudged.container, "i1"), 200, 50);
    moveTo(root2, 200, 190);
    release(root2, 200, 190);
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual(["b", "i1"]);
  });

  it("reads a block's child regions from the slot source the caller supplies", () => {
    // The caller's source says the Box declares no slots, though the registry
    // says it does. Aimed at the middle of the Box, the heading lands beside
    // it at the top level rather than inside it: the regions are the caller's.
    // The control below drops the same way with the registry as the source,
    // and the heading lands inside, so the Box's region is reachable.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const page = () =>
      documentOf([node("a", "test/heading"), node("box", "test/box")]);
    const dropOnBox = (slots: SlotSource): BlockDocument | undefined => {
      const result = render(<Host document={page()} slots={slots} />);
      layout(result.container, { a: 100, box: 100 });
      const root = rootOf(result.container);
      press(root, blockElement(result.container, "a"), 200, 50);
      moveTo(root, 200, 150);
      release(root, 200, 150);
      const after = editorRef?.document;
      result.unmount();
      return after;
    };

    const noSlots = dropOnBox({ slotsOf: () => undefined });
    expect(noSlots?.nodes.map(n => n.id)).toEqual(["box", "a"]);
    expect(noSlots?.nodes[0]?.slots).toBeUndefined();

    const registry = dropOnBox(registrySlotSource());
    expect(registry?.nodes.map(n => n.id)).toEqual(["box"]);
    expect(registry?.nodes[0]?.slots?.children?.map(n => n.id)).toEqual(["a"]);
  });

  it("judges a region once for the gesture, however often the pointer moves in it", () => {
    // Every move resolves the drop again, and the region's answer cannot
    // change mid-drag. Counted through the nesting source every verdict
    // reads; the first move into the Box's region is the control that the
    // count moves at all.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    let asked = 0;
    const nesting: NestingSource = {
      parentsOf: () => {
        asked += 1;
        return undefined;
      },
      slotAllowOf: () => {
        asked += 1;
        return undefined;
      },
    };
    const { container } = render(
      <Host
        document={documentOf([
          node("a", "test/heading"),
          node("box", "test/box"),
        ])}
        nesting={nesting}
      />
    );
    layout(container, { a: 100, box: 100 });
    const root = rootOf(container);
    press(root, blockElement(container, "a"), 200, 50);
    moveTo(root, 200, 150);
    expect(indicator(container)).not.toBeNull();
    const once = asked;
    expect(once).toBeGreaterThan(0);

    moveTo(root, 210, 160);
    moveTo(root, 220, 170);
    expect(asked).toBe(once);
  });

  it("hands a move to the editor, which refuses one the page has no room for and says why", () => {
    // The budget is spent in document order. Two instances of a three-node
    // component on a page with room for one: carrying the second ahead of
    // the first takes the budget the first had, and the page would draw a
    // placeholder where a component stood. The editor's own apply asks the
    // resolver with the move applied, under its caps, and tells the host why;
    // the control moves a block on the same page.
    registerBlocks(BLOCKS as never, { source: "canvas-drag-test" });
    const three: BlockDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        node("d1", "test/heading"),
        node("d2", "test/heading"),
        node("d3", "test/heading"),
      ],
    } as BlockDocument;
    const definitions: ComponentLookup = new Map([["three", three]]);
    const instance = (id: string): BlockNode =>
      ({
        ...node(id, "nextly/component-instance"),
        props: { componentId: "three" },
      }) as BlockNode;
    const page = () =>
      documentOf([
        node("p0", "test/heading"),
        instance("first"),
        instance("second"),
      ]);
    const limits = { ...DEFAULT_LIMITS, maxNodes: 6 };

    const raise = vi.fn();
    const refused = render(
      <Host
        document={page()}
        definitions={definitions}
        limits={limits}
        onRefused={refusal => raise(refusal.sentence)}
      />
    );
    layout(refused.container, { p0: 100, first: 100, second: 100 });
    const root = rootOf(refused.container);
    // From the bottom to just below the top block: ahead of "first".
    press(root, blockElement(refused.container, "second"), 200, 250);
    moveTo(root, 200, 110);
    release(root, 200, 110);
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual([
      "p0",
      "first",
      "second",
    ]);
    expect(raise).toHaveBeenCalledWith(expect.stringMatching(/no room left/));
    refused.unmount();

    const allowed = render(
      <Host
        document={page()}
        definitions={definitions}
        limits={limits}
        onRefused={refusal => raise(refusal.sentence)}
      />
    );
    layout(allowed.container, { p0: 100, first: 100, second: 100 });
    const root2 = rootOf(allowed.container);
    press(root2, blockElement(allowed.container, "p0"), 200, 50);
    moveTo(root2, 200, 290);
    release(root2, 200, 290);
    expect(editorRef?.document.nodes.map(n => n.id)).toEqual([
      "first",
      "second",
      "p0",
    ]);
  });

  it("ignores a press that is not the primary button", () => {
    // A right-click opens a context menu and a middle-click scrolls; starting a
    // drag from either takes a gesture the browser has already given a meaning.
    const { container, root } = renderThree();

    fireEvent.pointerDown(blockElement(container, "a"), {
      button: 2,
      pointerId: 1,
      clientX: 200,
      clientY: 50,
    });
    moveTo(root, 200, 290);

    expect(indicator(container)).toBeNull();
  });

  it("selects the dragged block when the drag begins", () => {
    const { container, root } = renderThree();

    press(root, blockElement(container, "b"), 200, 150);
    moveTo(root, 200, 290);

    expect(editorRef?.selectedId).toBe("b");
  });
});
