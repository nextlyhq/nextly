/**
 * The one place a frame's inset is READ from the DOM.
 *
 * `geometry.ts` deliberately takes plain numbers so the mapping can be
 * exercised without a browser. That leaves one question it cannot answer, and
 * it is the question every caller gets wrong: which measurements add up to the
 * offset between a frame's border box and its content viewport.
 *
 * Answering it in prose did not work. The contract was documented as
 * `clientLeft`/`clientTop`, three call sites followed that recipe, and all
 * three were wrong by the padding — because an iframe's nested viewport begins
 * at the CONTENT box, so padding displaces it exactly as a border does. A
 * recipe a caller applies is a recipe a caller can misapply; a function they
 * call is not.
 *
 * Kept in its own module rather than folded into `geometry.ts` so that the
 * arithmetic stays testable without a DOM. This is the edge; that is the pure
 * part.
 *
 * Every rectangle read stays in this file. What is worked out from those reads
 * without reading again sits beside it: the arithmetic of an element's own
 * transform in `geometry-transform.ts`, and the comparisons that decide whether
 * a clipping ancestor cuts a block in `geometry-clip.ts`.
 *
 * @module geometry-dom
 */

import {
  frameContentOrigin,
  pointToCanvas,
  pointToHost,
  rectToHost,
  type FrameGeometry,
  type FrameInset,
  type Point,
  type Rect,
  type Scale,
} from "../geometry";
import { CANVAS_WELL } from "../shell-state";

import type { CornerRadii } from "./border-radii";
import { SQUARE_CORNERS, usedCornerRadii } from "./border-radii";
import { isHTMLElement, isIFrame } from "./dom-kind";
import {
  anyAncestorCuts,
  type AncestorClipContext,
  clipEdges,
  cornerCut,
  narrowTo,
  overflowApplies,
  rectCut,
} from "./geometry-clip";
import {
  AXIS_ALIGNED_TOLERANCE,
  edgesMovedBy,
  NO_EDGE_MOVED,
  type RenderedScale,
  transformOriginOf,
} from "./geometry-transform";

// The transform arithmetic and the clip comparisons live in modules of their
// own; their public names are still exported from here.
export { overflowApplies } from "./geometry-clip";
export type { RenderedScale } from "./geometry-transform";
// Kept so the module's exported names stay the same, though nothing imports it.
// fallow-ignore-next-line unused-type
export type { MovedEdges } from "./geometry-transform";

/**
 * How far a frame's content viewport sits inside its border box.
 *
 * Border plus padding, in the frame's own untransformed CSS pixels — which is
 * what {@link FrameInset} means and what `frameContentOrigin` scales.
 *
 * `clientLeft`/`clientTop` report the border alone. Padding comes from the
 * computed style because there is no element property that carries it, and a
 * non-pixel value (a percentage, `auto`) resolves to pixels there too.
 */
export function frameInsetOf(frame: HTMLIFrameElement): FrameInset {
  const style = frame.ownerDocument.defaultView?.getComputedStyle(frame);
  // A frame detached from its document has no view and therefore no computed
  // padding. Its border is still readable, so report what is knowable rather
  // than guessing a padding that would silently displace every mapped point.
  const paddingLeft = style === undefined ? 0 : parseFloat(style.paddingLeft);
  const paddingTop = style === undefined ? 0 : parseFloat(style.paddingTop);
  return {
    left: frame.clientLeft + (Number.isFinite(paddingLeft) ? paddingLeft : 0),
    top: frame.clientTop + (Number.isFinite(paddingTop) ? paddingTop : 0),
  };
}

/**
 * How much smaller the canvas is PAINTED than it is laid out, per axis.
 *
 * The editor scales the canvas so a tier wider than the region can still be
 * edited, and a transform is paint-time: the root stays its requested width to
 * layout — which is what keeps the container queries resolving at the tier the
 * author asked for — while `getBoundingClientRect` answers in painted pixels.
 * A distance taken from client rectangles is therefore in a different unit from
 * the content coordinates the chrome is placed in, and the two agree only at
 * 100%. That is the shape this module's own header warns about: an error of
 * `(1 - scale)` times the distance, exactly zero while nothing is scaled and
 * growing as the canvas zooms out, so every test at default scale passes.
 *
 * Measured from the ROOT rather than read from its `transform`, because the
 * scale may be applied by an ancestor the canvas does not own and a declaration
 * read off one element cannot see that. The ratio is true wherever it came
 * from.
 *
 * `1` when nothing has been laid out — jsdom, or a root not yet in the
 * document — which is the identity the callers below already assume, so an
 * unmeasurable canvas behaves exactly as it did before there was a scale.
 */
function paintedScale(root: HTMLElement, painted: DOMRect): Scale {
  const width = root.offsetWidth;
  const height = root.offsetHeight;
  return {
    x: width > 0 && painted.width > 0 ? painted.width / width : 1,
    y: height > 0 && painted.height > 0 ? painted.height / height : 1,
  };
}

/**
 * A point in the host page's client coordinates, in the frame's own.
 *
 * A pointer moving over the editor's panels is reported in the HOST's client
 * coordinates, while every rectangle of the canvas is read inside the frame,
 * relative to the frame's viewport. A drag begun on a palette row hears both,
 * and the host's points have to be carried into the frame before they are
 * compared with anything there.
 *
 * Composed from the one mapping rather than restated: the frame's border box
 * and its painted scale are read here, where reads are allowed, and the
 * arithmetic is {@link frameContentOrigin} and {@link pointToCanvas}. The scale
 * is measured from the frame for the reason {@link paintedScale} gives — it may
 * be applied by an ancestor no declaration on the frame records.
 */
export function hostPointInFrame(
  frame: HTMLIFrameElement,
  point: Point
): Point {
  return pointToCanvas(point, frameGeometryOf(frame));
}

/**
 * Where a frame's content viewport sits in the host and how it is scaled, read
 * once for the two directions of the mapping.
 */
function frameGeometryOf(frame: HTMLIFrameElement): FrameGeometry {
  const box = frame.getBoundingClientRect();
  const scale = framePaintedScale(frame);
  const origin = frameContentOrigin(
    { x: box.left, y: box.top },
    frameInsetOf(frame),
    scale
  );
  return { origin, scale };
}

/**
 * A point in a frame's client coordinates, in the host page's.
 *
 * The inverse of {@link hostPointInFrame}, built from the same reads and the
 * same mapping run forwards: a context menu opened by a press inside the frame
 * is reported in the frame's coordinates and drawn by the host.
 */
export function framePointInHost(
  frame: HTMLIFrameElement,
  point: Point
): Point {
  return pointToHost(point, frameGeometryOf(frame));
}

/**
 * The part of a frame's page on screen, in the frame's own CSS pixels.
 *
 * The root element's client box, which is the viewport WITHOUT its scrollbars:
 * a frame whose page is taller than it shows a scrollbar inside, and chrome
 * clipped to the frame's whole width would be drawn over that scrollbar.
 * `null` while the frame holds no readable document.
 */
export function frameViewportOf(
  frame: HTMLIFrameElement
): { readonly width: number; readonly height: number } | null {
  const element = frame.contentDocument?.documentElement;
  if (element === undefined) return null;
  return { width: element.clientWidth, height: element.clientHeight };
}

