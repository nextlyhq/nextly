/**
 * The blocks inside a container whose own margin overrides its gap, for the
 * line the Layout section says beside the gap.
 *
 * Read from the canvas as it is drawn, through the canvas's own reading of
 * whose space a block's margin is (`gapReadingOf`), the one behind its
 * "Gap · from Section" label, so the panel and the canvas cannot disagree.
 *
 * @module gap-overrides
 */
import { findNode, type BlockDocument } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { useCanvasFrame } from "../../canvas/canvas-frame-context";
import { observeRenderedTree } from "../../canvas/rendered-tree";
import { gapReadingOf } from "../../canvas/spacing-gap";
import { layerLabel } from "../../panels/layers/layers";
import { markedElementOf } from "../../styles/style-subject";

import type { StyleFieldSurroundings } from "./style-field-surroundings";

/** No block's own margin overrides the gap. */
const NO_OVERRIDES: readonly string[] = [];

/**
 * The blocks inside a container whose own margin overrides its gap, named as
 * the Layers panel names them, as the canvas draws them now. Each block is
 * asked through the canvas's own reading of whose space its margin is, the
 * one behind the canvas's "Gap · from Section" label, so the panel and the
 * canvas cannot disagree. Only in block flow does a gap reach a block as its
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
      const element = markedElementOf(root, child.id);
      if (element === undefined) continue;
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
 * {@link gapOverridesIn} for the edited block, kept current: read after each
 * change to the page, the device or the state, once more on the next frame,
 * as the canvas may draw a change a frame after the panel, and whenever the
 * canvas draws blocks inside the container (one that loads later). `asked`
 * is false where the panel edits no block of the page.
 */
export function useGapOverrides(
  surroundings: StyleFieldSurroundings,
  asked: boolean
): readonly string[] {
  const canvas = useCanvasFrame().document;
  const { nodeId, editor, state, breakpoint } = surroundings;
  const [names, setNames] = React.useState<readonly string[]>(NO_OVERRIDES);
  React.useEffect(() => {
    const root = asked ? canvas?.body : undefined;
    const read = () => {
      const next =
        root == null
          ? NO_OVERRIDES
          : gapOverridesIn(root, editor.document, nodeId);
      setNames(current => (sameNames(current, next) ? current : next));
    };
    read();
    if (root == null) return;
    const container = markedElementOf(root, nodeId);
    const stop =
      container === undefined
        ? undefined
        : observeRenderedTree(container, read);
    // Guarded: a DOM without frames (a test's) still reads on the changes.
    const view = root.ownerDocument.defaultView;
    const frame =
      typeof view?.requestAnimationFrame === "function"
        ? view.requestAnimationFrame(read)
        : undefined;
    return () => {
      stop?.();
      if (frame !== undefined) view?.cancelAnimationFrame(frame);
    };
  }, [asked, canvas, nodeId, editor.document, state, breakpoint]);
  return names;
}
