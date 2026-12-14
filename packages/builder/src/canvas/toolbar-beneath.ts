/**
 * What the block toolbar covers.
 *
 * The toolbar steps aside over a block it covers once that block is the
 * hovered one, but a block the toolbar covers whole can never be hovered: the
 * pointer meets the toolbar first, and the toolbar is chrome. So a pointer
 * coming onto the toolbar from anywhere but the selection looks beneath it
 * and points at the block there, as a move over that block would have. A
 * pointer coming up from the selection is heading for the toolbar's buttons,
 * so it is left on them.
 *
 * A block inside the selection is measured against the toolbar too. One that
 * sticks out past the selection's box (a negative margin, a positioned
 * layout) can lie under a toolbar drawn above the selection, and a press
 * there is meant for it; one clear of the toolbar is where a pointer heading
 * for the buttons comes from.
 *
 * @module canvas/toolbar-beneath
 */
import { walkNodes, type BlockDocument } from "@nextlyhq/blocks-engine";
import * as React from "react";

import type { Rect } from "../geometry";
import { pathTo } from "../panels/layers/layers";

import { CANVAS_ROOT_CLASS } from "./canvas";
import { nodeIdFromEvent, outermostElementsOf } from "./canvas-addressing";
import { CHROME_ATTRIBUTE } from "./canvas-chrome";
import { overlaps } from "./canvas-tab-places";
import { isElement } from "./dom-kind";
import {
  canvasContentRect,
  drawnBoxes,
  overlaySpaceOf,
  visiblePartOf,
} from "./geometry-dom";
import { useHoveredBlock, useHoveredBlockSetter } from "./hovered-block";
import { TOOLBAR_GAP_PX, type ToolbarPlacement } from "./toolbar-actions";

/**
 * Where the block bar is drawn: a place `toolbarPlacement` chose, or just
 * below its block, where the bar goes while it holds the text buttons and
 * a place above or inside the block would cover the words being edited
 * (`textToolbarPlace`) or a place above it the block above
 * (`clearOfBlockAbove`). Only a bar drawn above its block spans a strip down
 * to it, so `below` is read here as any other side that is not above.
 */
export interface BarPlacement {
  readonly x: number;
  readonly y: number;
  readonly side: ToolbarPlacement["side"] | "below";
}

/**
 * The elements the bar is placed against for the selected blocks: every
 * outermost element each one draws, not its first — a placement whose
 * definition draws a headline and an intro is both, and a bar placed under the
 * headline alone would sit over the intro's line. Only those that draw a box
 * (`drawnBoxes`), so a part hidden on this device adds no zero rectangle at
 * the canvas origin; a block none of whose elements draws one keeps its
 * elements, as it had before. One list for the measurement and for what is
 * watched for a change of size, so the two cannot disagree; and the list a
 * block inside the selection is measured by against the bar.
 */
export function measuredPartsOf(
  root: HTMLElement,
  selectedIds: readonly string[]
): Element[] {
  const parts: Element[] = [];
  for (const elements of outermostElementsOf(
    root,
    new Set(selectedIds)
  ).values()) {
    const drawn = elements.flatMap(drawnBoxes);
    parts.push(...(drawn.length > 0 ? drawn : elements));
  }
  return parts;
}

/**
 * The block under a point of the editor's document, looking through the
 * toolbar and the rest of the chrome drawn over the canvas, or `null`.
 */
function blockBeneath(
  bar: HTMLElement,
  point: { readonly x: number; readonly y: number }
): string | null {
  const space = overlaySpaceOf(bar, CANVAS_ROOT_CLASS);
  if (space === null) return null;
  const at = space.pointInCanvas(point);
  for (const hit of space.root.ownerDocument.elementsFromPoint(at.x, at.y)) {
    // In a canvas sharing the editor's document the chrome is in the stack
    // too, the toolbar first among it.
    if (isElement(hit) && hit.closest(`[${CHROME_ATTRIBUTE}]`) !== null) {
      continue;
    }
    return nodeIdFromEvent(hit);
  }
  return null;
}

/** Whether `id` is one of `selectedIds` or inside one of them. */
export function withinSelection(
  document: BlockDocument,
  id: string,
  selectedIds: readonly string[]
): boolean {
  return pathTo(document, id).some(node => selectedIds.includes(node.id));
}