/**
 * Where a canvas root's top-left corner is, in its frame's VIEWPORT.
 *
 * Read from the root's own client rectangle inside the frame, which already
 * moves with the frame's scroll: a page scrolled 200px down puts its root at
 * `y: -200`. Chrome drawn over the frame is offset by this, once, rather than
 * adding the frame's scroll a second time.
 */
export function rootInFrameViewport(root: HTMLElement): Point {
  const box = root.getBoundingClientRect();
  return { x: box.left, y: box.top };
}

/**
 * Where an element of a frame's page is, in that frame's VIEWPORT: its client
 * rectangle inside the frame, which moves with the frame's scroll, as the
 * canvas root's corner does above. Chrome drawn over the frame scales it by
 * the frame's painted scale.
 */
export function boxInFrameViewport(element: Element): Rect {
  const box = element.getBoundingClientRect();
  return { x: box.left, y: box.top, width: box.width, height: box.height };
}

/**
 * Where editor chrome is drawn, and how it maps the canvas's coordinates.
 *
 * Chrome is drawn in one of two places. Over a canvas sharing the editor's
 * document it sits INSIDE the canvas root, and the root's own content
 * coordinates are its coordinates. Over a canvas in a frame it sits in the
 * editor's document, in the layer `CanvasFrame` draws over the frame, whose
 * content box is laid over the root and moved with the frame's scroll — so a
 * rectangle in the root's coordinates only has to be scaled by the frame's
 * painted scale to land on what it describes, and the chrome itself is drawn
 * at its own size rather than scaled with the page.
 */
export interface OverlaySpace {
  /** The canvas root the chrome describes. */
  readonly root: HTMLElement;
  /** The frame the root is in, or `null` when it shares the chrome's document. */
  readonly frame: HTMLIFrameElement | null;
  /** How much larger the chrome's coordinates are than the root's. */
  readonly scale: number;
  /** A rectangle in the root's content coordinates, in the chrome's. */
  readonly place: (rect: Rect) => Rect;
  /** A chrome element's own size, in the chrome's coordinates. */
  readonly sizeOf: (element: HTMLElement) => {
    readonly width: number;
    readonly height: number;
  };
  /**
   * A client point of an event delivered to the CHROME's document, in the
   * canvas document's client coordinates, where its rectangles are read.
   */
  readonly pointInCanvas: (point: Point) => Point;
}

/**
 * The attribute marking the layer `CanvasFrame` draws chrome in.
 *
 * Here rather than beside the component because this module is what looks for
 * it, and the component imports it from here.
 */
export const CANVAS_LAYER_ATTRIBUTE = "data-nx-canvas-layer";

/**
 * How far past the frame's viewport the layer draws, on every side, in the
 * chrome's pixels: across the well round the page (`CANVAS_WELL`), which is
 * as wide as a selection ring stands outside its block, so the ring of a block
 * flush with the page's edge is drawn in the well rather than cut off.
 */
export const CHROME_BLEED: number = CANVAS_WELL;

/** The attribute marking the box holding a canvas frame and its layer. */
export const CANVAS_FRAME_BOX_ATTRIBUTE = "data-nx-canvas-frame-box";

/**
 * The coordinate space a piece of chrome is drawn in, found from the chrome's
 * own element, or `null` when it is over no canvas.
 *
 * Found from the element rather than handed in, as the canvas root always was:
 * the chrome does not exist until after its first render, and a space passed
 * from elsewhere could describe a canvas the chrome is not drawn over.
 */
export function overlaySpaceOf(
  element: Element,
  rootClass: string
): OverlaySpace | null {
  const own = canvasRootFrom(element, rootClass);
  if (own !== null) {
    return {
      root: own,
      frame: null,
      scale: 1,
      place: rect => rect,
      sizeOf: chrome => {
        const box = canvasContentRect(chrome, own);
        return { width: box.width, height: box.height };
      },
      pointInCanvas: point => point,
    };
  }
  const frame = layerFrameOf(element);
  const root = frame?.contentDocument?.querySelector(`.${rootClass}`);
  if (frame === null || !isHTMLElement(root)) return null;
  if (root.ownerDocument.defaultView === null) return null;
  // Measured when first read, then kept for this space. Reading the frame's
  // box lays the editor out, and many callers want only the root: a check run
  // on every render that the layer is still over the same canvas laid the page
  // out each time, between React's commit and the paint.
  let measured: number | undefined;
  const scaleNow = (): number => (measured ??= framePaintedScale(frame));
  return {
    root,
    frame,
    get scale(): number {
      return scaleNow();
    },
    // The layer's content box is laid over the root, so the root's origin is
    // the chrome's: only the scale is left to apply.
    place: rect =>
      rectToHost(rect, { origin: { x: 0, y: 0 }, scale: scaleNow() }),
    // The chrome is not scaled, so its layout size is its size on screen.
    sizeOf: chrome => ({
      width: chrome.offsetWidth,
      height: chrome.offsetHeight,
    }),
    pointInCanvas: point => hostPointInFrame(frame, point),
  };
}

/**
 * The frame whose layer an element is drawn in, or `null` when it is in none.
 *
 * The layer and the frame are children of one box, so the box names both and
 * neither has to carry a reference to the other.
 */
function layerFrameOf(element: Element): HTMLIFrameElement | null {
  const layer = element.closest(`[${CANVAS_LAYER_ATTRIBUTE}]`);
  const box = layer?.closest(`[${CANVAS_FRAME_BOX_ATTRIBUTE}]`);
  if (box === null || box === undefined) return null;
  for (const child of Array.from(box.children)) {
    if (isIFrame(child)) return child;
  }
  return null;
}

/**
 * How many of the host's painted pixels one of a frame's pixels covers.
 *
 * `0.25` for a frame Fit has painted at a quarter of its layout size. A
 * distance read inside the frame is multiplied by it to become a distance the
 * author's hand moved, which is what every drag threshold is about.
 */
export function framePaintedScale(frame: HTMLIFrameElement): number {
  return paintedScale(frame, frame.getBoundingClientRect()).x;
}

/**
 * A rectangle in the canvas's own CONTENT coordinates.
 *
 * The space the editor's chrome is drawn in: the origin is the canvas root's
 * top-left, and scrolling the root does not move it. `getBoundingClientRect`
 * answers in VIEWPORT coordinates, which move with every scroll and with the
 * page's own layout — so a rectangle stored raw is only correct until something
 * scrolls, and the symptom is an overlay that drifts rather than one that is
 * plainly wrong.
 *
 * Adding the root's scroll is what makes the result stable, and it is also what
 * makes it the same space an absolutely positioned child of the root resolves
 * against: such a child is placed relative to the padding box with scroll
 * included. So a rectangle measured here can be handed straight to `style.top`
 * and lands on what was measured.
 */
export function canvasContentRect(element: Element, root: HTMLElement): Rect {
  return clientRectInCanvas(element.getBoundingClientRect(), root);
}

/**
 * The words a selection covers inside `element`, in the canvas's content
 * coordinates: the selection's own box when it is in the element and covers
 * anything, and the element's box otherwise. What a bar drawn over selected
 * words is placed against.
 */
export function selectedWordsRect(element: Element, root: HTMLElement): Rect {
  const selection = element.ownerDocument.getSelection();
  if (selection !== null && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    if (element.contains(range.commonAncestorContainer)) {
      const box = range.getBoundingClientRect();
      if (box.width > 0 || box.height > 0) return clientRectInCanvas(box, root);
    }
  }
  return canvasContentRect(element, root);
}

