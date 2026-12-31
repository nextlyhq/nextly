/**
 * What the parts of one change share as it is carried over (`carry-over.ts`, `carry-line.ts`).
 *
 * @module domains/rich-text/carrying
 */

import type { RichTextNode } from "@nextlyhq/blocks-engine";
import { isPlainRecord } from "@nextlyhq/blocks-engine/format";

import type { AlignWork } from "./align-within";
import { blockLooks, type LossCount, nodeLooks } from "./looks";

/** What one change keeps between its blocks. */
export interface Carrying {
  /** The nodes placeholders stand for, which are never opened. */
  readonly kept: ReadonlySet<unknown>;
  readonly losses: LossCount;
  /** A number for each kept node, so that a block's key can name it. */
  readonly names: Map<unknown, number>;
  /**
   * New blocks whose Markdown is that of a stored one, sign for sign, each
   * with a stored block it is compared as. They say the same whatever else a
   * reader could have written for them.
   */
  readonly unchanged: ReadonlyMap<RichTextNode, RichTextNode>;
  /** Stored images whose settings a new one has. */
  readonly placed: Set<unknown>;
  readonly work: AlignWork;
}

export function childrenOf(node: RichTextNode): readonly RichTextNode[] {
  return Array.isArray(node.children) ? node.children : [];
}

/** The fields the Markdown of each kind says, which the new text decides. */
export const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  heading: ["tag"],
  list: ["listType", "start", "tag"],
  listitem: ["checked", "value", "indent"],
  code: ["language"],
  image: ["src", "altText", "title", "caption"],
};

/** A stored node with the fields the Markdown says as the new text has them. */
export function withWritten(
  before: RichTextNode,
  after: RichTextNode
): RichTextNode {
  const node: RichTextNode = { ...before };
  for (const field of WRITTEN[after.type] ?? []) {
    if (after[field] === undefined) delete node[field];
    else node[field] = after[field];
  }
  return node;
}

/** An image read from Markdown with the settings of the stored one it stands for. */
export function carryImage(
  before: RichTextNode,
  after: RichTextNode,
  { losses, placed }: Carrying
): RichTextNode {
  if (before.src !== after.src) {
    // A size belongs to the picture that was there.
    losses.add(before, blockLooks(before));
    return after;
  }
  placed.add(before);
  return withWritten(before, after);
}

/** Counts every look of nodes that are gone. */
export function loseAll(
  nodes: readonly RichTextNode[],
  { kept, losses }: Carrying
): void {
  const stack = [...nodes];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!isPlainRecord(node) || kept.has(node)) continue;
    losses.add(node, nodeLooks(node));
    for (const child of childrenOf(node)) stack.push(child);
  }
}
