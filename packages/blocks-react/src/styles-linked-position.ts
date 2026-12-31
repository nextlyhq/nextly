/**
 * A linked Box, Card or Column's "Default" Position, compiled as Relative.
 *
 * Its stretched link is laid over the box it is positioned against, which is
 * the container only while the container is positioned. The link's own
 * stylesheet makes it Relative at no weight, so a Position the author sets
 * still wins; Absolute, Fixed and Sticky each keep the container the link's
 * frame, and "Default" (`static`), stored, is the one that would not: the
 * link's click area would reach past the card to whatever positioned block
 * holds it. So the page's compile reads a linked container's own Default as
 * Relative, on every device and in every state, and leaves its offsets and
 * overlap order as set. The stored page is not changed: unlink the container
 * and its Default is drawn as Default again.
 *
 * Applied to what is compiled, not to what is stored, so the published page,
 * a preview and the editor's canvas place the container the same way, and the
 * editor reads the Position in force from the same compile.
 *
 * @module styles-linked-position
 */
import {
  STYLE_STATES,
  type BlockDocument,
  type BlockNode,
  type NodeStyles,
  type StyleValue,
  type StyleValues,
} from "@nextlyhq/blocks-engine";

import { isStretchedLinkContainer } from "./blocks/container";
import type { BlockResolver } from "./resolver";

/** The Position a linked container is drawn with in place of Default. */
const LINKED_DEFAULT = "relative";

/** Whether a stored scheme is Default, read as the compiler reads a keyword. */
function isDefault(scheme: StyleValue | undefined): boolean {
  return typeof scheme === "string" && scheme.trim().toLowerCase() === "static";
}

/** One device's values with a Default scheme drawn as Relative, or as given. */
function positionedValues(values: StyleValues): StyleValues {
  const position = values.position;
  if (
    position === undefined ||
    typeof position !== "object" ||
    "$token" in position ||
    !isDefault(position.type)
  ) {
    return values;
  }
  return { ...values, position: { ...position, type: LINKED_DEFAULT } };
}

/** One state's devices with a Default scheme drawn as Relative, or as given. */
function positionedDevices<
  Devices extends Readonly<Record<string, StyleValues | undefined>>,
>(devices: Devices): Devices {
  let drawn: Devices | undefined;
  for (const [device, values] of Object.entries(devices)) {
    if (values === undefined) continue;
    const next = positionedValues(values);
    if (next !== values) drawn = { ...(drawn ?? devices), [device]: next };
  }
  return drawn ?? devices;
}

/** A node's styles with every Default scheme drawn as Relative, or as given. */
function positionedStyles(styles: NodeStyles): NodeStyles {
  let out: NodeStyles | undefined;
  // The states the compiler reads; a key outside them is compiled by none.
  for (const state of STYLE_STATES) {
    const devices = styles[state];
    if (devices === undefined) continue;
    const drawn = positionedDevices(devices);
    if (drawn !== devices) out = { ...(out ?? styles), [state]: drawn };
  }
  return out ?? styles;
}

/** The nodes with each linked container's Default drawn as Relative. */
function positionedNodes(
  nodes: readonly BlockNode[],
  blocks: BlockResolver
): BlockNode[] | undefined {
  let changed = false;
  const out = nodes.map(node => {
    const next = positionedNode(node, blocks);
    if (next !== node) changed = true;
    return next;
  });
  return changed ? out : undefined;
}

function positionedNode(node: BlockNode, blocks: BlockResolver): BlockNode {
  let next = node;
  if (
    node.styles !== undefined &&
    isStretchedLinkContainer(blocks.get(node.type), node.props)
  ) {
    const styles = positionedStyles(node.styles);
    if (styles !== node.styles) next = { ...next, styles };
  }
  if (node.slots !== undefined) {
    let slotsChanged = false;
    const slots: Record<string, BlockNode[]> = {};
    for (const [name, children] of Object.entries(node.slots)) {
      const drawn = positionedNodes(children, blocks);
      if (drawn !== undefined) slotsChanged = true;
      slots[name] = drawn ?? children;
    }
    if (slotsChanged) next = { ...next, slots };
  }
  return next;
}

/**
 * The document as the page's compile reads it: each linked container's own
 * Default Position drawn as Relative. The same document where none has one,
 * so a page without linked containers compiles from what it was handed.
 */
export function withLinkedContainersPositioned(
  document: BlockDocument,
  blocks: BlockResolver
): BlockDocument {
  const nodes = positionedNodes(document.nodes, blocks);
  return nodes === undefined ? document : { ...document, nodes };
}
