/**
 * Whose space a block's block-start margin is: the block's own, or the gap of
 * the container holding it.
 *
 * A block carries no outer margin of its own. A container that declares a
 * `childGap` spaces every child after the first with a top margin, so the
 * computed style of that child reports the gap AS its margin, and a band
 * labelled with the number alone tells the author the child carries spacing it
 * does not. The overlay names the container instead: "Gap · from Section".
 *
 * Decided by which rule WINS, not by what the value is. Every rule the gap
 * decides is keyed on {@link CHILD_GAP_CLASS}, which the element holding it
 * wears, so taking that one class off for a synchronous read takes the gap out
 * of the cascade and changes nothing else: the container keeps its padding,
 * font size and every other default, so a margin an author wrote in `%` or `em`
 * resolves exactly as before. If the child's margin changes, the gap was the
 * rule applying; an author's margin outranks the gap and survives unchanged,
 * even when it is the same length or reads the same token. The attribute is
 * restored inside the same task, so nothing paints and the canvas's mutation
 * watch sees no net change.
 *
 * The element holding the rule is the block's parent. It is usually the
 * container's own element; inside a configured collection loop it is the
 * entry wrapper the loop draws around each repetition, which is no node of
 * its own, so the OWNER named is the nearest enclosing node: the loop.
 *
 * @module spacing-gap
 */