/**
 * A rectangle in CLIENT coordinates, in the canvas's content coordinates.
 *
 * The conversion {@link canvasContentRect} applies to an element's own box,
 * for a rectangle that is not one element's: the visible part of a viewport,
 * or the words a selection covers ({@link selectedWordsRect}).
 */
function clientRectInCanvas(box: Rect, root: HTMLElement): Rect {
  const rootBox = root.getBoundingClientRect();
  const scale = paintedScale(root, rootBox);
  return {
    // The SCROLL is added after the division, not inside it. A scroll offset is
    // already in content pixels — it counts the element's own laid-out content,
    // which a transform never touches — so dividing it would shrink a real
    // offset by the zoom and drift the whole overlay as the page is scrolled.
    x: (box.x - rootBox.x) / scale.x + root.scrollLeft,
    y: (box.y - rootBox.y) / scale.y + root.scrollTop,
    width: box.width / scale.x,
    height: box.height / scale.y,
  };
}

/**
 * One pointer position, in the two canvas spaces a drag reads it in.
 *
 * Both are taken from a SINGLE measurement of the root, and that is the whole
 * reason they arrive together. They are the same offset expressed twice — the
 * painted one IS the numerator the content one divides — so a caller that
 * measured the root once for each would be free to answer the same move from
 * two rectangles, and a drag would compare its pointer against rectangles the
 * hysteresis had already stopped agreeing with.
 */
export interface CanvasPointerPoints {
  /**
   * The point in the canvas's own content coordinates.
   *
   * The exact counterpart of {@link canvasContentRect} rather than a second
   * mapping written to match: a pointer event arrives in viewport coordinates
   * and has to be compared against rectangles measured there, and the two
   * disagreeing by a scroll offset is the fault this pairing exists to prevent.
   */
  readonly content: Point;
  /**
   * The point relative to the canvas's PAINTED top-left corner.
   *
   * A third space, and it exists because the other two each lose one of the two
   * things a drag's hysteresis has to see.
   *
   * CLIENT coordinates are hand-scale — 8px of them is 8px of real movement,
   * whatever the canvas is painted at — but they do not move when the page
   * scrolls under a stationary pointer, which is exactly what autoscroll does.
   * Measured there, a rival target's distance from its anchor stays zero
   * however far the page travels, so the committed target never advances and
   * the indicator stays on a position that has scrolled off screen.
   *
   * CANVAS CONTENT coordinates move with the scroll but are divided by the
   * canvas scale, so the same threshold asks for less hand movement the further
   * the canvas is zoomed out.
   *
   * This one moves with the scroll — the root's own painted rectangle travels —
   * and is not divided, so a threshold in it stays a threshold about the hand.
   * It is NOT interchangeable with {@link canvasContentRect}: nothing may be
   * drawn from it, because it does not survive a scroll.
   */
  readonly painted: Point;
}

/**
 * Map a viewport point into the canvas, in both spaces, from one rect read.
 *
 * `getBoundingClientRect` is the expensive part — it forces the layout the
 * browser was hoping to defer — so a pointer handler that wants both spaces
 * asks once here rather than calling two mappings that each measure.
 *
 * The pair describes the root as it was AT THE MOMENT OF THE READ, and it stops
 * being true the next time anything moves the canvas. Callers that scroll,
 * resize or restyle between using the two halves must measure again.
 */
export function canvasPointerPoints(
  clientX: number,
  clientY: number,
  root: HTMLElement,
  handScale = 1
): CanvasPointerPoints {
  const rootBox = root.getBoundingClientRect();
  const scale = paintedScale(root, rootBox);
  const offset = { x: clientX - rootBox.x, y: clientY - rootBox.y };
  // `handScale` carries the offset into the host's painted pixels when the
  // canvas is in a frame the host paints scaled: the root's own rectangle is
  // read inside the frame, where that scale does not show.
  const painted = { x: offset.x * handScale, y: offset.y * handScale };
  return {
    painted,
    // DERIVED from the painted offset rather than subtracting the root a second
    // time: the two spaces differ only by the canvas scale and the root's
    // scroll, so written apart they would be two subtractions to keep in step.
    //
    // The SCROLL is added after the division, exactly as in canvasContentRect.
    // A scroll offset is already in content pixels — it counts the root's own
    // laid-out content, which a transform never touches — so dividing it would
    // shrink a real offset by the zoom.
    content: {
      x: offset.x / scale.x + root.scrollLeft,
      y: offset.y / scale.y + root.scrollTop,
    },
  };
}

/**
 * A viewport point in the canvas's own content coordinates.
 *
 * For the callers that need only that space, and a projection of
 * {@link canvasPointerPoints} rather than a mapping of its own — a second
 * subtraction here would be free to disagree with the one a drag reads.
 * The discarded half costs nothing: the root is measured once either way.
 */
export function canvasContentPoint(
  clientX: number,
  clientY: number,
  root: HTMLElement
): Point {
  return canvasPointerPoints(clientX, clientY, root).content;
}

/**
 * Whether an element is positioned against the VIEWPORT rather than against the
 * page {@link canvasContentRect} measures in.
 *
 * `position` is a catalog keyword — `blocks-engine`'s style catalog offers
 * `static`, `relative`, `absolute`, `fixed` and `sticky` — so taking a block
 * out of the canvas's content coordinates is something an author can store.
 * `fixed` and `sticky` are the two values that do it: both hold the element
 * still against a viewport or a scrollport while the content around it travels,
 * so a rectangle read here describes where the element was at the instant of
 * the read and stops describing it on the very next scroll.
 *
 * Nothing corrects that drift, which is what makes it a refusal rather than a
 * staleness to re-measure away. The canvas root does not scroll — the shell
 * scrolls a section ABOVE it — and a scroll event does not bubble, so the
 * capture-phase listener `canvas-geometry-watch.ts` installs on the root
 * reaches a scroller nested INSIDE the canvas and nothing outside it.
 *
 * Asked of the ELEMENT rather than of a computed string handed in, so every
 * overlay drawn in this space asks one question and gets one answer. A caller
 * given the string would decide for itself which property carries it and in
 * which realm to read it, which is two more chances to answer differently about
 * the same element.
 *
 * The element's own view rather than the ambient `window`, for the reason
 * {@link canvasRootFrom} gives: a canvas portalled into a same-origin iframe is
 * styled by that document, and reading through this one would answer about
 * rules that do not apply to it. An element with no view at all is reported as
 * NOT viewport-positioned — nothing has positioned it, because nothing has laid
 * it out, and the callers that reach this already decline an element with no
 * box for their own reasons.
 *
 * The two values are NAMED rather than reached by excluding the ones that stay
 * in this space, and that direction is load-bearing. An element no rule
 * positions computes to `static` in a browser and to the EMPTY STRING under
 * jsdom, so an allow-list of the values that are in the space would refuse both
 * — every ordinary block, in the runtime the tests run in. Anything this does
 * not recognise is therefore accepted, `static`, `relative` and `absolute`
 * included.
 */
/**
 * How one element's border box responds to a temporary style, in viewport
 * coordinates.
 *
 * Here rather than beside its caller because this module is the ONE door a
 * rectangle enters this package through, and `geometry-ownership.test.ts`
 * enforces it: a second reader is correct about its own question and disagrees
 * with this one about the shared one. The caller supplies the change and its
 * exact undo; this reads either side of it and hands back both boxes.
 *
 * SYNCHRONOUS throughout, which is what makes it safe against a rendered node.
 * The write, both reads and the undo happen in one task, so no frame is painted
 * with the change applied and no `ResizeObserver` is delivered a size that
 * differs from the one it last reported.
 *
 * @param element - the element to measure
 * @param apply - makes the temporary change
 * @param undo - puts the element back exactly as it was
 * @returns its border box before and after the change
 */
