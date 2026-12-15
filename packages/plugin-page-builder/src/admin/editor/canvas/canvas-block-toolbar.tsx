"use client";

/**
 * The block's toolbar over the canvas, told what this author may be offered
 * by its text buttons.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/canvas/canvas-block-toolbar
 */
import { BlockToolbar } from "@nextlyhq/builder/shell";
import type { ComponentProps, JSX } from "react";

import { useMayUseCustomWordColours } from "../../settings/word-colours-client";

/** A component of its own, as the canvas region is drawn by a plain function. */
export function CanvasBlockToolbar(
  props: Pick<ComponentProps<typeof BlockToolbar>, "editor" | "hidden">
): JSX.Element {
  return (
    <BlockToolbar {...props} customWordColours={useMayUseCustomWordColours()} />
  );
}