import {
  CHILD_GAP_CLASS,
  findNode,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";

import { layerLabel } from "../panels/layers/layers";
import { measurementOfText } from "../styles/style-numeric";

import type { SpacingSide } from "./spacing-bands";
import {
  restoreStyle,
  styleCapable,
  transitionsToKeep,
} from "./spacing-response";

/** The physical side a block's `margin-block-start` lands on. */
export function blockStartSide(writingMode: string): SpacingSide {
  if (writingMode.startsWith("vertical-rl") || writingMode === "sideways-rl") {
    return "right";
  }
  if (writingMode.startsWith("vertical-lr") || writingMode === "sideways-lr") {
    return "left";
  }
  return "top";
}

/** The computed margin on one physical side, as the browser reports it. */
function marginOn(style: CSSStyleDeclaration, side: SpacingSide): string {
  switch (side) {
    case "top":
      return style.marginTop;
    case "right":
      return style.marginRight;
    case "bottom":
      return style.marginBottom;
    case "left":
      return style.marginLeft;
  }
}

/** Whether a computed `display` lays its children out with `gap`. */
function spacesWithGap(display: string): boolean {
  return /\b(?:flex|grid)\b/.test(display);
}

/**
 * How a block's block-start margin reads against the gap of the container
 * holding it:
 *
 * - `none`: no gap reaches it. It is the first block, its container spaces
 *   nothing or by zero, or the container lays its blocks out flex or grid,
 *   where the gap is `gap` and a margin is only ever the block's own.
 * - `gap`: the margin is the container's gap.
 * - `own`: the container spaces its blocks with the gap, but this block's own
 *   margin outranks it, so the gap does not reach this block.
 *
 * `ownerId` is the node whose gap it is: the container, or the loop around
 * the entry wrapper that holds the rule. `size` is the gap as the length the
 * block sits apart by, or would without its own margin ("24px"): the margin
 * the gap rule gives it, never the container's CSS `gap`, which differs where
 * a Grid's gap stays behind as the Grid becomes a Stack on a smaller device.
 * `undefined` where no block beside it, its text set alike, shows that length.
 */
export type GapReading =
  | { readonly kind: "none" }
  | {
      readonly kind: "gap" | "own";
      readonly ownerId: string;
      readonly size: string | undefined;
    };

const NO_GAP: GapReading = { kind: "none" };

/**
 * Whose space a block's block-start margin is, read from the compiled page
 * alone: the marker its container's element wears and the probe described
 * above. The one reading behind both the canvas overlay's "Gap · from
 * Section" and the panel's line saying a block's own margin overrides the
 * gap, so neither decides it for itself.
 */
export function gapReadingOf(block: Element): GapReading {
  const view = block.ownerDocument.defaultView;
  if (view === null) return NO_GAP;
  // The element the gap rule is keyed on, which must wear the marker: the
  // parent, or past a part that draws no box of its own and wears none (an
  // Accordion question's body, until it is arranged), the container whose
  // flow it sits in, where whatever comes before the part comes before it.
  let holder = block.parentElement;
  let first = block.previousElementSibling === null;
  while (
    holder !== null &&
    !holder.classList.contains(CHILD_GAP_CLASS) &&
    view.getComputedStyle(holder).display === "contents"
  ) {
    first = first && holder.previousElementSibling === null;
    holder = holder.parentElement;
  }
  // `> * + *`: the first child is never spaced by its container.
  if (first) return NO_GAP;
  if (holder === null || !holder.classList.contains(CHILD_GAP_CLASS)) {
    return NO_GAP;
  }
  // The node that owns it: the holder itself, or the nearest node around it.
  const ownerId = holder
    .closest(`[${NODE_ID_ATTRIBUTE}]`)
    ?.getAttribute(NODE_ID_ATTRIBUTE);
  if (ownerId === null || ownerId === undefined) return NO_GAP;
  // A flex or grid holder spaces with `gap`, and its children's flow margin
  // is taken off; a margin there is the child's own.
  const held = view.getComputedStyle(holder);
  if (spacesWithGap(held.display)) return NO_GAP;
  const size = marginFromGap(view, block, holder);
  if (size !== undefined) return { kind: "gap", ownerId, size };
  const beside = gapBeside(view, block, holder);
  if (beside !== undefined) return { kind: "own", ownerId, size: beside.size };
  // Taking out a gap of zero moves no margin either, and there is no gap for
  // the block's own to override. The compiler writes the container type's
  // gap as `gap` on the container too, so a container with none says so.
  return isZeroLength(held.rowGap)
    ? NO_GAP
    : { kind: "own", ownerId, size: undefined };
}

/**
 * The gap as a block beside this one shows it: the container gives every
 * block after the first the same gap, so one the gap does space has the
 * length this one's own margin overrides. `undefined` where the gap spaces
 * none of them.
 *
 * Read from a neighbour because the block's own rule cannot be taken out to
 * look under it: taking its classes off, even for one synchronous read,
 * restarts its animations. A gap in `em`, `lh` or `ch` is a different length
 * on each block, so the size is said only where the two set their text alike
 * ({@link sameTextMetrics}). A neighbour's margin equal to the container's CSS
 * gap doesn't show the gap is the same length on both: a `1em` gap beside text
 * of the container's size is equal too.
 */
function gapBeside(
  view: Window,
  block: Element,
  holder: Element
): { readonly size: string | undefined } | undefined {
  for (const neighbour of block.parentElement?.children ?? []) {
    if (neighbour === block) continue;
    const size = marginFromGap(view, neighbour, holder);
    if (size === undefined) continue;
    const alike = sameTextMetrics(
      view.getComputedStyle(neighbour),
      view.getComputedStyle(block)
    );
    return { size: alike ? size : undefined };
  }
  return undefined;
}

/**
 * The computed properties a length relative to a block's own text is measured
 * by: its font size (`em`), line height (`lh`), and the font and the way its
 * glyphs are laid (`ex`, `ch`, `cap`, `ic`). Every other length, one relative
 * to the page's root, the viewport or a container around the blocks included,
 * is the same on two blocks side by side.
 */
const TEXT_METRICS = [
  "fontSize",
  "lineHeight",
  "fontFamily",
  "fontWeight",
  "fontStyle",
  "fontStretch",
  "fontSizeAdjust",
  "fontVariationSettings",
  "writingMode",
  "textOrientation",
] as const satisfies readonly (keyof CSSStyleDeclaration)[];

/** Whether any one length is the same length on two blocks side by side. */
function sameTextMetrics(
  a: CSSStyleDeclaration,
  b: CSSStyleDeclaration
): boolean {
  return TEXT_METRICS.every(name => a[name] === b[name]);
}

/**
 * Whether a computed gap is no space: zero in whatever unit it is in (`0px`,
 * and also `0%`, which a percentage gap keeps as its computed value), or
 * `normal`, which a computed gap keeps as the keyword and the page spaces
 * blocks in flow by nothing for. Read through the one parse of a
 * measurement, so a unit is never compared as a string.
 */
function isZeroLength(value: string | undefined): boolean {
  // A DOM that computes no gap (a test's) has nothing to read as zero.
  if (value === undefined) return false;
  return value === "normal" || measurementOfText(value)?.number === 0;
}

/**
 * A block's block-start margin where the gap is the rule deciding it, which
 * the margin changing while `holder` goes without the marker says; else
 * `undefined`.
 *
 * A block's own transition is held off meanwhile. One over its margin starts
 * from the margin it had, so the margin read without the gap would still be
 * the gap's, and a spaced block would read as having a margin of its own.
 */
function marginFromGap(
  view: Window,
  block: Element,
  holder: Element
): string | undefined {
  const style = view.getComputedStyle(block);
  const side = blockStartSide(style.writingMode);
  const margin = () => marginOn(view.getComputedStyle(block), side);
  return withTransitionHeld(block, style, `margin-${side}`, () => {
    const shown = margin();
    holder.classList.remove(CHILD_GAP_CLASS);
    try {
      return margin() === shown ? undefined : shown;
    } finally {
      holder.classList.add(CHILD_GAP_CLASS);
      // Settled on the margin it had before its transition is let back.
      margin();
    }
  });
}

/**
 * The answer of `read`, taken with the block's transition of `property` held
 * off, and its `style` attribute then put back exactly as it was. A block
 * with no transition is read as it is, and nothing is written to it.
 */
function withTransitionHeld<T>(
  block: Element,
  style: CSSStyleDeclaration,
  property: string,
  read: () => T
): T {
  // Read by name: a declaration missing it has no transition to hold.
  const durations: unknown = style.transitionDuration;
  const transitions =
    typeof durations === "string" &&
    durations.split(",").some(each => Number.parseFloat(each) > 0);
  if (!transitions || !styleCapable(block)) return read();
  const had = block.getAttribute("style");
  block.style.setProperty(
    "transition-property",
    transitionsToKeep(block, property),
    "important"
  );
  try {
    return read();
  } finally {
    restoreStyle(block, had);
  }
}

/**
 * The name of the container whose gap this block's block-start margin is, or
 * `undefined` when the margin is the block's own (or there is none to name).
 *
 * Whether the container HAS a gap is read from the compiled page alone, by
 * {@link gapReadingOf}. The compiler marks a container for whichever source
 * declared its gap, the block definition or the compile context, so asking
 * the definition again here would miss a gap only the context declares.
 * `lookup` is the resolver the canvas renders with, used only to name the
 * container.
 */
export function gapOwnerOf(
  block: Element,
  document: BlockDocument,
  lookup: (type: string) => AnyBlockDefinition | undefined
): string | undefined {
  const reading = gapReadingOf(block);
  if (reading.kind !== "gap") return undefined;
  const container = findNode(document.nodes, reading.ownerId);
  return container === undefined ? undefined : layerLabel(container, lookup);
}
