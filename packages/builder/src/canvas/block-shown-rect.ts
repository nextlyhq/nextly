/**
 * Where a block is shown on the canvas, in the overlay's space: what the
 * canvas's plates over a block (a first-add chooser, a Menu's empty state)
 * are drawn at, measured one way for all of them.
 *
 * @module canvas/block-shown-rect
 */
import type { Rect } from "../geometry";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { nodeElement } from "./canvas-addressing";
import {
  layoutFragments,
  overlaySpaceOf,
  renderSkips,
  visiblePartOf,
} from "./geometry-dom";

/** A block's shown part, in overlay space, or `null` where none is shown. */
export function shownRectOf(
  layer: HTMLElement,
  nodeId: string
): { rect: Rect; element: Element; scale: number } | null {
  const space = overlaySpaceOf(layer, CANVAS_ROOT_CLASS);
  if (space === null) return null;
  const element = nodeElement(space.root, nodeId);
  // A block the canvas lays out nowhere has no place for a plate.
  if (element === null || layoutFragments(element) === 0) return null;
  if (renderSkips(element)) return null;
  const visible = visiblePartOf(element, space.root);
  if (visible === null || visible === "hidden") return null;
  return { rect: space.place(visible), element, scale: space.scale };
}

/** Two rectangles at the same place and size, or both not laid out. */
export function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}
