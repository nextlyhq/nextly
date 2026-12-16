/**
 * Bring one block into view by its id.
 *
 * One answer for every way an author asks the editor to show a block: opening
 * the editor at a section from the entry screen, a Layers row, a search
 * result. Each of those would otherwise find the element and scroll it its own
 * way, and the copies drift — one animating for a reader who asked for less
 * motion, another finding a same-id node outside the canvas.
 *
 * ## It searches the root it is handed
 *
 * Never the global `document`. The entry screen's preview draws the same
 * document beside the editor, so the same ids exist twice on one screen, and a
 * canvas drawn inside a frame keeps its nodes in the frame's own document,
 * where a global search finds nothing. The caller says where the canvas is.
 *
 * ## The node is found the way the canvas finds it
 *
 * Through `nodeElement`, the canvas's own map from a node id to the element it
 * was drawn as. That answers for a placed component too: the instance the
 * editor holds draws no element of its own, and its definition's elements
 * carry minted ids with the instance named beside them. A second lookup here
 * would be a second answer to what a node id means in the DOM.
 *
 * ## A block just added is outlined for a moment
 *
 * `outline` marks the block (`JUST_ADDED_ATTRIBUTE`) for as long as
 * `JUST_ADDED_MS`, and the canvas's sheet draws the mark: a ring that fades,
 * or, where the reader asked for less motion, one that holds still and then
 * goes. Said on the block itself rather than drawn over it, so the ring moves
 * with the block while the canvas scrolls to it.
 *
 * @module reveal-node
 */
import { nodeElement } from "./canvas";
import { prefersReducedMotion } from "./reduced-motion";

/**
 * The attribute a block just added carries while it is outlined: `fade`, or
 * `still` where the reader asked for less motion.
 */
export const JUST_ADDED_ATTRIBUTE = "data-nx-just-added";

/** How long a block just added stays outlined, the fade included. */
export const JUST_ADDED_MS = 1200;

/**
 * The timer that ends each block's outline, so a second outline before the
 * first ends starts its time again rather than ending early.
 */
const outlineTimers = new WeakMap<Element, number>();

/** Outline `element` for a moment, as a block just added. */
function outlineBriefly(element: Element, still: boolean): void {
  const view = element.ownerDocument.defaultView;
  if (view === null) return;
  const running = outlineTimers.get(element);
  if (running !== undefined) view.clearTimeout(running);
  element.setAttribute(JUST_ADDED_ATTRIBUTE, still ? "still" : "fade");
  outlineTimers.set(
    element,
    view.setTimeout(() => {
      outlineTimers.delete(element);
      element.removeAttribute(JUST_ADDED_ATTRIBUTE);
    }, JUST_ADDED_MS)
  );
}

/**
 * Scroll the block `id` into view inside `root`.
 *
 * `nearest` on both axes, so a block already on screen does not move and one
 * off screen moves only as far as it must. Smooth, except where the reader
 * asked for less motion, where it jumps.
 *
 * @param root - the canvas: its root element, or the document of the frame it
 *   draws in
 * @param id - the block's id, as the document stores it
 * @param options - `instant` jumps rather than scrolling smoothly;
 *   `outline` outlines the block for a moment, as one just added
 * @returns whether the block was found; `false` scrolls nothing, which is what
 *   an address naming a block the page no longer has should do
 */
export function revealNode(
  root: Document | HTMLElement,
  id: string,
  {
    instant = false,
    outline = false,
  }: { readonly instant?: boolean; readonly outline?: boolean } = {}
): boolean {
  // A frame's document is searched from its root element, which holds all of
  // it; `nodeElement` compares ids rather than building a selector from them.
  const scope = "documentElement" in root ? root.documentElement : root;
  const element = nodeElement(scope, id);
  if (element === null) return false;
  const still = prefersReducedMotion(root);
  // Marked before the scroll, so the room the sheet keeps around a block
  // just added (its scroll margin) is kept by this scroll: the toolbar above
  // it and the edge of the canvas below do not cover it.
  if (outline) outlineBriefly(element, still);
  element.scrollIntoView({
    block: "nearest",
    inline: "nearest",
    // Instant where the caller is about to measure or focus at the block's
    // new place, which a smooth scroll would still be moving towards.
    behavior: instant || still ? "auto" : "smooth",
  });
  return true;
}
