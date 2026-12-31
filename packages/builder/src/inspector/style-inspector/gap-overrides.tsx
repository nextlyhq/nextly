/**
 * The blocks inside a container whose own margin overrides its gap, for the
 * line the Layout section says beside the gap.
 *
 * Read from the canvas as it is drawn, through the canvas's own reading of
 * whose space a block's margin is (`gapReadingOf`), the one behind its
 * "Gap · from Section" label, so the two answer by one rule.
 *
 * @module gap-overrides
 */
import { findNode, type BlockDocument } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { nodeElement } from "../../canvas/canvas-addressing";
import { useCanvasFrame } from "../../canvas/canvas-frame-context";
import {
  observeCanvasResize,
  observeRenderedTree,
} from "../../canvas/rendered-tree";
import { gapReadingOf } from "../../canvas/spacing-gap";
import { ownMarginOverridesGap } from "../../glossary/words";
import { layerLabel } from "../../panels/layers/layers";

import type { StyleFieldSurroundings } from "./style-field-surroundings";

/** No block's own margin overrides the gap. */
const NO_OVERRIDES: readonly string[] = [];

/**
 * The blocks inside a container whose own margin overrides its gap, as the
 * canvas draws them now, each by the name its author gave it, else by what
 * kind of block it is. Each is asked through the canvas's own reading of
 * whose space its margin is. Only in block flow does a gap reach a block as its
 * margin; laid out flex or grid, a margin adds to the gap and overrides
 * nothing, and no block is named.
 */
function gapOverridesIn(
  root: HTMLElement,
  document: BlockDocument,
  nodeId: string
): readonly string[] {
  const node = findNode(document.nodes, nodeId);
  if (node === undefined) return NO_OVERRIDES;
  const names: string[] = [];
  for (const children of Object.values(node.slots ?? {})) {
    for (const child of children) {
      const element = nodeElement(root, child.id);
      if (element === null) continue;
      const reading = gapReadingOf(element);
      if (reading.kind === "own" && reading.ownerId === nodeId) {
        names.push(layerLabel(child));
      }
    }
  }
  return names.length === 0 ? NO_OVERRIDES : names;
}

/** Whether two lists of names say the same thing. */
function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

/**
 * What `read` makes of the canvas, kept current: read after each change to
 * the page, the device or the state, once more on the next frame, as the
 * canvas may draw a change a frame after the panel, whenever the canvas
 * draws blocks inside the element `watched` names (one that loads later),
 * and whenever the canvas is resized. `asked` is false where the panel edits
 * no block of the page, and `empty` is read then. A reading the same as the
 * last by `same` keeps the last, so the panel does not draw again for it.
 */
export function useCanvasReading<T>({
  surroundings,
  asked,
  empty,
  read: readFrom,
  watched,
  same,
}: {
  surroundings: StyleFieldSurroundings;
  asked: boolean;
  empty: T;
  read: (root: HTMLElement) => T;
  watched: (root: HTMLElement) => Element | null;
  same: (a: T, b: T) => boolean;
}): T {
  const canvas = useCanvasFrame().document;
  const { editor, state, breakpoint } = surroundings;
  const [reading, setReading] = React.useState<T>(empty);
  // Held in refs, so a caller's inline functions start no new watch.
  const latest = React.useRef({ readFrom, watched, same, empty });
  latest.current = { readFrom, watched, same, empty };
  React.useEffect(() => {
    const root = asked ? canvas?.body : undefined;
    const read = () => {
      const { readFrom: from, same: alike, empty: none } = latest.current;
      const next = root == null ? none : from(root);
      setReading(current => (alike(current, next) ? current : next));
    };
    read();
    if (root == null) return;
    const container = latest.current.watched(root);
    const stop =
      container === null ? undefined : observeRenderedTree(container, read);
    // And on a resize of the canvas, whose width a media or container query
    // can answer by turning the container to flex or grid, or changing a
    // block's margin, with no element added or re-marked.
    const stopSizes = observeCanvasResize(root, read);
    // Guarded: a DOM without frames (a test's) still reads on the changes.
    const view = root.ownerDocument.defaultView;
    const frame =
      typeof view?.requestAnimationFrame === "function"
        ? view.requestAnimationFrame(read)
        : undefined;
    return () => {
      stop?.();
      stopSizes();
      if (frame !== undefined) view?.cancelAnimationFrame(frame);
    };
  }, [asked, canvas, surroundings.nodeId, editor.document, state, breakpoint]);
  return reading;
}

/** {@link gapOverridesIn} for the edited block, kept current. */
function useGapOverrides(
  surroundings: StyleFieldSurroundings,
  asked: boolean
): readonly string[] {
  const { nodeId, editor } = surroundings;
  return useCanvasReading({
    surroundings,
    asked,
    empty: NO_OVERRIDES,
    read: root => gapOverridesIn(root, editor.document, nodeId),
    watched: root => nodeElement(root, nodeId),
    same: sameNames,
  });
}

/**
 * The line under a container's gap that names the blocks inside it whose own
 * margin overrides that gap; nothing where there are none. `asked` is as
 * {@link useGapOverrides} takes it.
 */
export function GapOverridesLine({
  surroundings,
  asked,
}: {
  surroundings: StyleFieldSurroundings;
  asked: boolean;
}): React.JSX.Element | null {
  const overrides = useGapOverrides(surroundings, asked);
  if (overrides.length === 0) return null;
  return (
    <p className="nx-inspector__hint" data-control="gap-overrides">
      {ownMarginOverridesGap(overrides)}
    </p>
  );
}