export function boxAcross(
  element: Element,
  apply: () => void,
  undo: () => void
): { readonly before: DOMRect; readonly after: DOMRect } {
  const before = element.getBoundingClientRect();
  apply();
  const after = element.getBoundingClientRect();
  undo();
  return { before, after };
}

/**
 * How much smaller than its own layout the canvas root is PAINTED.
 *
 * The factor that sits between the two units this package mixes: a computed
 * length is unscaled CSS pixels, and anything from `getBoundingClientRect` has
 * already been through the canvas's transform. `renderedScale` deliberately
 * stops BELOW the root — the overlay is a child of the root and is drawn
 * through that transform already — so any comparison whose two readings sit on
 * opposite sides of it has to compose this back in.
 *
 * Asked by node kind, as {@link canvasRootFrom} does. A canvas portalled into
 * a same-origin iframe has a root built by that document's constructor, so the
 * ambient `HTMLElement` is a different function object and a plain
 * `instanceof` is false for an ordinary div — which would substitute an
 * identity scale on a canvas that really is scaled, the very case this exists
 * for.
 *
 * Identity for a root this cannot measure. `offsetWidth` is an HTML property,
 * so a genuinely foreign root — an SVG element, or one with no window at all —
 * cannot be asked how much smaller it is painted, and answering 1 leaves the
 * arithmetic as it was before there was a canvas scale.
 */
export function canvasPaintedScale(root: Element): Scale {
  // A root with no window has never been laid out, and has no scale to read.
  return root.ownerDocument.defaultView !== null && isHTMLElement(root)
    ? paintedScale(root, root.getBoundingClientRect())
    : { x: 1, y: 1 };
}

export function viewportPositioned(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  if (view === null) return false;
  const position = view.getComputedStyle(element).position;
  return position === "fixed" || position === "sticky";
}

/**
 * The nearest ancestor that actually scrolls, or `null` when nothing does.
 *
 * The canvas root is NOT it. That element carries the drag handlers and sizes
 * itself to its content — `overflow: visible` — so assigning `scrollTop` on it
 * is silently ignored, and an autoscroll written against it does nothing on a
 * page long enough to need one. The scrolling is done by an ancestor the shell
 * owns, which is where the visible window's edges live too.
 *
 * Matched on the COMPUTED overflow rather than on whether the element currently
 * overflows. A container is the scroller because of how it is styled, not
 * because of how much happens to be in it right now — testing the current
 * amount would answer "no" for an empty canvas and change its mind once a block
 * was added, which is a different element for the same drag.
 *
 * Starts at the root's parent: the root is excluded by definition, since it is
 * the thing being scrolled WITHIN.
 */
function scrollableAncestor(root: HTMLElement): HTMLElement | null {
  let element = root.parentElement;
  while (element !== null) {
    const overflowY = getComputedStyle(element).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return element;
    element = element.parentElement;
  }
  return null;
}

/**
 * The container's top and bottom edges, in CLIENT coordinates.
 *
 * Client rather than content, because the only caller compares them against a
 * pointer's client position to decide whether it is resting near an edge. That
 * question is about where the container sits on SCREEN, and converting either
 * side into content space would answer a different one — a container scrolled
 * halfway down its content has the same edges on screen as one scrolled to the
 * top.
 *
 * Here rather than at the caller because this module is the one place allowed to
 * read layout from the DOM, and a guard enforces it. The rule is worth the
 * indirection: every reflow-forcing read being in one file is what makes the
 * cost of one findable.
 */
export function containerEdges(root: Element): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  const visible = visibleClientRect(root);
  // The sides as well, for a caller placing something just outside the
  // container on screen, such as a note drawn beside a panel rather than on it.
  return {
    top: visible.y,
    bottom: visible.y + visible.height,
    left: visible.x,
    right: visible.x + visible.width,
  };
}

/**
 * The part of a scroller on screen, in CLIENT coordinates.
 *
 * A document's scrolling element is scrolled by the VIEWPORT, so what is on
 * screen is the viewport: from `0` to the window's inner size. Its own
 * rectangle is the whole document, which starts above the viewport once it
 * has scrolled and ends far below it, so an edge band or a clamp measured
 * against that never holds the pointer or the message at all.
 */
function visibleClientRect(scroller: Element): Rect {
  /*
   * The CLIENT box where the scroller has one: a classic scrollbar takes its
   * width out of what the scroller shows, and chrome kept to the border box
   * would sit under it. `clientWidth` is 0 for a scroller with no layout box,
   * where there is no scrollbar to leave out either, so the outer size stands.
   */
  const inner = (outer: number, client: number): number =>
    client > 0 ? Math.min(outer, client) : outer;
  const view = scroller.ownerDocument.defaultView;
  if (view !== null && scroller === scroller.ownerDocument.scrollingElement) {
    return {
      x: 0,
      y: 0,
      width: inner(view.innerWidth, scroller.clientWidth),
      height: inner(view.innerHeight, scroller.clientHeight),
    };
  }
  const box = scroller.getBoundingClientRect();
  /*
   * The client box is in layout pixels and the border box is painted, so a
   * scroller drawn under a transform has the two in different units: the
   * client box is scaled by the scroller's painted scale before the two are
   * compared. `clientLeft` and `clientTop` are the border, and a scrollbar on
   * the left in a right-to-left scroller.
   */
  const scaleX =
    isHTMLElement(scroller) && scroller.offsetWidth > 0
      ? box.width / scroller.offsetWidth
      : 1;
  const scaleY =
    isHTMLElement(scroller) && scroller.offsetHeight > 0
      ? (box.bottom - box.top) / scroller.offsetHeight
      : 1;
  const laidOut = scroller.clientWidth > 0;
  return {
    x: box.left + (laidOut ? scroller.clientLeft * scaleX : 0),
    y: box.top + (scroller.clientHeight > 0 ? scroller.clientTop * scaleY : 0),
    width: inner(box.width, scroller.clientWidth * scaleX),
    height: inner(box.bottom - box.top, scroller.clientHeight * scaleY),
  };
}

/**
 * The part of a scroller on screen, in the canvas's content coordinates.
 *
 * What chrome drawn in the canvas has to stay inside to be seen. Read through
 * the same {@link visibleClientRect} the drag's edges are, so a scroller that
 * is a frame's viewport is clamped to the viewport here as well.
 */
export function visibleBandOf(scroller: Element, root: HTMLElement): Rect {
  return clientRectInCanvas(visibleClientRect(scroller), root);
}

/**
 * The element that scrolls the canvas, or `null` when nothing does.
 *
 * In the editor's own document that is an ancestor the shell styles to
 * scroll, which {@link scrollableAncestor} finds. In a frame of its own the
 * canvas is scrolled by the frame's viewport instead, whose element is the
 * frame document's `scrollingElement`: nothing above the root inside the frame
 * is styled to scroll, so the walk would find nothing and a drag held at the
 * frame's edge would never scroll it.
 *
 * `framed` comes from whoever knows the canvas is in the editor's frame, rather
 * than from asking whether the root's window is one: an editor that is itself
 * embedded in another page's frame is in a frame too, and its canvas is still
 * scrolled by the shell.
 */
