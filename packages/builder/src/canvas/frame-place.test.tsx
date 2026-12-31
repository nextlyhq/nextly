// @vitest-environment jsdom

/**
 * The part of the page in view, kept while the canvas's frame changes width.
 *
 * jsdom lays nothing out, so each case gives the frame's page a layout of
 * its own: ten blocks stacked one above the other, each as tall as the width
 * the frame is laid out at makes it, read from the iframe's own `width`
 * style. That is what makes these cases about the moment the width changes:
 * read before React changes the style, a block is where it was at the old
 * width; read after, where the new width puts it, as in a browser.
 *
 * The frame's scroll is the page's root element's, held here as a number.
 *
 * @module frame-place.test
 */
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { SELECTED_ATTRIBUTE } from "./canvas-block-marks";
import {
  CanvasFrame,
  SRCDOC_FRAME_SOURCE,
  type CanvasFrameSource,
} from "./canvas-frame";
import type { CanvasZoom } from "./canvas-zoom";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const PAGE_MARKER = "data-test-page";

const TEST_SOURCE: CanvasFrameSource = {
  srcDoc: SRCDOC_FRAME_SOURCE.srcDoc,
  ready: doc => doc.documentElement.hasAttribute(PAGE_MARKER),
  mountPoint: doc => doc.body,
};

/** The frame's view, in its own pixels. */
const VIEW = 800;
const BLOCKS = 10;

/** How the page lays out at a width: each block's height, and what is above. */
interface Layout {
  /** A block's height at the frame's width. */
  readonly height: (width: number) => number;
  /** The height of the site's own layout above the first block. */
  readonly above?: (width: number) => number;
  /** Blocks the width does not draw, as a block hidden on a device. */
  readonly hidden?: (width: number) => readonly number[];
  /** Read at each measure: a block above that grows once laid out. */
  readonly late?: () => number;
  /**
   * Blocks the render skips while still answering a rectangle, as a closed
   * disclosure's contents do where they are `content-visibility: hidden`.
   */
  readonly skipped?: readonly number[];
}

/** One block per row, each as tall as the width makes it. */
const NARROWER_IS_TALLER: Layout = {
  height: width => (width >= 1280 ? 100 : 150),
};

/** Which blocks are selected, by index: "primary" or "" for the others. */
type Marks = Readonly<Record<number, string>>;

function Page({ marks = {} }: { marks?: Marks }): React.JSX.Element {
  return (
    <div className="nx-canvas">
      {Array.from({ length: BLOCKS }, (_, index) => (
        <section
          key={index}
          {...{ [NODE_ID_ATTRIBUTE]: `b${String(index)}` }}
          {...(marks[index] === undefined
            ? {}
            : { [SELECTED_ATTRIBUTE]: marks[index] })}
        />
      ))}
    </div>
  );
}

/** A frame whose preview width's handles are dragged, as the host holds it. */
function DraggedFrame({
  zoom,
  marks,
}: {
  zoom: CanvasZoom;
  marks: Marks;
}): React.JSX.Element {
  const [override, setOverride] = React.useState<number | null>(null);
  return (
    <CanvasFrame
      width={override ?? 1280}
      zoom={zoom}
      title="Home"
      source={TEST_SOURCE}
      previewWidth={{
        breakpoints: undefined,
        edited: "base",
        deviceWidth: 1280,
        override,
        onChange: setOverride,
      }}
    >
      <Page marks={marks} />
    </CanvasFrame>
  );
}

/**
 * A frame laid out by `layout`, scrolled to `scroll`, with its page loaded.
 * Answers with the way to change its width and zoom, and to read the scroll
 * and where a block is in the view.
 */