/**
 * A `pointerenter` handler for the toolbar that points at the block beneath
 * it, unless the pointer last moved over the selection or a block inside it.
 *
 * Where the pointer came from is read from its own moves, in the editor's
 * document and, over a canvas in a frame, in the frame's: the block under
 * each move, or nothing over the canvas's empty ground or outside it. Moves
 * over the editor's chrome are passed over, since a pointer crossing the gap
 * strip or the bar itself on its way up from the selection is still coming
 * from the selection. The hovered block cannot say this: it is let go both
 * when the pointer reaches the chrome and when it crosses empty ground.
 */
export function useLookBeneath(
  bar: React.RefObject<HTMLElement | null>,
  selectedIds: readonly string[],
  document: BlockDocument,
  frameKey: unknown,
  /**
   * The block the bar is drawn for: the bar is mounted only while one is
   * selected, so the moves are watched again once it is there.
   */
  shownFor: string | null,
  /** Whether the bar is drawn now: one mounted hidden is watched once shown. */
  drawn: boolean
): (event: React.PointerEvent<HTMLElement>) => void {
  const setHovered = useHoveredBlockSetter();
  const last = React.useRef<string | null>(null);
  React.useEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const onMove = (event: PointerEvent): void => {
      const target = event.target;
      if (
        isElement(target) &&
        target.closest(`[${CHROME_ATTRIBUTE}]`) !== null
      ) {
        return;
      }
      last.current = nodeIdFromEvent(target);
    };
    const chrome = element.ownerDocument;
    const frame = overlaySpaceOf(element, CANVAS_ROOT_CLASS)?.frame ?? null;
    const inner = frame?.contentDocument ?? null;
    const both = inner !== null && inner !== chrome;
    chrome.addEventListener("pointermove", onMove, { passive: true });
    if (both) inner.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      chrome.removeEventListener("pointermove", onMove);
      if (both) inner.removeEventListener("pointermove", onMove);
    };
  }, [bar, frameKey, shownFor, drawn]);
  return React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      // A finger or a pen lands on what it means to press: a tap on the bar
      // is aimed at the button it lands on, never at a block beneath it.
      // Only a mouse arrives by moving, which says where it came from.
      if (event.pointerType === "touch" || event.pointerType === "pen") {
        return;
      }
      const from = last.current;
      if (from !== null && withinSelection(document, from, selectedIds)) {
        return;
      }
      const beneath = blockBeneath(event.currentTarget, {
        x: event.clientX,
        y: event.clientY,
      });
      if (beneath !== null) setHovered(beneath);
    },
    [document, selectedIds, setHovered]
  );
}

/**
 * Shared by less than this on either axis, two boxes only touch. A block flush
 * with the top of a selection meets the strip under a bar drawn above it edge
 * to edge, and the sums that place the bar can leave a sliver of overlap there
 * that is not a block lying under the bar.
 */
const TOUCHING_PX = 0.5;

/**
 * The box the bar takes the pointer in, in the chrome's coordinates, where it
 * is placed: its own box, and the strip spanning the gap under a bar drawn
 * above its block, which is the bar's too (`block-toolbar.css`). Drawn
 * smaller by {@link TOUCHING_PX} on every side.
 */
function barReach(
  placement: BarPlacement,
  size: { readonly width: number; readonly height: number }
): Rect {
  const strip = placement.side === "above" ? TOOLBAR_GAP_PX : 0;
  return {
    x: placement.x + TOUCHING_PX,
    y: placement.y + TOUCHING_PX,
    width: size.width - 2 * TOUCHING_PX,
    height: size.height + strip - 2 * TOUCHING_PX,
  };
}

/**
 * Whether any part of the blocks `ids` the page shows lies within `reach`,
 * in the chrome's coordinates. Measured as the bar's own block is, and cut to
 * what their clipping ancestors leave visible, so a part a container clips
 * away lies under nothing.
 */
function anyPartWithin(
  bar: HTMLElement,
  reach: (size: { width: number; height: number }) => Rect,
  ids: readonly string[]
): boolean {
  const space = overlaySpaceOf(bar, CANVAS_ROOT_CLASS);
  if (space === null || ids.length === 0) return false;
  const box = reach(space.sizeOf(bar));
  return measuredPartsOf(space.root, ids).some(part => {
    const visible = visiblePartOf(part, space.root);
    if (visible === "hidden") return false;
    return overlaps(
      box,
      space.place(visible ?? canvasContentRect(part, space.root))
    );
  });
}

/** Whether any part of block `id` the page shows lies under the bar. */
function liesUnderBar(
  bar: HTMLElement,
  placement: BarPlacement,
  id: string
): boolean {
  return anyPartWithin(bar, size => barReach(placement, size), [id]);
}