export function canvasScroller(
  root: HTMLElement,
  framed: boolean
): Element | null {
  // `?? null` because a document with no scrolling element reports
  // `undefined` in some runtimes, which is the same "nothing scrolls".
  return framed
    ? (root.ownerDocument.scrollingElement ?? null)
    : scrollableAncestor(root);
}

/**
 * What of a canvas is on screen, in the chrome's coordinates: the part of the
 * page its scroller shows, where the canvas cuts off anything drawn past it;
 * the whole page where nothing scrolls it. The marks and the block toolbar
 * keep to it, so a tag or a bar is never drawn where the canvas cuts it off.
 */
export function onScreenOf(space: OverlaySpace): Rect {
  return space.place(onScreenBandOf(space.root, space.frame));
}

/**
 * What of a canvas is on screen, in the canvas's own content coordinates:
 * {@link onScreenOf} before it is placed in the chrome's, for chrome drawn
 * inside the canvas, such as a Layout region's lock, which is positioned in
 * the page's own pixels.
 */
export function onScreenBandOf(
  root: HTMLElement,
  frame: HTMLIFrameElement | null
): Rect {
  const scroller = canvasScroller(root, frame !== null);
  const band =
    scroller === null
      ? canvasContentRect(root, root)
      : visibleBandOf(scroller, root);
  // A frame zoomed past the region around it is clipped and scrolled by the
  // host's scroller as well, so what is on screen is the part both show.
  const host = frame === null ? null : hostScrollerBandOf(frame, root);
  return host === null ? band : intersectionOf(band, host);
}

/** The part two rectangles share; empty, at the first's corner, if none. */
function intersectionOf(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right < x || bottom < y
    ? { x: a.x, y: a.y, width: 0, height: 0 }
    : { x, y, width: right - x, height: bottom - y };
}

/**
 * The part of a frame the host's scroller shows, in the canvas's content
 * coordinates, or `null` when no host scroller holds the frame.
 *
 * The shell scrolls a frame zoomed past the region it sits in, from the
 * host's document, where nothing in the frame hears it: its visible box is
 * read in the host, carried into the frame through the one mapping
 * (`hostPointInFrame`), and into the canvas's coordinates from there.
 */
export function hostScrollerBandOf(
  frame: HTMLIFrameElement,
  root: HTMLElement
): Rect | null {
  const host = scrollableAncestor(frame);
  if (host === null) return null;
  const visible = visibleClientRect(host);
  const start = hostPointInFrame(frame, { x: visible.x, y: visible.y });
  const end = hostPointInFrame(frame, {
    x: visible.x + visible.width,
    y: visible.y + visible.height,
  });
  return clientRectInCanvas(
    { x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y },
    root
  );
}

/**
 * Every scroller whose scroll or size moves what of the canvas is on screen:
 * the canvas's own, and the host's around a frame. The same two
 * {@link onScreenOf} reads, so the band chrome keeps to and what it listens to
 * are one set.
 */
export function screenScrollers(
  root: HTMLElement,
  frame: HTMLIFrameElement | null
): Element[] {
  const scrollers: Element[] = [];
  const own = canvasScroller(root, frame !== null);
  if (own !== null) scrollers.push(own);
  const host = frame === null ? null : scrollableAncestor(frame);
  if (host !== null) scrollers.push(host);
  return scrollers;
}

/**
 * Where a scroller's `scroll` events are dispatched.
 *
 * At the element for an ordinary scroller, and at its DOCUMENT for a
 * document's scrolling element: a viewport's scroll is reported on the
 * document, never on `<html>`, so a listener on the element would hear
 * nothing however far the page scrolled.
 */
export function scrollEventTarget(scroller: Element): EventTarget {
  return scroller === scroller.ownerDocument.scrollingElement
    ? scroller.ownerDocument
    : scroller;
}

/**
 * How many layout boxes an element generates.
 *
 * `display: none` and `display: contents` are both catalog values, and an
 * element carrying either can still be SELECTED — the Layers panel addresses
 * nodes by id and does not require them to be visible. Neither generates a box,
 * so every rectangle read from one is the zero rectangle, while its computed
 * margin and padding stay whatever the author set. Chrome positioned from that
 * pair lands at the canvas origin describing spacing that is nowhere on screen.
 *
 * ZERO means the element generates no box: `display: none` and
 * `display: contents` both reach it. `getClientRects` is the direct question
 * rather than a proxy, because a zero-SIZED rectangle is also what a genuinely
 * empty block reports and `core/spacer` legitimately has one — an element that
 * generates no box returns no rectangles at all.
 *
 * MORE THAN ONE means an inline box fragmented across lines. Its padding and
 * margins belong to the individual fragments while `getBoundingClientRect`
 * reports their union, so a band drawn from that union runs through the
 * whitespace between lines and puts the start and end padding on the union's
 * edges rather than on the first and last fragment.
 *
 * Here because this module is the one place allowed to read a rectangle from the
 * DOM, and a sibling guard enforces it by name.
 */
export function layoutFragments(element: Element): number {
  return element.getClientRects().length;
}

/**
 * The nearest ancestor that lays an element out, past boxless wrappers.
 *
 * A `display: contents` element generates no box, so it neither sizes what it
 * holds nor places it: its children are laid out by the first ancestor that
 * draws one. That box is what a size is measured against and what a child's
 * self-alignment resolves against. `null` past the document's root.
 */
export function layoutParentOf(element: Element | null): Element | null {
  const view = element?.ownerDocument.defaultView ?? null;
  if (view === null) return null;
  for (
    let node = element?.parentElement ?? null;
    node !== null;
    node = node.parentElement
  ) {
    if (view.getComputedStyle(node).display !== "contents") return node;
  }
  return null;
}

/**
 * The elements that draw an element's boxes: itself when it generates one, its
 * children's drawing when it is `display: contents` (which generates no box of
 * its own and leaves its children on the page), nothing when it is hidden or
 * skipped. What a rectangle for the element is read from.
 *
 * `display: contents` is asked FIRST. A browser's `checkVisibility()` answers
 * false for an element with no box, and `contents` generates none, so asking
 * {@link renderSkips} first would drop a section whose children are all on the
 * page. A child under a skipped ancestor still answers for itself.
 */
export function drawnBoxes(element: Element): Element[] {
  const view = element.ownerDocument.defaultView;
  if (view?.getComputedStyle(element).display === "contents") {
    return Array.from(element.children).flatMap(drawnBoxes);
  }
  if (renderSkips(element)) return [];
  return layoutFragments(element) > 0 ? [element] : [];
}

