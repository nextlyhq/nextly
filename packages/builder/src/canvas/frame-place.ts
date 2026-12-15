/**
 * The part of the page in view, kept while the frame changes width.
 *
 * Choosing another device lays the page out again at another width inside
 * the same frame. The frame's document keeps its scroll offset as a number,
 * and the content above that offset is now taller or shorter, so without help
 * the author would be looking at another part of the page. This keeps one
 * block, the ANCHOR, at the same distance from the top of the view on screen.
 *
 * ## The anchor
 *
 * The model is CSS Scroll Anchoring's (a block's start kept at the same
 * offset across a layout change, the deepest block that starts in view, a
 * scroller at its top left there), with the selected block as the one
 * candidate that comes before the search, as the spec's priority candidates
 * do. Browsers do not do this for us here: Safari has no scroll anchoring, and
 * where it exists it chooses by document order alone, not by the selection,
 * and knows nothing of the scale the frame is painted at.
 *
 * 1. The selected block, if any of it is in view.
 * 2. Else, a page scrolled to its top stays at its top.
 * 3. Else, the first block in page order whose top is in view. Page order
 *    reaches a section's own blocks before the section after it, so this is
 *    the deepest block starting in view.
 * 4. Else, the innermost block crossing the top of the view: one block taller
 *    than the view.
 *
 * A few more blocks starting in view are kept behind the anchor, so a block
 * the new width no longer draws (hidden on that device) hands over to the
 * next one rather than losing the place.
 *
 * ## Painted pixels
 *
 * The offset is kept as the author sees it, in the editor's pixels: the
 * frame's own offset times the scale it is painted at. Fitting paints Desktop
 * at, say, 91% and Tablet at 100%, and keeping the frame's own pixels would
 * move the anchor on screen by the difference.
 *
 * ## When
 *
 * Read before React changes the frame's width, in `getSnapshotBeforeUpdate`
 * (the page is still laid out at the old width then; React has no hook for
 * that moment), and put back in `componentDidUpdate`, before the browser
 * paints the new width. One more look in the next animation frame catches a
 * block that measures itself once laid out; it is the last.
 *
 * @module frame-place
 */

import * as React from "react";

import { SELECTED_ATTRIBUTE } from "./canvas-block-marks";
import { nodeElements } from "./rendered-nodes";

/** How many blocks starting in view are kept behind the anchor. */
const FALLBACKS = 4;

/** One block, and how far its top is from the top of the view on screen. */
interface Held {
  readonly element: Element;
  /** In the editor's pixels: the frame's own offset times its scale. */
  readonly offset: number;
}

/**
 * The place in view, as read at the old width: the blocks to keep in turn,
 * or a page at its top, which stays there.
 */
type FramePlace =
  | { readonly kind: "top" }
  | {
      readonly kind: "blocks";
      readonly held: readonly Held[];
      /** Whether the first block is the selected one, kept in view whole. */
      readonly selected: boolean;
    };

/** The frame document's scroller: its root element in standards mode. */
function scrollerOf(page: Document): Element {
  return page.scrollingElement ?? page.documentElement;
}

/** Whether an element is drawn at all: a block hidden on a device is not. */
function drawn(box: DOMRect): boolean {
  return box.width > 0 || box.height > 0;
}

/**
 * The selected block, where any of it is in view: the primary one where
 * several are selected, else the first in view.
 */
function selectedInView(
  root: HTMLElement,
  view: number
): { element: Element; box: DOMRect } | null {
  const marked = Array.from(root.querySelectorAll(`[${SELECTED_ATTRIBUTE}]`));
  marked.sort(
    (a, b) =>
      Number(b.getAttribute(SELECTED_ATTRIBUTE) === "primary") -
      Number(a.getAttribute(SELECTED_ATTRIBUTE) === "primary")
  );
  for (const element of marked) {
    const box = element.getBoundingClientRect();
    if (drawn(box) && box.bottom > 0 && box.top < view) return { element, box };
  }
  return null;
}

/**
 * The blocks in view, in page order: the first few whose top is in view, then
 * the innermost one crossing the top of the view, for a view no block starts
 * in. `skip` is a block already held.
 */
function blocksInView(
  root: HTMLElement,
  view: number,
  scale: number,
  skip: Element | undefined
): Held[] {
  const starting: Held[] = [];
  let crossing: Held | null = null;
  for (const element of nodeElements(root)) {
    if (starting.length > FALLBACKS) break;
    const box = element.getBoundingClientRect();
    if (element === skip || !drawn(box) || box.bottom <= 0) continue;
    if (box.top >= view) continue;
    const held = { element, offset: box.top * scale };
    // Later in page order is deeper, or later on the page: either way the
    // last one crossing the top is the closest to what the author reads.
    if (box.top < 0) crossing = held;
    else starting.push(held);
  }
  return crossing === null ? starting : [...starting, crossing];
}

/**
 * Read the place in view of the canvas mounted at `root`, inside its frame,
 * painted at `scale`. `null` where there is no block to hold.
 */