function framedPage({
  layout = NARROWER_IS_TALLER,
  scroll,
  selected,
  zoom = { kind: "fixed", scale: 1 },
  dragged = false,
}: {
  layout?: Layout;
  scroll: number;
  /** One selected block, or several with the primary named. */
  selected?: number | Marks;
  zoom?: CanvasZoom;
  /** Drawn with the preview width's handles, as the host gives them. */
  dragged?: boolean;
}) {
  const marks: Marks =
    selected === undefined
      ? {}
      : typeof selected === "number"
        ? { [selected]: "primary" }
        : selected;
  const view = (width: number, nextZoom: CanvasZoom) =>
    dragged ? (
      <DraggedFrame zoom={nextZoom} marks={marks} />
    ) : (
      <CanvasFrame
        width={width}
        zoom={nextZoom}
        title="Home"
        source={TEST_SOURCE}
      >
        <Page marks={marks} />
      </CanvasFrame>
    );
  const { container, rerender } = render(view(1280, zoom));
  const frame = container.querySelector("iframe");
  const doc = frame?.contentDocument;
  if (frame == null || doc == null) throw new Error("no frame document");
  act(() => {
    doc.documentElement.setAttribute(PAGE_MARKER, "");
    frame.dispatchEvent(new Event("load"));
  });

  let top = scroll;
  const scroller = doc.scrollingElement ?? doc.documentElement;
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, value);
    },
  });
  // How each scroll was asked for: an instant one, never the site's smooth.
  const behaviours: Array<ScrollBehavior | undefined> = [];
  Object.defineProperty(scroller, "scrollTo", {
    configurable: true,
    value: ({ top: to, behavior }: ScrollToOptions) => {
      behaviours.push(behavior);
      top = Math.max(0, to ?? top);
    },
  });
  Object.defineProperty(doc.documentElement, "clientHeight", {
    configurable: true,
    get: () => VIEW,
  });

  // The width the page is laid out at: the frame's own, as a browser's is.
  const laidOutAt = (): number => Number.parseFloat(frame.style.width);
  const blockTop = (index: number): number => {
    const width = laidOutAt();
    const hidden = layout.hidden?.(width) ?? [];
    let at = (layout.above?.(width) ?? 0) + (layout.late?.() ?? 0);
    for (let before = 0; before < index; before += 1) {
      if (!hidden.includes(before)) at += layout.height(width);
    }
    return at - top;
  };
  doc.querySelectorAll(`[${NODE_ID_ATTRIBUTE}]`).forEach(element => {
    const index = Number(element.getAttribute(NODE_ID_ATTRIBUTE)?.slice(1));
    Object.defineProperty(element, "getBoundingClientRect", {
      configurable: true,
      value: () => {
        const width = laidOutAt();
        const shown = !(layout.hidden?.(width) ?? []).includes(index);
        const height = shown ? layout.height(width) : 0;
        const y = shown ? blockTop(index) : 0;
        return DOMRect.fromRect({ x: 0, y, width: shown ? width : 0, height });
      },
    });
    // A box for each fragment drawn: none for a block not drawn at all.
    Object.defineProperty(element, "getClientRects", {
      configurable: true,
      value: () => {
        const box = element.getBoundingClientRect();
        return box.width > 0 || box.height > 0 ? [box] : [];
      },
    });
    Object.defineProperty(element, "checkVisibility", {
      configurable: true,
      value: () => !(layout.skipped ?? []).includes(index),
    });
    // `nearest`, as a browser does: moved only as far as it must be.
    Object.defineProperty(element, "scrollIntoView", {
      configurable: true,
      value: ({ behavior }: ScrollIntoViewOptions = {}) => {
        behaviours.push(behavior);
        const box = element.getBoundingClientRect();
        if (box.top < 0) top += box.top;
        else if (box.bottom > VIEW) top += box.bottom - VIEW;
      },
    });
  });

  return {
    switchTo(width: number, nextZoom: CanvasZoom = zoom): void {
      rerender(view(width, nextZoom));
    },
    /** The frame's next animation frame, and what runs in it. */
    nextFrame: () =>
      act(
        () =>
          new Promise<void>(resolve => {
            frame.contentWindow?.requestAnimationFrame(() => {
              resolve();
            });
          })
      ),
    /**
     * Drag the right width handle by `travel` and let go, as an author does.
     * Answers with the width the frame settled on.
     */
    drag(travel: number): number {
      const proto = window.Element.prototype as unknown as Record<
        string,
        unknown
      >;
      proto.setPointerCapture = function setPointerCapture(): void {};
      proto.releasePointerCapture = function releasePointerCapture(): void {};
      const right = container.querySelector<HTMLElement>(
        '[role="slider"][data-side="right"]'
      );
      if (right === null) throw new Error("no handle");
      act(() => {
        fireEvent.pointerDown(right, { button: 0, pointerId: 1, clientX: 0 });
      });
      act(() => {
        fireEvent.pointerMove(right, { pointerId: 1, clientX: travel });
      });
      act(() => {
        fireEvent.pointerUp(right, { pointerId: 1, clientX: travel });
      });
      return laidOutAt();
    },
    behaviours,
    scroll: () => top,
    /** The author's own scroll. */
    scrollBy: (by: number) => {
      top += by;
    },
    blockTop,
  };
}

