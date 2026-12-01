"use client";

/**
 * What the canvas draws the page with, handed to the editor's other views
 * that draw the site's look away from the page: the site's sheet, the
 * renderer's inputs, the page itself and the canvas's root.
 *
 * The canvas is the one place those inputs meet. A view drawing a style on
 * a stand-in block (a text style at each device, the site's whole kit) reads
 * them here rather than having each host thread them to it as props, so it
 * draws with exactly what the canvas draws with, and redraws as soon as the
 * canvas does: a value edited in Design reaches both at once.
 *
 * Kept by the shell, beside the canvas, for as long as the editor is open.
 * Nothing here is stored or sent anywhere.
 *
 * @module style-guide/canvas-inputs
 */

import type { BlockDocument } from "@nextlyhq/blocks-engine";
import * as React from "react";

import type { CanvasProps } from "../canvas/canvas-props";

/** What the canvas draws the page with. */
export interface CanvasInputs {
  /** The page the canvas draws, whose blocks say what a style is worn by. */
  readonly document: BlockDocument;
  /** The site's sheet: its variables, fonts, styles and breakpoints. */
  readonly siteStyles: CanvasProps["siteStyles"];
  /** The renderer's other inputs: the style context, the host's policy. */
  readonly render: CanvasProps["render"];
  /**
   * The canvas's root, inside the frame the page is drawn in, whose sheets,
   * mode and width a sample copies.
   */
  readonly canvasRoot: HTMLElement;
}

interface CanvasInputsSlot {
  readonly inputs: CanvasInputs | undefined;
  readonly publish: (inputs: CanvasInputs | undefined) => void;
}

/** Outside a shell: nothing published, and nowhere to publish to. */
const NO_SLOT: CanvasInputsSlot = {
  inputs: undefined,
  publish: () => undefined,
};

const CanvasInputsContext = React.createContext<CanvasInputsSlot>(NO_SLOT);

/**
 * What the canvas draws the page with, or nothing while no canvas is drawn
 * (before it mounts, or in a host with no canvas).
 *
 * @experimental Settles with the views that draw the site's look.
 */
export function useCanvasInputs(): CanvasInputs | undefined {
  return React.useContext(CanvasInputsContext).inputs;
}

/**
 * The place the canvas hands its inputs to, around the editor's regions.
 * The state is kept here, apart from the shell's own, so a canvas redrawn
 * with new inputs redraws only the views that read them.
 */
export function CanvasInputsHost({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [inputs, publish] = React.useState<CanvasInputs | undefined>(
    undefined
  );
  const slot = React.useMemo(() => ({ inputs, publish }), [inputs]);
  return (
    <CanvasInputsContext.Provider value={slot}>
      {children}
    </CanvasInputsContext.Provider>
  );
}

/**
 * Hands the canvas's inputs over while it is drawn, again whenever one of
 * them changes, and takes them back as it goes. Called by the canvas.
 */
export function usePublishCanvasInputs(
  root: React.RefObject<HTMLElement | null>,
  document: BlockDocument,
  siteStyles: CanvasProps["siteStyles"],
  render: CanvasProps["render"]
): void {
  const { publish } = React.useContext(CanvasInputsContext);
  React.useEffect(() => {
    const canvasRoot = root.current;
    if (canvasRoot === null) return;
    publish({ document, siteStyles, render, canvasRoot });
  }, [publish, root, document, siteStyles, render]);
  // Taken back once, as the canvas goes, rather than between two changes,
  // which would draw every reader without inputs for a moment.
  React.useEffect(() => () => publish(undefined), [publish]);
}