function readFramePlace(root: HTMLElement, scale: number): FramePlace | null {
  const page = root.ownerDocument;
  const view = page.documentElement.clientHeight;
  const selected = selectedInView(root, view);
  if (selected === null && scrollerOf(page).scrollTop <= 0) {
    return { kind: "top" };
  }
  const held = blocksInView(root, view, scale, selected?.element);
  if (selected !== null) {
    held.unshift({
      element: selected.element,
      offset: selected.box.top * scale,
    });
  }
  if (held.length === 0) return null;
  return { kind: "blocks", held, selected: selected !== null };
}

/**
 * Scroll the frame's document to `top`, at once.
 *
 * `instant` rather than a plain assignment: a site whose sheet says
 * `scroll-behavior: smooth` on its root would otherwise animate the move,
 * and the author would watch the page slide to where it already was.
 */
function scrollFrameTo(scroller: Element, top: number): void {
  if (typeof scroller.scrollTo === "function") {
    scroller.scrollTo({ top, behavior: "instant" });
  } else {
    scroller.scrollTop = top;
  }
}

/**
 * Put the place back at the new width, now painted at `scale`. Answers with
 * the block it held, or `null` where it held none (a page at its top, or no
 * block still drawn).
 */
function restoreFramePlace(
  root: HTMLElement,
  place: FramePlace,
  scale: number
): Held | null {
  if (place.kind === "top") return null;
  const page = root.ownerDocument;
  const scroller = scrollerOf(page);
  for (const [index, held] of place.held.entries()) {
    if (!held.element.isConnected) continue;
    const box = held.element.getBoundingClientRect();
    if (!drawn(box)) continue;
    const drift = box.top - held.offset / scale;
    if (drift !== 0) scrollFrameTo(scroller, scroller.scrollTop + drift);
    // The selected block stays in view whole where it can: near the page's
    // end the scroll stops short of the place, and the block may sit below.
    if (index === 0 && place.selected) keepInView(held.element);
    return held;
  }
  return null;
}

/** Bring a block back into the frame's view where it has left it. */
function keepInView(element: Element): void {
  const view = element.ownerDocument.documentElement.clientHeight;
  const box = element.getBoundingClientRect();
  if (box.bottom > 0 && box.top < view) return;
  element.scrollIntoView({ block: "nearest", behavior: "instant" });
}

/** What the keeper is given by the frame. */
export interface FramePlaceKeeperProps {
  /** Where the canvas is mounted in the frame, once it is. */
  readonly root: HTMLElement | null;
  /** The width the page is laid out at. A change is what this answers. */
  readonly width: number;
  /** The scale the frame is painted at. */
  readonly scale: number;
  /**
   * Set while the preview width's handles are dragged: the width changes
   * each frame then, and the place is not read per step.
   */
  readonly held: React.RefObject<boolean>;
}

/**
 * Keeps the part of the page in view while the frame's width changes.
 *
 * A class because only a class can read the page in the moment before React
 * changes it (`getSnapshotBeforeUpdate`). Rendered beside the frame, in the
 * same render that gives the frame its new width, so that moment is the one
 * before the width changes. Draws nothing.
 */
export class FramePlaceKeeper extends React.Component<FramePlaceKeeperProps> {
  /** The late look still to come, cancelled by the next change or unmount. */
  private pending: (() => void) | null = null;

  override getSnapshotBeforeUpdate(
    previous: FramePlaceKeeperProps
  ): FramePlace | null {
    const { root, width, held } = this.props;
    if (previous.width === width || held.current || root === null) return null;
    if (root !== previous.root) return null;
    this.cancelPending();
    return readFramePlace(root, previous.scale);
  }

  override componentDidUpdate(
    _previous: FramePlaceKeeperProps,
    _state: unknown,
    place: FramePlace | null
  ): void {
    const { root } = this.props;
    if (place === null || root === null) return;
    const kept = restoreFramePlace(root, place, this.props.scale);
    if (kept !== null) this.lookAgain(root, kept);
  }

  override componentWillUnmount(): void {
    this.cancelPending();
  }

  override render(): null {
    return null;
  }

  /**
   * One more look in the next frame, for a block that measures itself once
   * laid out at the new width. Only while the author has not scrolled since,
   * so it never fights a scroll of theirs.
   */
  private lookAgain(root: HTMLElement, kept: Held): void {
    const view = root.ownerDocument.defaultView;
    // A window that paints nothing has no frames to wait for.
    if (view === null || typeof view.requestAnimationFrame !== "function") {
      return;
    }
    const scroller = scrollerOf(root.ownerDocument);
    const left = scroller.scrollTop;
    const id = view.requestAnimationFrame(() => {
      this.pending = null;
      if (scroller.scrollTop !== left || !kept.element.isConnected) return;
      const drift =
        kept.element.getBoundingClientRect().top -
        kept.offset / this.props.scale;
      if (Math.abs(drift) > 1) {
        scrollFrameTo(scroller, scroller.scrollTop + drift);
      }
    });
    this.pending = () => {
      view.cancelAnimationFrame(id);
    };
  }

  private cancelPending(): void {
    this.pending?.();
    this.pending = null;
  }
}
