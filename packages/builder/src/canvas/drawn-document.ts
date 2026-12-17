/**
 * The document the canvas draws a page or a region from, kept on screen
 * while a block's new output is on its way.
 *
 * A block whose output arrives after a promise (a Button resolving its link
 * or icon, an Image, an Icon, an Embed, a list of entries) runs again when
 * what it holds changes, and the renderer's boundary around it hides what it
 * drew (`display: none`, or the waiting mark a region draws) until the new
 * output arrives: the block left the canvas for a few frames on every change
 * of its settings. So an edit that changes such a block, and keeps the
 * document's blocks where they are, is drawn as a deferred value: React draws
 * it again with the edit in the background, and keeps what it drew on screen
 * until that render is ready rather than hiding it, which is React's own way
 * of showing the old content while new content loads (`useDeferredValue`).
 *
 * Every other edit is drawn at once, with no background render behind it: a
 * background render starts again on each newer value, so a drag on a slow
 * machine would be drawn only once the pointer rested; and the canvas
 * selects, marks and scrolls to a block added or moved by its element
 * straight after the edit, so the element has to be there.
 *
 * @module drawn-document
 */
import type {
  AnyBlockDefinition,
  BlockDocument,
  BlockNode,
} from "@nextlyhq/blocks-engine";
import type { BlockResolver } from "@nextlyhq/blocks-react";
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import { useDeferredValue, useRef } from "react";

/**
 * Whether a block's output arrives after a promise: its render is an `async`
 * function, as a Button's and an Image's are. Asked by the function's
 * constructor, which every `async` function shares. A render that returns a
 * promise from a plain function is not told apart, and is drawn at once.
 */
function drawsLater(definition: AnyBlockDefinition | undefined): boolean {
  return definition?.render.constructor.name === "AsyncFunction";
}

/**
 * How one document's blocks differ from another's: `"blocks"` where a block
 * was added, removed or moved; `"waits"` where only what blocks hold changed
 * and a block whose output arrives after a promise is among those changed;
 * `"held"` where only what other blocks hold changed, or nothing did.
 *
 * @internal
 */
export type Difference = "blocks" | "waits" | "held";

/** The larger of two differences: `blocks` over `waits` over `held`. */
function larger(one: Difference, other: Difference): Difference {
  if (one === "blocks" || other === "blocks") return "blocks";
  return one === "waits" || other === "waits" ? "waits" : "held";
}

/**
 * How two lists of blocks differ. A block left as it was keeps its object in
 * the next document, so only the branches an edit changed are walked; a
 * container on such a branch is a new object around its unchanged blocks.
 *
 * @internal
 */
export function differenceOf(
  before: readonly BlockNode[] | undefined,
  after: readonly BlockNode[] | undefined,
  blocks: BlockResolver
): Difference {
  if (before === after) return "held";
  if (before === undefined || after === undefined) return "blocks";
  if (before.length !== after.length) return "blocks";
  let found: Difference = "held";
  for (const [index, node] of before.entries()) {
    found = larger(found, nodeDifference(node, after[index], blocks));
    if (found === "blocks") return found;
  }
  return found;
}

/** How one block differs from the block in its place in the next document. */
function nodeDifference(
  node: BlockNode,
  other: BlockNode | undefined,
  blocks: BlockResolver
): Difference {
  if (other === node) return "held";
  if (other === undefined || other.id !== node.id) return "blocks";
  if (other.type !== node.type) return "blocks";
  const own = drawsLater(blocks.get(other.type)) ? "waits" : "held";
  return larger(own, slotsDifference(node.slots, other.slots, blocks));
}

/** How a block's slots differ, slot by slot. */
function slotsDifference(
  before: BlockNode["slots"],
  after: BlockNode["slots"],
  blocks: BlockResolver
): Difference {
  const names = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  let found: Difference = "held";
  for (const name of names) {
    found = larger(found, differenceOf(before?.[name], after?.[name], blocks));
    if (found === "blocks") return found;
  }
  return found;
}

/**
 * The document to draw for `document`: the one drawn last while an edit
 * waits on a block's new output, else `document` itself. See the module.
 */
export function useDrawnDocument(
  document: BlockDocument,
  blocks: BlockResolver
): BlockDocument {
  // The document last drawn, noted once a draw is committed.
  const drawn = useRef(document);
  const waits =
    drawn.current !== document &&
    differenceOf(drawn.current.nodes, document.nodes, blocks) === "waits";
  // Deferred only while an edit waits: the value given is otherwise
  // `undefined`, so React has nothing to draw again behind an edit that
  // doesn't wait. Once a waiting edit is drawn, one background render takes
  // the value back to `undefined`, drawing nothing new.
  const late = useDeferredValue(waits ? document : undefined);
  const shown = !waits || late === document ? document : drawn.current;
  useIsomorphicLayoutEffect(() => {
    drawn.current = shown;
  });
  return shown;
}
