/**
 * An entry's frame cut where the entry's own design goes: the part drawn
 * above it and the part drawn below it, for the page editor to draw around
 * the design an author edits.
 *
 * The site draws the entry's design where the frame's FIRST Entry content
 * block sits (`composeEntryContent`), so the cut is made there and nowhere
 * else. Every block before it in document order is the top, every block
 * after it the bottom. A block holding it (a section around it, say) is
 * drawn in both parts with only its own blocks on that side, and is left out
 * of a part where it would hold nothing, since it is there only to hold the
 * Entry content block. A part with no blocks is not drawn at all.
 *
 * Where the frame has no Entry content block, or its first one draws another
 * field than the one edited, the site draws the frame without this design:
 * the whole frame is then the top, and `placed` says the design is not shown.
 *
 * Pure: it reads the stored document as the database answered it and copies
 * nothing it does not change.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/entry-frame
 */
import {
  entryContentFieldOf,
  entryContentPlacements,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

/** A frame cut around the entry's own design. */
export interface EntryFrameParts {
  /** What is drawn above the design, or null for nothing. */
  readonly before: BlockDocument | null;
  /** What is drawn below the design, or null for nothing. */
  readonly after: BlockDocument | null;
  /**
   * Whether the site draws the edited field inside the frame: false where
   * the frame has no Entry content block, or its first draws another field.
   */
  readonly placed: boolean;
}

/** Nothing to draw around the design. */
const NO_FRAME: EntryFrameParts = { before: null, after: null, placed: false };

/** One side of the cut, and whether the cut was met in it. */
interface Cut {
  readonly before: BlockNode[];
  readonly after: BlockNode[];
  readonly met: boolean;
}

/** Whether `value` is a record, as a stored document's parts are read. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `nodes` cut at `at`, the Entry content node itself: the blocks before it,
 * the blocks after it, each container holding it split by its slots.
 */
function cutAt(nodes: readonly BlockNode[], at: unknown): Cut {
  const before: BlockNode[] = [];
  const after: BlockNode[] = [];
  let met = false;
  for (const node of nodes) {
    // A stored document is whatever the database answered: a block that is
    // not a record draws nothing, here as on the site.
    if (!isRecord(node)) continue;
    if (met) {
      after.push(node);
      continue;
    }
    if (node === at) {
      met = true;
      continue;
    }
    const inner = cutSlots(node, at);
    if (inner === undefined) {
      before.push(node);
      continue;
    }
    met = true;
    if (inner.before !== undefined) before.push(inner.before);
    if (inner.after !== undefined) after.push(inner.after);
  }
  return { before, after, met };
}

/**
 * `node` cut at `at` where one of its slots holds it: the node with only the
 * blocks before the cut, and the node with only those after, each left out
 * where it would hold nothing. `undefined` where no slot of it holds `at`.
 */
function cutSlots(
  node: BlockNode,
  at: unknown
): { before?: BlockNode; after?: BlockNode } | undefined {
  if (!isRecord(node.slots)) return undefined;
  const before: Record<string, BlockNode[]> = {};
  const after: Record<string, BlockNode[]> = {};
  let met = false;
  for (const [name, children] of Object.entries(node.slots)) {
    if (!Array.isArray(children)) continue;
    if (met) {
      after[name] = children;
      before[name] = [];
      continue;
    }
    const cut = cutAt(children, at);
    before[name] = cut.before;
    after[name] = cut.after;
    met = cut.met;
  }
  if (!met) return undefined;
  const holds = (slots: Record<string, BlockNode[]>): boolean =>
    Object.values(slots).some(children => children.length > 0);
  return {
    ...(holds(before) ? { before: { ...node, slots: before } } : {}),
    ...(holds(after) ? { after: { ...node, slots: after } } : {}),
  };
}

/** A part of the frame as a document of its own, or null for no blocks. */
function partOf(
  frame: BlockDocument,
  nodes: readonly BlockNode[]
): BlockDocument | null {
  // The frame's own settings kept, its page styles and code among them, as
  // the site keeps them when it composes the entry into the frame.
  return nodes.length === 0 ? null : { ...frame, nodes: [...nodes] };
}

/**
 * A stored frame read as a block document, or null for a value that is not
 * one: a record holding a list of blocks.
 */
export function frameDocumentOf(document: unknown): BlockDocument | null {
  return isRecord(document) && Array.isArray(document.nodes)
    ? (document as unknown as BlockDocument)
    : null;
}

/** The whole frame above the design, which the site does not draw in it. */
function whole(frame: BlockDocument): EntryFrameParts {
  return { before: partOf(frame, frame.nodes), after: null, placed: false };
}

/**
 * The frame `document` cut where the site draws the entry's `field`, for
 * the editor to draw above and below the design. Nothing for a value that is
 * not a block document.
 */
export function entryFrameParts(
  document: unknown,
  field: string
): EntryFrameParts {
  const frame = frameDocumentOf(document);
  if (frame === null) return NO_FRAME;
  const [first] = entryContentPlacements(frame.nodes);
  if (first === undefined || entryContentFieldOf(first.node) !== field) {
    return whole(frame);
  }
  const cut = cutAt(frame.nodes, first.node);
  if (!cut.met) return whole(frame);
  return {
    before: partOf(frame, cut.before),
    after: partOf(frame, cut.after),
    placed: true,
  };
}
