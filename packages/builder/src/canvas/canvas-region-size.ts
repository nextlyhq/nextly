/**
 * The room the canvas region gives the frame, measured as it changes.
 *
 * @module canvas-region-size
 */
import * as React from "react";

import { CANVAS_WELL } from "../shell-state";

import { roomInWell, type FrameSize } from "./canvas-width";
import { layoutParentOf } from "./geometry-dom";

/**
 * The room the region gives the frame: its CONTENT box, padding excluded,
 * less the well the stage keeps round the page on every side, or `undefined`
 * until it has been measured.
 *
 * The region rather than the stage, because the stage grows with a frame
 * zoomed past the region and the fit would then be measured against a box the
 * frame itself made larger.
 */
export function useRegionSize(
  stage: React.RefObject<HTMLElement | null>
): FrameSize | undefined {
  const [size, setSize] = React.useState<FrameSize | undefined>(undefined);
  React.useEffect(() => {
    // The nearest ancestor that lays the stage out, past boxless wrappers:
    // the block menu's trigger wraps the canvas in a `display: contents`
    // one, and an observer on it reports a size of zero.
    const region = layoutParentOf(stage.current);
    // From the region's own window, the realm of what it observes.
    const Sizes = region?.ownerDocument.defaultView?.ResizeObserver;
    if (region === null || typeof Sizes !== "function") return;
    const observer = new Sizes(entries => {
      const box = entries[0]?.contentRect;
      if (box === undefined) return;
      const room = roomInWell(box, CANVAS_WELL);
      setSize(current =>
        current?.width === room.width && current.height === room.height
          ? current
          : room
      );
    });
    observer.observe(region);
    return () => observer.disconnect();
  }, [stage]);
  return size;
}