/**
 * Whether the render SKIPS this element, so a rectangle read from it describes
 * nothing that is on the page.
 *
 * `getBoundingClientRect` and `getClientRects` answer for a skipped element as
 * readily as for a drawn one, and what they answer is not always the zero
 * rectangle {@link layoutFragments} refuses on. A closed `<details>` is the
 * case that makes the difference visible: an engine that removes the contents
 * from the rendering reports NO fragments for a descendant, while one that
 * gives the contents `content-visibility: hidden` — which is what the HTML
 * rendering section now describes — reports ONE, sized and positioned as though
 * the disclosure were open. That rectangle overlaps whatever the page actually
 * draws at those coordinates, so chrome anchored to it is chrome placed on
 * somebody else's content.
 *
 * The element cannot answer this about itself. The skip is a property of a box
 * ABOVE it — for a disclosure, the `::details-content` box the engine generates
 * for the parent — so the element's own computed `content-visibility` reads
 * `visible` throughout, and no property read from the element separates the two
 * renderings.
 *
 * `checkVisibility()` is the standard question and it is asked with NO options,
 * which is a narrowing rather than a default. Un-optioned it refuses exactly
 * two things: an element with no box at all, and an element under an ancestor
 * with `content-visibility: hidden`. Each option would widen it to "is this
 * PAINTED", which is a different question and the wrong one here:
 *
 * - `contentVisibilityAuto` refuses a subtree the engine is skipping only
 *   because it is off-screen. The box is real, reserved in flow and correctly
 *   placed; the skip ends when it is scrolled to. Nothing between the canvas
 *   root and the window reports that scroll, so a refusal taken on it would not
 *   be re-decided when it stopped being true.
 * - `opacityProperty` (and its historical alias `checkOpacity`) refuses a
 *   transparent element. A transparent element still lays out where it says it
 *   does and still takes pointer events, so chrome anchored to it is anchored
 *   correctly.
 * - `visibilityProperty` (`checkVisibilityCSS`) refuses `visibility: hidden`,
 *   which likewise reserves its box in flow at the position it reports.
 *
 * An ancestor walk for a closed disclosure — `closest("details:not([open])")` —
 * needs no new API and is rejected on two counts. It identifies the case by one
 * element's spelling rather than by the property that makes it wrong, so it
 * says nothing about `content-visibility: hidden` arriving any other way; and
 * it over-refuses, because a `<summary>` and its descendants are rendered while
 * the disclosure is closed and are inside that same `<details>`.
 *
 * An engine with no `checkVisibility` reports NOT SKIPPED, so it behaves as it
 * did before this question existed. That is a deliberate posture rather than a
 * fallback: the method predates the author-visible `::details-content` in every
 * engine that ships it, and an engine old enough to lack the method removes a
 * closed disclosure's contents from the rendering instead, where the fragment
 * count already answers. Refusing on absence would instead delete an affordance
 * from every container on such an engine, on no evidence at all.
 */
export function renderSkips(element: Element): boolean {
  if (typeof element.checkVisibility !== "function") return false;
  return !element.checkVisibility();
}

const IDENTITY_SCALE: RenderedScale = {
  x: 1,
  y: 1,
  ancestor: { x: 1, y: 1 },
  describable: true,
  selfMoved: NO_EDGE_MOVED,
};

export function renderedScale(element: Element, root: Element): RenderedScale {
  const view = element.ownerDocument.defaultView;
  // Absent in jsdom, which lays nothing out and so has no transform to compose.
  // Identity is the honest answer there: nothing is scaled because nothing is
  // laid out, and every caller still measures.
  if (view === null || typeof view.DOMMatrix === "undefined") {
    return IDENTITY_SCALE;
  }

  let matrix = new view.DOMMatrix();
  /*
   * Stops BELOW the root, which is not an off-by-one.
   *
   * The overlay is a child of the root, so it is inside whatever transform the
   * root carries and is drawn through it already. Composing the root's own
   * transform here would apply it a second time — the bands would be scaled by
   * its square while the page was scaled by it once.
   */
  let own: DOMMatrix | null = null;
  /*
   * The composition ABOVE the element, accumulated in the same walk.
   *
   * Margins need it and padding does not, because they live in different
   * spaces: padding is inside the element's own transform and renders scaled
   * with it, while a margin is laid out in the PARENT's coordinates and the
   * element's own transform never touches it.
   */
  let ancestors = new view.DOMMatrix();
  for (
    let node: Element | null = element;
    node !== null && node !== root;
    node = node.parentElement
  ) {
    const declared = view.getComputedStyle(node).transform;
    if (declared === "" || declared === "none") continue;
    const step = new view.DOMMatrix(declared);
    // Kept from the walk that is already happening rather than read again, so
    // the composed answer and the element's own cannot disagree about which
    // declaration was seen.
    if (node === element) own = step;
    else ancestors = step.multiply(ancestors);
    matrix = step.multiply(matrix);
  }

  /*
   * `b` and `c` are the off-diagonal terms: zero for any composition of
   * translations and axis-aligned scales, non-zero the moment a rotation or a
   * skew enters.
   *
   * Compared against a TOLERANCE rather than to zero exactly. A transform that is
   * geometrically the identity can be written as one that is not —
   * `rotate(360deg)`, `rotate(1turn)` — and an engine is free to serialize the
   * sine residue rather than normalize it away. Measured in Chromium, both of
   * those come back exactly zero, so this guards an engine that behaves
   * differently rather than a failure anyone has seen here.
   *
   * The bound rejects nothing real: the off-diagonal term of a thousandth of a
   * degree of rotation is about 1.7e-5, four orders of magnitude above it.
   *
   * `is2D` is a separate question and a 2D check does not imply it. A
   * `perspective(500px) rotateY(30deg)` projects the box as a trapezoid whose
   * scale varies across it, and the flattened matrix can still show zero
   * off-diagonal terms with positive `a` and `d` — describable by those tests
   * and describable by nothing that draws rectangles.
   */
  const axisAligned =
    matrix.is2D &&
    Math.abs(matrix.b) < AXIS_ALIGNED_TOLERANCE &&
    Math.abs(matrix.c) < AXIS_ALIGNED_TOLERANCE;
  const describable = axisAligned && matrix.a > 0 && matrix.d > 0;
  const scale = { x: matrix.a, y: matrix.d };
  const ancestor = { x: ancestors.a, y: ancestors.d };
  return {
    ...scale,
    ancestor,
    describable,
    /*
     * Only asked where the composed scale is usable, because deriving the
     * untransformed box divides by it: a collapsed or mirrored composition has
     * no box to measure against, and the caller refuses such an element
     * outright, so every edge is reported moved rather than divided for.
     */
    selfMoved: describable
      ? edgesMovedBy(
          own,
          transformOriginOf(view.getComputedStyle(element)),
          untransformedBox(element, scale),
          ancestor
        )
      : { top: true, right: true, bottom: true, left: true },
  };
}

/**
 * The element's own border box before its own transform, in local pixels.
 *
 * Derived from the rendered rectangle and the COMPOSED scale rather than read
 * from `offsetWidth`, which is integer-rounded: half a pixel of rounding is
 * multiplied by `1 - factor` in the arithmetic above, and under a large scale
 * that is enough to report a stationary edge as displaced.
 *
 * The composed scale is used because the rendered rectangle has been through
 * every transform between the element and the root, not only its own.
 */
function untransformedBox(
  element: Element,
  scale: { x: number; y: number }
): { width: number; height: number } {
  const rect = element.getBoundingClientRect();
  return { width: rect.width / scale.x, height: rect.height / scale.y };
}

/**
 * Whether a classic scrollbar reserves space inside the element's border box.
 *
 * `overflow: auto` and `overflow: scroll` are catalog values, and on a platform
 * without overlay scrollbars the scrollbar takes its width from BETWEEN the
 * padding box and the border — so a padding box derived by removing only the
 * borders is too wide by the gutter, and the right or bottom padding band is
 * drawn over the scrollbar instead of over the padding. Which side it takes is
 * a function of the writing direction, so a right-hand assumption is wrong in
 * RTL.
 *
 * `clientWidth` excludes both the border and the gutter while `offsetWidth`
 * excludes neither, so their difference beyond the borders IS the gutter.
 *
 * THE THRESHOLD IS A ROUNDING BOUND, not a guess. Both readings are integer
 * rounded INDEPENDENTLY while the border subtracted from them is exact and may
 * be fractional, so the residue on a container with no scrollbar at all can
 * reach a whole pixel — half from each — and a fractional border on a high-DPI
 * display is enough to produce it. Two pixels clears that bound with room, and
 * clears nothing real: the narrowest scrollbar a platform draws is `thin`, which
 * is eight pixels at its slimmest, and a classic one is around fifteen.
 *
 * Reported rather than corrected. The caller declines a block whose padding
 * geometry cannot be represented, which is one rule it already applies to
 * several other shapes.
 */
