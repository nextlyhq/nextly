/**
 * A block made Absolute is placed against the nearest box above it that
 * frames it (a positioned one, or one with a transform, a filter or a size
 * container), which on most pages is the page itself: a badge meant for a card's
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
import { keywordOf, keywordsOf, resetsToInitial } from "./css-keyword";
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

/**
 * What a frame is decided from, by CSS name: a box's scheme, whether it
 * draws a box, and the other values that make it the frame of its absolutely
 * placed children while it stays unpositioned.
 */
const READ = {
  position: { property: "position", path: ["type"] },
  display: { property: "display", path: [] },
  transform: { property: "transform", path: [] },
  filter: { property: "filter", path: [] },
  "container-type": { property: "containerType", path: [] },
} as const;

type FrameProperty = keyof typeof READ;

/** What deciding on a frame reads about the page beyond the document. */
export interface FrameReading {
  /** Whether the author may change a block's design. */
  readonly writable: (id: string) => boolean;
  /**
   * What the cascade applies to a block in its Normal state, at each device,
   * by CSS property (`position`, `display`): its own values over a shared
   * style it wears and its block's defaults. Absent where no cascade is
   * compiled, and the block's own stored values are read instead.
   */
  readonly applied?:
    | ((id: string, cssProperty: FrameProperty) => readonly unknown[])
    | undefined;
}

/**
 * A box's own values for a property in its Normal state, one for each device
 * it stores values at: what is read where no cascade is compiled.
 */
function storedOnDevices(
  node: BlockNode,
  read: FrameProperty
): readonly unknown[] {
  const normal = node.styles?.base;
  // Read as untrusted, as every stored envelope is: a malformed state record
  // holds no value rather than throwing.
  if (normal === null || typeof normal !== "object") return [];
  return Object.keys(normal).map(device =>
    readStyleValue(node.styles, {
      state: "base",
      breakpoint: device,
      ...READ[read],
    })
  );
}

/** A box's values for a property on every device, as the reading has them. */
function onDevices(
  node: BlockNode,
  read: FrameProperty,
  reading: FrameReading
): readonly unknown[] {
  return reading.applied?.(node.id, read) ?? storedOnDevices(node, read);
}

/**
 * Whether a box draws no box of its own on some device, so it can be no
 * frame there: a `relative` written on it would frame nothing, and the
 * block would be placed against a box further up. Passed over on every
 * device, so the frame is the same box on each.
 */
function drawsNoBox(node: BlockNode, reading: FrameReading): boolean {
  return onDevices(node, "display", reading).some(
    display => display === "contents"
  );
}

/**
 * The box an absolutely placed block would be framed by: its parent, past any
 * that draw no box of their own (`display: contents`), or `undefined` at the
 * top of the page, where the page is its frame.
 */
function frameCandidate(
  document: BlockDocument,
  nodeId: string,
  reading: FrameReading
): BlockNode | undefined {
  let parent = locateNode(document.nodes, nodeId)?.parent;
  while (parent !== undefined && drawsNoBox(parent, reading)) {
    parent = locateNode(document.nodes, parent.id)?.parent;
  }
  return parent;
}

/**
 * What an edit making a block Absolute does to its parent: makes it the
 * frame (`framed`, with the write), or would, but the author may not change
 * it (`locked`), so the block is placed against a box further up.
 */
export type FrameWrite =
  | {
      readonly kind: "framed";
      readonly parent: BlockNode;
      readonly op: BuilderOp;
    }
  | { readonly kind: "locked"; readonly parent: BlockNode };

/**
 * Whether a `transform` or `filter` draws one, and so frames: anything but
 * `none`, however it is spelled (`\6e one`, `NONE`), and but a CSS-wide
 * keyword. `initial`, `unset` and `revert` put it back to `none`; `inherit`
 * takes the parent's, which can't be told here, and is read as no effect,
 * since writing a frame over one that frames already moves nothing, while
 * skipping it would leave the block framed further up. A value that is not
 * text, a variable, is read as one.
 */
function isEffect(value: unknown): boolean {
  if (value === undefined) return false;
  const keyword = keywordOf(value);
  if (keyword === undefined) return true;
  return (
    keyword !== "none" && keyword !== "inherit" && !resetsToInitial(keyword)
  );
}

/** Whether a container type is a size container, which contains its layout. */
function isSizeContainer(value: unknown): boolean {
  return keywordsOf(value).some(
    keyword => keyword === "size" || keyword === "inline-size"
  );
}

/**
 * Whether a box is its absolutely placed children's frame already, on any
 * device, by anything that styles it: positioned, or with a transform, a
 * filter or a size container, each of which frames them while the box stays
 * unpositioned. A value from a shared style or set for one device counts as
 * surely as its own, and a `relative` written over it would replace it or,
 * with offsets of its own, move the box.
 */
function framesAlready(parent: BlockNode, reading: FrameReading): boolean {
  const any = (read: FrameProperty, test: (value: unknown) => boolean) =>
    onDevices(parent, read, reading).some(test);
  return (
    any("position", scheme => POSITIONED.has(keywordOf(scheme) ?? scheme)) ||
    any("transform", isEffect) ||
    any("filter", isEffect) ||
    any("container-type", isSizeContainer)
  );
}

/**
 * What an edit that sets a block's scheme to Absolute does to its parent:
 * makes it Relative on every device, its frame, where it frames nothing on
 * any device yet; or `locked` where the author may not change it.
 * `undefined` for any other edit, a block at the top of the page, or a
 * parent that is its frame already.
 */
export function frameWriteFor(
  document: BlockDocument,
  nodeId: string,
  address: StyleAddress,
  value: StyleValue | null,
  reading: FrameReading
): FrameWrite | undefined {
  if (value !== "absolute" || !isScheme(address)) return undefined;
  const parent = frameCandidate(document, nodeId, reading);
  if (parent === undefined || framesAlready(parent, reading)) return undefined;
  // Its design is left as it is, and the panel says the block is not framed
  // by it.
  if (!reading.writable(parent.id)) return { kind: "locked", parent };
  const write = styleWriteOp(
    parent.id,
    parent.styles,
    { ...schemeAt(), property: "position", path: ["type"] },
    "relative"
  );
  return write.ok && write.op !== null
    ? { kind: "framed", parent, op: write.op }
    : undefined;
}
