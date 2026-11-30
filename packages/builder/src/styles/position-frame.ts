/**
 * A block made Absolute is placed against the nearest positioned box above
 * it, which on most pages is the page itself: a badge meant for a card's
 * corner lands in the page's. So choosing Absolute for a block whose parent
 * is not positioned also makes the parent Relative, its frame, in the same
 * edit, so one Undo takes both back.
 *
 * Nothing new is stored: the frame is an ordinary `position: relative` on
 * the parent, as an author could set by hand.
 *
 * @module position-frame
 */
import {
  locateNode,
  type BlockDocument,
  type BlockNode,
  type StyleValue,
} from "@nextlyhq/blocks-engine";

import type { BuilderOp } from "../op-vocabulary";

import { BASE_BREAKPOINT } from "./breakpoints";
import {
  readStyleValue,
  styleWriteOp,
  type StyleAddress,
} from "./style-values";

/** The schemes that make a box a frame its absolutely placed children sit in. */
const POSITIONED: ReadonlySet<unknown> = new Set([
  "relative",
  "absolute",
  "fixed",
  "sticky",
]);

/** Where a box's own scheme is read and the frame is written: every device. */
function schemeAt(): Pick<StyleAddress, "state" | "breakpoint"> {
  return { state: "base", breakpoint: BASE_BREAKPOINT };
}

/** Whether an address is a block's position scheme. */
function isScheme(address: StyleAddress): boolean {
  return (
    address.property === "position" &&
    address.path.length === 1 &&
    address.path[0] === "type"
  );
}

/** A box's own scheme on every device, as stored, or `undefined`. */
function schemeOf(node: BlockNode): unknown {
  return readStyleValue(node.styles, {
    ...schemeAt(),
    property: "position",
    path: ["type"],
  });
}

/** Whether a box draws no box of its own, so it can be no frame. */
function drawsNoBox(node: BlockNode): boolean {
  return (
    readStyleValue(node.styles, {
      ...schemeAt(),
      property: "display",
      path: [],
    }) === "contents"
  );
}

/**
 * The box an absolutely placed block would be framed by: its parent, past any
 * that draw no box of their own (`display: contents`), or `undefined` at the
 * top of the page, where the page is its frame.
 */
function frameCandidate(
  document: BlockDocument,
  nodeId: string
): BlockNode | undefined {
  let parent = locateNode(document.nodes, nodeId)?.parent;
  while (parent !== undefined && drawsNoBox(parent)) {
    parent = locateNode(document.nodes, parent.id)?.parent;
  }
  return parent;
}

/** The parent an edit makes a block's frame, and the write that does it. */
export interface FrameWrite {
  readonly parent: BlockNode;
  readonly op: BuilderOp;
}

/**
 * The write that makes a block's parent its frame, when an edit sets the
 * block's scheme to Absolute and the parent is not positioned already:
 * `relative` on the parent, on every device. `undefined` for any other edit,
 * a block at the top of the page, a parent already positioned, or one the
 * author may not change (`writable`), whose design is left as it is.
 */
export function frameWriteFor(
  document: BlockDocument,
  nodeId: string,
  address: StyleAddress,
  value: StyleValue | null,
  writable: (id: string) => boolean
): FrameWrite | undefined {
  if (value !== "absolute" || !isScheme(address)) return undefined;
  const parent = frameCandidate(document, nodeId);
  if (parent === undefined) return undefined;
  if (POSITIONED.has(schemeOf(parent)) || !writable(parent.id)) {
    return undefined;
  }
  const write = styleWriteOp(
    parent.id,
    parent.styles,
    { ...schemeAt(), property: "position", path: ["type"] },
    "relative"
  );
  return write.ok && write.op !== null ? { parent, op: write.op } : undefined;
}