/**
 * The most two independently rounded readings can differ by, plus a margin.
 *
 * Half a pixel each, so a whole pixel of residue is reachable with no scrollbar
 * present; two leaves room without reaching any real scrollbar width.
 */
const ROUNDING_BOUND_PX = 2;

export function hasScrollbarGutter(
  element: Element,
  borders: { x: number; y: number }
): boolean {
  const view = element.ownerDocument.defaultView;
  if (view === null) return false;
  /*
   * By node kind, not by any realm's constructor — see `canvasRootFrom` for
   * why the ambient `HTMLElement` is the wrong one to compare against.
   *
   * Getting it wrong here fails SILENTLY and in the unsafe direction. A canvas
   * mounted into a same-origin iframe answers `false` before measuring
   * anything, so the refusal below never fires and every scrolling block in
   * that canvas draws its padding bands across the reserved scrollbar.
   */
  if (!isHTMLElement(element)) return false;

  /*
   * Only a scroll container can reserve one, and asking anything else is not
   * merely wasted — it is WRONG. `clientWidth` and `clientHeight` are defined as
   * zero for an element with no CSS layout box in the usual sense, which
   * includes every inline box, so the subtraction below reports the element's
   * whole width as a gutter and an ordinary inline block is refused for a
   * scrollbar it could not have.
   */
  const style = view.getComputedStyle(element);
  const scrolls = (overflow: string): boolean =>
    overflow === "auto" || overflow === "scroll";
  if (!scrolls(style.overflowX) && !scrolls(style.overflowY)) return false;

  const gutterX = element.offsetWidth - element.clientWidth - borders.x;
  const gutterY = element.offsetHeight - element.clientHeight - borders.y;
  return gutterX > ROUNDING_BOUND_PX || gutterY > ROUNDING_BOUND_PX;
}

/**
 * Whether an ancestor between this element and the canvas root clips it.
 *
 * `overflow` is a catalog keyword taking `hidden`, `clip`, `scroll` or `auto` —
 * and taking TWO of them, so the axes can clip differently — so an author can
 * put a block inside a container that cuts part of it off. The
 * element's own bounding rectangle is reported UNCLIPPED, and the overlay draws
 * as a sibling of the page rather than inside that container — so bands derived
 * from the full rectangle escape the ancestor's clip and paint over ground where
 * the block is not rendered.
 *
 * Only a clip that ACTUALLY cuts is reported. A block sitting wholly inside an
 * `overflow: hidden` card is not clipped by it, and that is the ordinary case —
 * refusing on the presence of a clipping ancestor rather than on the fact of
 * being clipped would blank the overlay for most well-built pages.
 *
 * The walk stops BELOW the root. The shell scrolls the canvas from above, and
 * that clipping applies to the bands and the page alike, so it produces no
 * mismatch; only a clip between the block and the root does.
 */
export function clippedByAncestor(
  element: Element,
  root: Element,
  radii: CornerRadii
): boolean {
  const view = element.ownerDocument.defaultView;
  if (view === null) return false;
  const box = element.getBoundingClientRect();
  return anyAncestorCuts(element, root, node =>
    cutByAncestor(node, box, radii, view, root)
  );
}

/**
 * The part of `element`'s box its clipping ancestors leave visible, in the
 * canvas's content coordinates: the box cut to every ancestor's clip, on each
 * axis that ancestor clips. `"hidden"` when nothing of it is left, and
 * `null` when a clip cannot be described (an ancestor not aligned with the
 * axes), which leaves the caller its own fallback. Two answers, because "the
 * page shows none of it" and "it cannot be said what the page shows" call for
 * different marks.
 *
 * Read from the same per-ancestor answer {@link clippedByAncestor} reads, so
 * the box that is said to be cut and the part said to be visible come from
 * one reading of each ancestor.
 */
export function visiblePartOf(
  element: Element,
  root: HTMLElement
): Rect | "hidden" | null {
  const view = element.ownerDocument.defaultView;
  if (view === null) return null;
  const box = element.getBoundingClientRect();
  const edges = {
    left: box.left,
    top: box.top,
    right: box.right,
    bottom: box.bottom,
  };
  const described = !anyAncestorCuts(element, root, node => {
    const context = ancestorClipContext(node, view, root);
    if (context.kind === "cut") return true;
    if (context.kind === "clips") narrowTo(edges, context);
    return false;
  });
  if (!described) return null;
  if (edges.right <= edges.left || edges.bottom <= edges.top) return "hidden";
  return clientRectInCanvas(
    {
      x: edges.left,
      y: edges.top,
      width: edges.right - edges.left,
      height: edges.bottom - edges.top,
    },
    root
  );
}

/**
 * Whether an ancestor cuts the block's own RECTANGLE — the straight-edge
 * question alone, with no opinion about a rounded corner.
 *
 * {@link clippedByAncestor} additionally refuses a block whose SQUARE corner
 * pokes past a more tightly rounded ancestor's arc — correct for a bounding
 * box a caller draws chrome flush against, like a spacing band that runs the
 * full length of an edge. A caller drawing something anchored to the block's
 * CENTRE and never reaching its corners has no use for that refinement: it
 * would refuse a container for a clip that exists only within a few pixels of
 * a corner nothing is drawn near, and it is refused for exactly the
 * containers most likely to have one — an ordinary full-width child sitting
 * flush inside a rounded, clipping parent is genuinely cut by a few pixels at
 * each corner where the two curves disagree, which is real and irrelevant to
 * anything drawn away from the corners.
 *
 * Shares {@link ancestorClipContext} and {@link rectCut} with
 * {@link clippedByAncestor} rather than reading `overflow`, composing scale,
 * resolving the clip rectangle or judging the edges a second time: the two
 * answer different questions about the same ancestor, and the parts they share
 * have to stay exactly the same reading. What is left after that sharing is
 * the whole of the difference — this function is `rectCut` alone, and the
 * corner-aware one is `rectCut` plus {@link cornerCut}.
 */
export function clippedByAncestorRect(
  element: Element,
  root: Element
): boolean {
  const view = element.ownerDocument.defaultView;
  if (view === null) return false;
  const box = element.getBoundingClientRect();
  return anyAncestorCuts(element, root, node =>
    rectCut(ancestorClipContext(node, view, root), box)
  );
}

/**
 * Whether ONE ancestor cuts the block.
 *
 * Separated from the walk above so that each answers a single question: which
 * elements to ask, and what the answer is for one of them. The decision needs
 * four readings of that element and three independent reasons to refuse, and
 * inlining it into the loop puts all of that inside a `for` whose own job is
 * one line long.
 */
function cutByAncestor(
  node: Element,
  box: DOMRect,
  radii: CornerRadii,
  view: Window,
  root: Element
): boolean {
  const context = ancestorClipContext(node, view, root);
  return rectCut(context, box) || cornerCut(context, box, radii);
}