describe("the part of the page in view, across a change of width", () => {
  it("keeps the first block starting in view where it was", () => {
    // At 1280, scrolled 450: b4 crosses the top, b5 starts 50px down.
    const page = framedPage({ scroll: 450 });
    expect(page.blockTop(5)).toBe(50);

    page.switchTo(1024);

    // At 1024 each block is 150 tall, so b5 starts 750 down the page.
    expect(page.blockTop(5)).toBe(50);
    expect(page.scroll()).toBe(700);
  });

  it("keeps the selected block where it was, before the first block in view", () => {
    // b7 is selected, 250px down the view; b5 starts in view above it.
    const page = framedPage({ scroll: 450, selected: 7 });
    expect(page.blockTop(7)).toBe(250);

    page.switchTo(1024);

    expect(page.blockTop(7)).toBe(250);
  });

  it("holds the first block in view when the selected one is out of view", () => {
    // b2 is selected but scrolled out above the view; b5 starts 50px down.
    const page = framedPage({ scroll: 450, selected: 2 });
    expect(page.blockTop(2)).toBe(-250);

    page.switchTo(1024);

    // Holding b2 off screen would put b5 200px down; the view keeps b5.
    expect(page.blockTop(5)).toBe(50);
  });

  it("keeps the offset the author sees when the scale changes with the width", () => {
    // Painted at 50%: b5's top is 50 of the frame's pixels down, 25 on screen.
    const page = framedPage({
      scroll: 450,
      zoom: { kind: "fixed", scale: 0.5 },
    });

    page.switchTo(1024, { kind: "fixed", scale: 1 });

    // At 100%, 25 on screen is 25 of the frame's pixels.
    expect(page.blockTop(5)).toBe(25);
  });

  it("leaves a page at its top at its top", () => {
    // The site's layout above the first block grows at the narrower width.
    // Holding the first block would scroll the page by the difference; a page
    // at its top stays there instead, as a browser's does.
    const page = framedPage({
      scroll: 0,
      layout: {
        ...NARROWER_IS_TALLER,
        above: width => (width >= 1280 ? 60 : 90),
      },
    });

    page.switchTo(1024);

    expect(page.scroll()).toBe(0);
    // The control: the first block did move, so holding it would have scrolled.
    expect(page.blockTop(0)).toBe(90);
  });

  it("hands over to the next block when the held one is not drawn at the new width", () => {
    const page = framedPage({
      scroll: 450,
      layout: {
        ...NARROWER_IS_TALLER,
        hidden: width => (width < 1280 ? [5] : []),
      },
    });
    expect(page.blockTop(6)).toBe(150);

    page.switchTo(1024);

    // b5 is gone at 1024, so b6, 150px down the view before, is held there.
    expect(page.blockTop(6)).toBe(150);
  });

  it("looks once more in the next frame, for a block that grows once laid out", async () => {
    // Something above b5 grows by 40 after the new width is laid out, as an
    // image or a block that measures itself does.
    let grown = 0;
    const page = framedPage({
      scroll: 450,
      layout: { ...NARROWER_IS_TALLER, late: () => grown },
    });

    page.switchTo(1024);
    grown = 40;
    expect(page.blockTop(5)).toBe(90);

    await page.nextFrame();

    expect(page.blockTop(5)).toBe(50);
  });

  it("does not look again once the author has scrolled", async () => {
    let grown = 0;
    const page = framedPage({
      scroll: 450,
      layout: { ...NARROWER_IS_TALLER, late: () => grown },
    });

    page.switchTo(1024);
    grown = 40;
    page.scrollBy(10);

    await page.nextFrame();

    // Their scroll stands: b5 is where the growth and their scroll put it.
    expect(page.blockTop(5)).toBe(80);
  });

  it("scrolls at once, never with the site's own smooth scrolling", () => {
    const page = framedPage({ scroll: 450 });

    page.switchTo(1024);

    expect(page.behaviours.length).toBeGreaterThan(0);
    expect(new Set(page.behaviours)).toEqual(new Set(["instant"]));
  });

  it("holds the primary block where several are selected", () => {
    // b5 comes first on the page, but b7 is the one the author last chose.
    const page = framedPage({ scroll: 450, selected: { 5: "", 7: "primary" } });
    expect(page.blockTop(7)).toBe(250);

    page.switchTo(1024);

    expect(page.blockTop(7)).toBe(250);
  });

  it("holds the first block starting in view when the selected one only crosses the top", () => {
    // b4 is selected, its top 50px above the view. A long selected section
    // read from its middle would be held by a top far off screen, where the
    // new width has moved everything inside it; the first block starting in
    // view says where the author is reading.
    const page = framedPage({ scroll: 450, selected: 4 });
    expect(page.blockTop(4)).toBe(-50);

    page.switchTo(1024);

    expect(page.blockTop(5)).toBe(50);
  });

  it("leaves a page at its top at its top with a block selected in view", () => {
    const page = framedPage({
      scroll: 0,
      selected: 2,
      layout: {
        ...NARROWER_IS_TALLER,
        above: width => (width >= 1280 ? 60 : 90),
      },
    });

    page.switchTo(1024);

    expect(page.scroll()).toBe(0);
    // The control: holding b2 would have scrolled by its move.
    expect(page.blockTop(2)).toBe(390);
  });

  it("brings the selected block back into view from a page's top, where the new width pushes it out", () => {
    // b7's top is 760 at 1280, inside an 800px view; at 1024 it is 1140.
    const page = framedPage({ scroll: 0, selected: 7 });

    page.switchTo(1024);

    expect(page.blockTop(7) + 150).toBe(VIEW);
  });

  it("does not hold the place when a drag of the width handles lets go", () => {
    // The drag moves the page under a still scroll, frame by frame; snapping
    // back to the place at the end would jump the page the author was
    // watching follow their pointer.
    const page = framedPage({ scroll: 450, dragged: true });

    const settled = page.drag(-140);

    // The control: the drag did settle on another width.
    expect(settled).not.toBe(1280);
    expect(page.scroll()).toBe(450);
  });

  it("passes over a block the render skips, though it answers a rectangle", () => {
    // b5, the first block starting in view, is inside a closed disclosure.
    const page = framedPage({
      scroll: 450,
      layout: { ...NARROWER_IS_TALLER, skipped: [5] },
    });
    expect(page.blockTop(6)).toBe(150);

    page.switchTo(1024);

    // Holding b5 would put b6 at 200; the first block drawn, b6, is held.
    expect(page.blockTop(6)).toBe(150);
  });

  it("moves nothing when only the zoom changes", () => {
    // A panel opening refits the frame at the same width: the page is not
    // laid out again, so its scroll already shows the same part of it.
    const page = framedPage({ scroll: 450 });

    page.switchTo(1280, { kind: "fixed", scale: 0.75 });

    expect(page.scroll()).toBe(450);
  });
});
