/**
 * The blocks of a page as one answer holds them. A page can hold thousands of blocks and one answer
 * can't, so a page too large for it is shown in order from its first block, or from a block asked
 * for, and says for each place it stopped at which block comes next. Asked again from that block, the
 * answer goes on: every answer shows at least the block it starts from, so asking on always ends.
 *
 * A text longer than an answer is shown by its start and named, never left out unsaid.
 *
 * @module page-tools/page-parts
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";

/** The most characters, as JSON, the blocks of one answer take. */
const ROOM_FOR_BLOCKS = 40_000;

/** How much of a text too long for an answer is shown. */
const START_SHOWN = 1_000;

/** What naming one place that was stopped at takes. */
const ROOM_FOR_A_PLACE = 150;

/** Blocks that are not shown: where they are, how many, and the first of them. */
export interface LeftOut {
  readonly from: string;
  readonly in: string | null;
  readonly slot?: string;
  readonly blocks: number;
}

/** A text shown by its start alone. */
export interface CutText {
  readonly block: string;
  readonly at: string;
}

export interface PagePart {
  readonly nodes: BlockNode[];
  readonly leftOut: LeftOut[];
  readonly cut: CutText[];
}

/** Blocks beside each other, and where they are. */
export interface Siblings {
  readonly nodes: readonly BlockNode[];
  readonly in: string | null;
  readonly slot?: string;
}

/** The start of `text`, as a text too long to show is shown. */
export const startOf = (text: string): string =>
  `${text.slice(0, START_SHOWN)}…`;

/** Whether `given` is `stored` as an answer cut it, and no text somebody wrote. */
export const isCutOf = (given: unknown, stored: unknown): boolean =>
  typeof given === "string" &&
  typeof stored === "string" &&
  stored.length > START_SHOWN &&
  given === startOf(stored);

/** Whether `given` is all that is shown of props too many to show, and not somebody's own. */
export const isCutWhole = (given: unknown, stored: unknown): boolean =>
  typeof given === "object" &&
  given !== null &&
  Object.keys(given).length === 0 &&
  JSON.stringify(stored).length > ROOM_FOR_BLOCKS / 2;

/** The blocks from `id` on, among those beside it; none where the page has no such block. */
export function siblingsFrom(page: Siblings, id: string): Siblings | undefined {
  const at = page.nodes.findIndex(node => node.id === id);
  if (at >= 0) return { ...page, nodes: page.nodes.slice(at) };
  for (const node of page.nodes) {
    for (const [slot, nodes] of Object.entries(node.slots ?? {})) {
      const found = siblingsFrom({ nodes, in: node.id, slot }, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** How large each block is: as JSON, with what is in it and without, and how many blocks that is. */
interface Size {
  readonly whole: number;
  readonly own: number;
  readonly blocks: number;
}

function measured(
  nodes: readonly BlockNode[],
  sizes: Map<BlockNode, Size>
): void {
  for (const node of nodes) {
    const { slots, ...alone } = node;
    const own = JSON.stringify(alone).length;
    let whole = own;
    let blocks = 1;
    for (const [slot, inside] of Object.entries(slots ?? {})) {
      measured(inside, sizes);
      whole += slot.length + 8;
      for (const each of inside) {
        const size = sizes.get(each);
        whole += (size?.whole ?? 0) + 1;
        blocks += size?.blocks ?? 0;
      }
    }
    sizes.set(node, { whole, own, blocks });
  }
}

/** `value` with every text that is too long cut, each told by its place. */
function shortened(
  value: unknown,
  at: string,
  tell: (at: string) => void
): unknown {
  if (typeof value === "string") {
    if (value.length <= START_SHOWN) return value;
    tell(at);
    return startOf(value);
  }
  if (Array.isArray(value)) {
    return value.map((each, index) => shortened(each, `${at}[${index}]`, tell));
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      shortened(each, `${at}.${key}`, tell),
    ])
  );
}

/** As many of `siblings`, in order and each with what is in it, as `most` characters hold. */
export function partOf(
  siblings: Siblings,
  most: number = ROOM_FOR_BLOCKS
): PagePart {
  const sizes = new Map<BlockNode, Size>();
  measured(siblings.nodes, sizes);
  const leftOut: LeftOut[] = [];
  const cut: CutText[] = [];
  let room = most;

  /** A block that has to be shown and is larger than the room by itself. */
  const cutBlock = (alone: Omit<BlockNode, "slots">): BlockNode => {
    const cuts: CutText[] = [];
    const props = shortened(alone.props, "props", at =>
      cuts.push({ block: alone.id, at })
    ) as BlockNode["props"];
    if (JSON.stringify({ ...alone, props }).length <= most) {
      cut.push(...cuts);
      return { ...alone, props };
    }
    // Large by how much it holds, and not by one text: named as a whole.
    cut.push({ block: alone.id, at: "props" });
    return {
      id: alone.id,
      type: alone.type,
      version: alone.version,
      props: {},
    };
  };

  const shown = (
    { nodes, in: holder, slot }: Siblings,
    /** Whether nothing of the answer is shown yet, so the first block has to be. */
    isStart: boolean
  ): BlockNode[] => {
    const kept: BlockNode[] = [];
    for (const [at, node] of nodes.entries()) {
      const size = sizes.get(node);
      if (size === undefined) continue;
      if (size.whole <= room) {
        room -= size.whole;
        kept.push(node);
        continue;
      }
      const { slots, ...alone } = node;
      const isFirst = isStart && at === 0;
      if (size.own > room && !isFirst) {
        room -= ROOM_FOR_A_PLACE;
        leftOut.push({
          from: node.id,
          in: holder,
          ...(slot === undefined ? {} : { slot }),
          blocks: nodes
            .slice(at)
            .reduce((sum, each) => sum + (sizes.get(each)?.blocks ?? 0), 0),
        });
        break;
      }
      const own: BlockNode = size.own > room ? cutBlock(alone) : alone;
      room = Math.max(0, room - Math.min(size.own, room));
      const inside = Object.entries(slots ?? {}).flatMap(([name, held]) => {
        const some = shown({ nodes: held, in: node.id, slot: name }, false);
        // A slot none of whose blocks is shown isn't an empty one: `leftOut` names it.
        return some.length === 0 && held.length > 0
          ? []
          : [[name, some] as const];
      });
      kept.push(
        inside.length === 0
          ? own
          : { ...own, slots: Object.fromEntries(inside) }
      );
    }
    return kept;
  };

  return { nodes: shown(siblings, true), leftOut, cut };
}