/**
 * The page's blocks other than the selection: every one that is neither
 * selected, nor inside a selected one, nor around one. The blocks around
 * the selection are what a bar drawn above it always sits over (the band
 * that holds a paragraph), and those inside it are its own content.
 */
function otherBlocks(
  document: BlockDocument,
  selectedIds: readonly string[]
): string[] {
  const around = new Set(
    selectedIds.flatMap(id => pathTo(document, id).map(node => node.id))
  );
  // Parents are walked before what they hold, so a block inside a selected
  // one is known by its parent.
  const inside = new Set(selectedIds);
  const others: string[] = [];
  walkNodes(document.nodes, (node, parent) => {
    if (parent !== undefined && inside.has(parent.id)) inside.add(node.id);
    if (!inside.has(node.id) && !around.has(node.id)) others.push(node.id);
  });
  return others;
}

/**
 * Whether the bar, drawn at `at` (in the chrome's coordinates), would lie
 * over a block of the page other than the selection: a heading just above
 * the paragraph being typed in, say. Only the bar's own box counts, drawn
 * smaller by {@link TOUCHING_PX}: a block that meets it edge to edge is not
 * under it.
 */
export function coversAnotherBlock(
  bar: HTMLElement,
  at: { readonly x: number; readonly y: number },
  document: BlockDocument,
  selectedIds: readonly string[]
): boolean {
  return anyPartWithin(
    bar,
    size => barReach({ ...at, side: "below" }, size),
    otherBlocks(document, selectedIds)
  );
}

/**
 * Where the bar goes while it holds the text buttons, so that it covers no
 * block above the one being typed in: the words just written there, often
 * the page's heading, are what an author reads back while writing on.
 *
 * Above the block, where the bar is drawn anyway (`placed`), while that
 * covers no other block of the page (`covers`); just below the block, where
 * above would cover one and below is on screen, as a floating toolbar flips
 * to the other side of what it names when its own side has no room. Below
 * covers the next block, if there is one, which is not being read while the
 * words above it are written. Otherwise where it goes anyway.
 *
 * Kept apart from the measuring so the choice is read without a layout.
 * Below the block is the place `textToolbarPlace` flips to as well, by the
 * same sum: a change to one is a change to the other.
 */
export function clearOfBlockAbove(
  placed: BarPlacement,
  block: Rect,
  bar: { readonly width: number; readonly height: number },
  screen: { readonly top: number; readonly bottom: number },
  gap: number,
  covers: (at: { readonly x: number; readonly y: number }) => boolean
): BarPlacement {
  if (placed.side !== "above" || !covers(placed)) return placed;
  const y = block.y + block.height + gap;
  const onScreen = y >= screen.top && y + bar.height <= screen.bottom;
  return onScreen ? { x: placed.x, y, side: "below" } : placed;
}

/**
 * The hovered block, and whether it is one inside the selection that lies
 * under the bar (`covered`), as a block sticking out past the selection's box
 * can.
 *
 * Only asked of a block inside the selection, never the selection itself, and
 * only while the bar is drawn above the selection. A bar drawn inside its
 * corner, or pinned to the screen's top over a tall selection scrolled past
 * its own, sits over the selection's own content: every block at the top of
 * the selection lies under it without sticking out of anything, and letting
 * the pointer through there would leave the bar out of reach from inside the
 * selection. A child moving on its own while it stays hovered (a transition
 * still running) is measured again only when the bar is next placed.
 * Measured after the bar is placed, and again whenever it is placed anew, which
 * it is after every edit, scroll or zoom.
 */
export function useHoveredAgainstBar(
  bar: React.RefObject<HTMLElement | null>,
  selectedIds: readonly string[],
  document: BlockDocument,
  placement: BarPlacement | null
): { hovered: string | null; covered: boolean } {
  const hovered = useHoveredBlock();
  const asked =
    hovered !== null &&
    placement !== null &&
    placement.side === "above" &&
    !selectedIds.includes(hovered) &&
    withinSelection(document, hovered, selectedIds)
      ? hovered
      : null;
  const [covered, setCovered] = React.useState<string | null>(null);
  React.useLayoutEffect(() => {
    const element = bar.current;
    setCovered(
      asked !== null &&
        placement !== null &&
        element !== null &&
        liesUnderBar(element, placement, asked)
        ? asked
        : null
    );
  }, [bar, asked, placement]);
  return { hovered, covered: asked !== null && covered === asked };
}
