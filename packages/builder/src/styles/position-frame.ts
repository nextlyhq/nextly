/**
 * A block made Absolute is placed against the nearest box above it that
 * frames it (a positioned one, or one with a transform, a filter or a size
 * container), which on most pages is the page itself: a badge meant for a card's
 * corner lands in the page's. So choosing Absolute for a block whose parent
 * frames nothing also makes the parent Relative, its frame, in the same edit,
 * so one Undo takes both back. Device by device: where the parent frames on
 * some devices already (sticky on a phone, say), it is made Relative only on
 * the others, and what frames it on those is kept as it is.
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

import { keywordOf, keywordsOf, resetsToInitial } from "./css-keyword";
import { ownCascade } from "./plain-layout";
import {
  readStyleValue,
  styleWriteOps,
  type StyleAddress,
  type StyleWriteRequest,
} from "./style-values";

/** The schemes that make a box a frame its absolutely placed children sit in. */
const POSITIONED: ReadonlySet<unknown> = new Set([
  "relative",
  "absolute",
  "fixed",
  "sticky",
]);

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
   * Whether a block offers Position at all. One that doesn't keeps a stored
   * scheme only to clear it, so no frame is written on it. Absent, every
   * block is taken to offer it.
   */
  readonly offersPosition?: ((id: string) => boolean) | undefined;
  /** The devices the page's styles are written for, widest (the base) first. */
  readonly devices: readonly string[];
  /**
   * What the cascade applies to a block in its Normal state, one value for
   * each of `devices`, by CSS property: its own values over a shared style it
   * wears and its block's defaults. Absent where no cascade is compiled, and
   * the block's own stored values are read instead.
   */
  readonly applied?:
    | ((id: string, cssProperty: FrameProperty) => readonly unknown[])
    | undefined;
}

/** A box's own stored value for a property in its Normal state, at a device. */
function storedAt(
  node: BlockNode,
  read: FrameProperty,
  device: string
): unknown {
  return readStyleValue(node.styles, {
    state: "base",
    breakpoint: device,
    ...READ[read],
  });
}

/** A stored value as the text `ownCascade` carries, a variable as its JSON. */
function asText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * A box's values for a property on each device, as the reading has them:
 * the cascade's, or where there is none its own stored values cascading
 * across devices, widest first.
 */
function onDevices(
  node: BlockNode,
  read: FrameProperty,
  reading: FrameReading
): readonly unknown[] {
  const applied = reading.applied?.(node.id, read);
  if (applied !== undefined) return applied;
  const inForce = ownCascade<"value">(
    reading.devices,
    () => ({}),
    device => {
      const value = asText(storedAt(node, read, device));
      return value === undefined ? {} : { value };
    }
  );
  return reading.devices.map(device => inForce(device).value);
}

/**
 * Whether a box draws no box of its own on some device, so it can be no
 * frame there: a `relative` written on it would frame nothing, and the
 * block would be placed against a box further up. Passed over on every
 * device, so the frame is the same box on each.
 */
function drawsNoBox(node: BlockNode, reading: FrameReading): boolean {
  return onDevices(node, "display", reading).some(
    display => keywordOf(display) === "contents"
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
 * it (`locked`) or its block doesn't offer Position (`unoffered`), so the
 * block is placed against a box further up.
 */
export type FrameWrite =
  | {
      readonly kind: "framed";
      readonly parent: BlockNode;
      readonly op: BuilderOp;
    }
  | { readonly kind: "locked" | "unoffered"; readonly parent: BlockNode };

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

/** Whether a scheme positions a box: Relative, Absolute, Fixed or Sticky. */
function isPositioned(scheme: unknown): boolean {
  return POSITIONED.has(keywordOf(scheme) ?? scheme);
}

/**
 * Whether a box is its absolutely placed children's frame on each device, by
 * anything that styles it there: positioned, or with a transform, a filter
 * or a size container, each of which frames them while the box stays
 * unpositioned. A value from a shared style or set for one device counts as
 * surely as its own.
 */
function framesOnDevices(
  parent: BlockNode,
  reading: FrameReading
): readonly boolean[] {
  const at = (read: FrameProperty) => onDevices(parent, read, reading);
  const schemes = at("position");
  const transforms = at("transform");
  const filters = at("filter");
  const containers = at("container-type");
  return reading.devices.map(
    (_, index) =>
      isPositioned(schemes[index]) ||
      isEffect(transforms[index]) ||
      isEffect(filters[index]) ||
      isSizeContainer(containers[index])
  );
}

/**
 * The parent's own scheme writes that frame the block on every device while
 * changing nothing where it frames already.
 *
 * Walked widest first, as the page's styles are written: a value set for a
 * device holds on every narrower one until one of their own replaces it, and
 * a block's own value outranks a shared style's or its defaults'. So a device
 * that frames nothing gets `relative`, and a narrower device that framed by
 * something else gets back the scheme it had (`static` for none), where the
 * `relative` above it would otherwise reach it. Empty where nothing changes.
 */
function framePlan(
  parent: BlockNode,
  reading: FrameReading,
  frames: readonly boolean[]
): readonly StyleWriteRequest[] {
  const schemes = onDevices(parent, "position", reading);
  const writes: StyleWriteRequest[] = [];
  // The parent's own scheme in force so far, stored or about to be written:
  // the one that wins over every other tier's.
  let own: unknown = undefined;
  reading.devices.forEach((device, index) => {
    const stored = storedAt(parent, "position", device);
    if (stored !== undefined) own = stored;
    const now = own ?? schemes[index];
    const wanted = frames[index] ? (schemes[index] ?? "static") : "relative";
    if ((keywordOf(now) ?? "static") === (keywordOf(wanted) ?? wanted)) return;
    writes.push({
      address: {
        state: "base",
        breakpoint: device,
        property: "position",
        path: ["type"],
      },
      value: wanted as StyleValue,
    });
    own = wanted;
  });
  return writes;
}

/**
 * What an edit that sets a block's scheme to Absolute does to its parent:
 * makes it Relative, its frame, on each device where it frames nothing yet,
 * keeping whatever frames it on the others; or `locked` where the author may
 * not change it. `undefined` for any other edit, a block at the top of the
 * page, or a parent that frames it on every device already.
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
  if (parent === undefined) return undefined;
  const frames = framesOnDevices(parent, reading);
  if (frames.every(Boolean)) return undefined;
  // Its design is left as it is, and the panel says the block is not framed
  // by it.
  if (!reading.writable(parent.id)) return { kind: "locked", parent };
  // A Position its block doesn't offer is not authored through it.
  if (reading.offersPosition?.(parent.id) === false) {
    return { kind: "unoffered", parent };
  }
  const writes = framePlan(parent, reading, frames);
  const write = styleWriteOps(parent.id, parent.styles, writes);
  return write.ok && write.op !== null
    ? { kind: "framed", parent, op: write.op }
    : undefined;
}
