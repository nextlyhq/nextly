"use client";

/**
 * The preview a drag from a palette draws at the pointer: the row's mark and
 * name, so the author sees what they picked up while the drop line says
 * where it will land.
 *
 * Drawn beside the line, in the same layer and placed by the same mapping
 * (`overlaySpaceOf`), so it stays with the pointer at any zoom and over a
 * canvas drawn in a frame.
 *
 * Only while the block has somewhere to land. Over a place that refuses it
 * the refusal's own notice and the no-drop cursor speak, and a preview there
 * would say the block is about to land; off the canvas there is nothing to
 * aim at.
 *
 * `aria-hidden`, as the line is: a pointer drag describes itself to anyone
 * who can see it, the row's click is the route that needs no dragging, and a
 * keyboard move announces its own outcome through the editor's live region.
 *
 * @module drag-preview
 */

import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";

import type { Point } from "../geometry";
import { BlockIconMark } from "../shared/block-icon";

import { CANVAS_ROOT_CLASS } from "./canvas";
import type { DragSubject, InsertDragPreview } from "./canvas-drag-types";
import { useCanvasFrame } from "./canvas-frame-context";
import type { DropTarget } from "./drop-targets";
import { overlaySpaceOf } from "./geometry-dom";

/**
 * How far from the pointer the preview starts, in screen pixels, on both
 * axes: clear of the hand cursor's own shape, and near enough to read as
 * held by it.
 */
const DRAG_PREVIEW_OFFSET_PX = 12;

/**
 * The preview for one aim of a drag, or null where none is drawn: a drag
 * that is not from a palette, a row that named nothing to show, no place to
 * land, or a place that refuses the block.
 */
export function insertDragPreview(
  subject: DragSubject,
  at: Point,
  landing: {
    readonly target: DropTarget | null;
    readonly refused: boolean;
  }
): InsertDragPreview | null {
  if (subject.kind !== "insert" || subject.shown === undefined) return null;
  if (landing.target === null || landing.refused) return null;
  return { ...subject.shown, at };
}

/**
 * The preview itself, or nothing while there is none.
 *
 * Written to the element's style before paint, as the line is, because the
 * mapping needs the element in the document. Where the layer's right edge
 * leaves no room after the pointer, the preview sits before it instead, so
 * it is never cut off.
 */
export function DragPreview({
  preview,
}: {
  preview: InsertDragPreview | null | undefined;
}): React.JSX.Element | null {
  const chip = React.useRef<HTMLDivElement | null>(null);
  const at = preview?.at;
  // A zoom, or the frame's page arriving, moves the pointer's place on
  // screen while the point stays where it was, as it moves the line.
  const canvasFrame = useCanvasFrame();
  useIsomorphicLayoutEffect(() => {
    const element = chip.current;
    if (element === null || at === undefined) return;
    const space = overlaySpaceOf(element, CANVAS_ROOT_CLASS);
    const point =
      space === null ? at : space.place({ ...at, width: 0, height: 0 });
    const room = element.offsetParent?.clientWidth ?? 0;
    const width = element.offsetWidth;
    const after = point.x + DRAG_PREVIEW_OFFSET_PX;
    const before = room > 0 && after + width > room;
    element.style.left = `${String(
      before ? point.x - DRAG_PREVIEW_OFFSET_PX - width : after
    )}px`;
    element.style.top = `${String(point.y + DRAG_PREVIEW_OFFSET_PX)}px`;
  }, [at?.x, at?.y, canvasFrame]);

  if (preview === null || preview === undefined) return null;
  return (
    <div ref={chip} className="nx-drag-preview" aria-hidden="true">
      <BlockIconMark icon={preview.icon} size={14} />
      <span className="nx-drag-preview__label">{preview.label}</span>
    </div>
  );
}