function ancestorClipContext(
  node: Element,
  view: Window,
  root: Element
): AncestorClipContext {
  const style = view.getComputedStyle(node);
  /*
   * PER AXIS, because the two can differ and the catalog ships the shorthand
   * that makes them differ: `overflow` takes two values, so `clip visible` is
   * a declaration an author can store. Measured in Chromium it is also the
   * ONLY mixed pair that survives computation — pairing `visible` with
   * `hidden`, `auto` or `scroll` resolves the `visible` side to `auto`, while
   * `clip visible` stays exactly as written.
   *
   * Asking whether EITHER axis clips and then comparing all four edges
   * refuses a block that overflows only the axis still rendering it, and a
   * refusal costs every band on the block.
   */
  const clipsX = style.overflowX !== "visible";
  const clipsY = style.overflowY !== "visible";
  if (!clipsX && !clipsY) return { kind: "no-clip" };
  /*
   * A computed `overflow` is not the same as an overflow that CLIPS. The
   * property does not apply to every generated box, and the computed value says
   * nothing about that — so an author who writes `overflow: hidden` on an inline
   * span gets the declaration in the computed style and no clip on the page.
   * Reading the first as the second cuts a descendant nothing removes.
   */
  if (!overflowApplies(style.display)) return { kind: "no-clip" };
  /*
   * Overflow clips at the PADDING edge, and `getBoundingClientRect` reports the
   * BORDER box. On a container with a border the two differ by its width, so a
   * child pulled into the border by a negative margin or a transform is
   * visibly cut while a border-box comparison reports it contained — measured,
   * a 20px border puts the border box at 217 and the clip edge at 237.
   */
  const outer = node.getBoundingClientRect();
  /*
   * Scaled, because the two readings are in different units: `outer` is
   * post-transform and a computed border width is unscaled CSS pixels. Under
   * `scale(2)` a 20px border renders 40px thick, so insetting by 20 puts the
   * clip edge half way through the border and accepts a child the container
   * visibly cuts — measured, the real padding edge sat at 40 while this
   * arithmetic answered 20 and a child at exactly 20 was let through.
   */
  /*
   * Composed with the ROOT's own painted scale, which `renderedScale` stops
   * below on purpose.
   *
   * That exclusion is right for the overlay, which is a child of the root and
   * is drawn through the root's scale already. It is wrong here, because the
   * two readings this compares live on opposite sides of it: `outer` comes from
   * `getBoundingClientRect` and is post-zoom, while a computed border width is
   * unscaled CSS pixels. Left uncomposed, the canvas's own scale is applied to
   * one and not the other.
   *
   * Measured at a canvas painted to half size: a 20px border renders 10px, the
   * inset is computed as 20, and a child sitting flush against the real padding
   * edge is classified as clipped — which suppresses every spacing band on it,
   * so the symptom is an overlay that silently stops drawing rather than one
   * that draws wrongly.
   */
  const painted = canvasPaintedScale(root);
  const own = renderedScale(node, root);
  const scale: RenderedScale = {
    ...own,
    x: own.x * painted.x,
    y: own.y * painted.y,
    ancestor: {
      x: own.ancestor.x * painted.x,
      y: own.ancestor.y * painted.y,
    },
  };
  /*
   * A clipping ancestor that is not axis-aligned is DECLINED rather than
   * measured, because neither reading survives its transform: `a` and `d` are
   * not scale factors once a rotation is present, and `getBoundingClientRect`
   * answers with an axis-aligned BOUNDING box whose edges are not the clip
   * edges at all. The real clip is a slanted rectangle sitting inside that
   * box, so a child cut by it still reads as contained.
   *
   * It cannot be left to the caller's own describability check, which is what
   * an earlier version of this assumed: a descendant carrying the INVERSE
   * transform composes back to an axis-aligned matrix, so the block passes
   * that check while this ancestor fails it. Measured — a block under
   * `rotate(-30deg)` inside an ancestor under `rotate(30deg)` composes to
   * `a=0.999999, b=0, c=0, d=0.999999` and is called describable, while its
   * ancestor's own matrix carries `b=0.5, c=-0.5`; the block sat inside the
   * ancestor's bounding box with a quarter of it beyond the clip.
   *
   * Refusing is deliberately broader than the defect: a block WHOLLY INSIDE a
   * rotated clipping ancestor is not cut and loses its bands anyway. Deciding
   * that needs the clip as an oriented rectangle, and drawing nothing is the
   * same answer this module already gives for every other shape it cannot
   * describe.
   */
  if (!scale.describable) return { kind: "cut" };
  const clip = clipEdges(outer, style, scale);
  return { kind: "clips", clipsX, clipsY, style, clip, scale, painted };
}

/**
 * The canvas root an element sits inside, as an `HTMLElement` of any realm.
 *
 * `instanceof HTMLElement` compares against the constructor of the realm doing
 * the asking. A host that mounts the canvas into a same-origin iframe through a
 * portal gets a root built by that iframe's realm, and the check fails for a
 * perfectly good element — so chrome would return early and draw nothing,
 * silently, on exactly the iframe canvas `geometry.ts` documents. The root is
 * classified by node kind instead, through `dom-kind`.
 *
 * Here rather than at each caller because two of them ask the same question, and
 * the realm-safe spelling is the kind of detail that gets written correctly once
 * and copied wrongly afterwards.
 */
export function canvasRootFrom(
  element: Element,
  rootClass: string
): HTMLElement | null {
  const root = element.closest(`.${rootClass}`);
  if (root === null) return null;
  // A root with no window is not on screen, so there is nothing to draw over.
  if (root.ownerDocument.defaultView === null) return null;
  return isHTMLElement(root) ? root : null;
}

/**
 * An element's USED border-box corner radii, in LAYOUT pixels, from its
 * computed style and its rectangle as measured here.
 *
 * Here rather than in one overlay because every overlay drawn on a block's
 * shape asks it, and a second reading of the radii would drift from the first.
 *
 * A percentage radius resolves against the border box's own size, and the size
 * that governs is the one the element was LAID OUT at rather than the one it is
 * drawn at — `border-radius: 50%` on a block under `scale(2)` is half its layout
 * width, which then renders doubled like everything else inside the transform.
 *
 * That layout size is the measured rectangle divided back out by the scale it
 * was measured at, rather than a second reading from the element. `offsetWidth`
 * would answer the same question in whole pixels only, and `getComputedStyle`
 * reports whichever box `box-sizing` selects — so both are a second answer to a
 * question `renderedScale` has already answered exactly.
 *
 * A scale that is zero on either axis leaves nothing to resolve against and no
 * band to draw; `describable` refuses that block anyway, and answering square
 * here keeps this from dividing by it on the way to that refusal.
 *
 * UNDEFINED when a corner cannot be resolved at all — a percentage inside a
 * `calc()` stays unresolved in the computed value — which the caller treats as a
 * shape it cannot describe rather than as a square one.
 */
export function usedRadiiOf(
  style: CSSStyleDeclaration,
  border: Rect,
  scale: Scale
): CornerRadii | undefined {
  if (!(scale.x > 0) || !(scale.y > 0)) return SQUARE_CORNERS;
  return usedCornerRadii(
    {
      topLeft: style.borderTopLeftRadius,
      topRight: style.borderTopRightRadius,
      bottomRight: style.borderBottomRightRadius,
      bottomLeft: style.borderBottomLeftRadius,
    },
    { width: border.width / scale.x, height: border.height / scale.y }
  );
}
