/**
 * A page as it is stored beside the page as this site shows it to whoever reads it. The two are one
 * unless a read hook of the site's hides blocks, adds some, wraps some in its own or puts them in
 * another order.
 *
 * Who changes a page knows it as it is shown. So a block that is hidden is none to them, in what they
 * ask and in what they are told; one the site adds is none to store; and a place they count is found
 * among the blocks that are stored.
 *
 * @module page-tools/shown
 */
import {
  isPlainRecord,
  sameStoredValue,
  walkNodes,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

import type { PageProblem } from "./change-shapes";
import { partsLeftOut } from "./page-parts";

type Blocks = ReadonlyMap<string, BlockNode>;

/** The two sides of a page. */
export interface Sides {
  /** The blocks as they are stored, and as they are shown, by ID. */
  readonly storedBlocks: Blocks;
  readonly shownBlocks: Blocks;
  readonly shown: BlockDocument;
  /** The IDs of the stored blocks that are not shown. */
  readonly hidden: ReadonlySet<string>;
  /** Whether those that are shown stand otherwise than they are stored, whatever is around them. */
  readonly isRearranged: boolean;
}

/** Every block of a page, by its ID. */
export function byId(nodes: BlockNode[]): Map<string, BlockNode> {
  const found = new Map<string, BlockNode>();
  walkNodes(nodes, node => {
    if (typeof node.id === "string") found.set(node.id, node);
  });
  return found;
}

const insideOf = ({ slots }: Pick<BlockNode, "slots">): BlockNode[] =>
  Object.values(slots ?? {}).flatMap(held => (Array.isArray(held) ? held : []));

/** The IDs of `nodes` as they stand, with what a block that isn't among `both` holds in its place. */
const arrangement = (nodes: readonly BlockNode[], both: Blocks): unknown[] =>
  nodes.flatMap(node =>
    both.has(node.id)
      ? [
          [
            node.id,
            Object.entries(node.slots ?? {})
              .map(([slot, held]) => [slot, arrangement(held, both)] as const)
              .filter(([, held]) => held.length > 0)
              .sort(([a], [b]) => (a < b ? -1 : 1)),
          ],
        ]
      : arrangement(insideOf(node), both)
  );

/** The sides of the page stored as `before`, which this site shows as `shown`. */
export function sidesOf(before: BlockDocument, shown: BlockDocument): Sides {
  const [storedBlocks, shownBlocks] = [byId(before.nodes), byId(shown.nodes)];
  const hidden = new Set(
    [...storedBlocks.keys()].filter(id => !shownBlocks.has(id))
  );
  const both = new Map([...storedBlocks].filter(([id]) => shownBlocks.has(id)));
  const [is, was] = [before, shown].map(({ nodes }) =>
    arrangement(nodes, both)
  );
  return {
    storedBlocks,
    shownBlocks,
    shown,
    hidden,
    isRearranged: !sameStoredValue(is, was),
  };
}

/** Whether the site adds the block `id` when the page is read: it is shown, and none is stored. */
export const isOfTheSite = (
  id: string,
  { storedBlocks, shownBlocks }: Sides
): boolean => shownBlocks.has(id) && !storedBlocks.has(id);

/** Whether `node` is hidden, or holds a block that is. */
export function holdsHidden(node: BlockNode, { hidden }: Sides): boolean {
  let isFound = false;
  if (hidden.size > 0) {
    walkNodes([node], ({ id }) => {
      if (hidden.has(id)) isFound = true;
    });
  }
  return isFound;
}

/** Whether `given` is a block that the site adds, as it was shown: whoever sends it didn't change it. */
function isAsAdded(
  given: unknown,
  sides: Sides
): given is Record<string, unknown> & { id: string } {
  if (!isPlainRecord(given) || typeof given.id !== "string") return false;
  if (!isOfTheSite(given.id, sides)) return false;
  const shown = sides.shownBlocks.get(given.id);
  if (shown === undefined) return false;
  const was: Readonly<Record<string, unknown>> = { ...shown };
  const leftOut = partsLeftOut(shown);
  return Object.entries(given).every(
    ([name, part]) =>
      // CSS isn't shown, and the blocks in it are looked at by themselves.
      name === "customCss" ||
      name === "slots" ||
      sameStoredValue(part, was[name]) ||
      // Too large for a read, which shows none.
      (name === "props" &&
        leftOut.includes(name) &&
        isPlainRecord(part) &&
        Object.keys(part).length === 0)
  );
}

/**
 * The blocks of `given` that are for the page: of each one the site adds and nobody changed, those it
 * holds in its place. Looked for no deeper than `depth`, as deep as a page may be.
 */
export function withoutAdded(
  given: readonly unknown[],
  sides: Sides,
  depth: number
): unknown[] {
  if (sides.shownBlocks.size === 0 || depth <= 0) return [...given];
  return given.flatMap(each => {
    if (!isAsAdded(each, sides)) return [each];
    const slots = isPlainRecord(each.slots) ? Object.values(each.slots) : [];
    return withoutAdded(
      slots.flatMap(held => (Array.isArray(held) ? (held as unknown[]) : [])),
      sides,
      depth - 1
    );
  });
}

/** One block of a list as it is shown, and how far into the stored list it reaches. */
interface Seat {
  readonly id: string;
  after: number;
}

/**
 * Where in `siblings`, a list as it is stored now, a block comes that has `index` blocks before it in
 * the list as it is shown: `listed`, the blocks the page showed there, those the site adds among them.
 * A block that is hidden is not counted, and one of the site's counts as the stored blocks in it. Past
 * the last one is the end.
 */
export function placeAmong(
  siblings: readonly BlockNode[],
  listed: readonly BlockNode[],
  index: number,
  { storedBlocks, hidden }: Sides
): number {
  const shownIn = new Map<string, string>();
  const reach = (nodes: readonly BlockNode[], by?: string): void => {
    for (const node of nodes) {
      if (storedBlocks.has(node.id)) shownIn.set(node.id, by ?? node.id);
      else reach(insideOf(node), by ?? node.id);
    }
  };
  reach(listed);

  const seats: Seat[] = [];
  for (const [at, { id }] of siblings.entries()) {
    if (hidden.has(id)) continue;
    const as = shownIn.get(id) ?? id;
    const seat = seats.find(each => each.id === as);
    if (seat === undefined) seats.push({ id: as, after: at + 1 });
    else seat.after = at + 1;
  }
  // One of the site's own with no stored block in it stands after the one it is shown after.
  let last = -1;
  for (const { id } of listed) {
    const at = seats.findIndex(each => each.id === id);
    if (at >= 0) last = at;
    else if (!storedBlocks.has(id)) {
      seats.splice(last + 1, 0, { id, after: seats[last]?.after ?? 0 });
      last += 1;
    }
  }
  return index > seats.length
    ? siblings.length
    : Math.max(0, ...seats.slice(0, index).map(({ after }) => after));
}

// ============================================================
// What is told
// ============================================================

const NOT_SHOWN: PageProblem = {
  block: null,
  path: "page",
  code: "BLOCK_NOT_SHOWN",
  message:
    "Something is wrong with a block that this site doesn't show when the page is read. A person finds it in the editor.",
  severity: "error",
};

/** The names in `text`: what stands in quotes, or in brackets as a path has a block. */
const namesIn = (text: string): string[] =>
  [...text.matchAll(/"([^"]*)"|\[([^\]]*)\]/g)].map(
    ([, quoted, inPath]) => quoted ?? inPath ?? ""
  );

/** `problems` as they are told to who is shown none of the `hidden` blocks: naming none of them. */
export function toldWithout(
  hidden: ReadonlySet<string>,
  problems: readonly PageProblem[]
): PageProblem[] {
  if (hidden.size === 0) return [...problems];
  const isOfHidden = ({ block, path, message, suggestion }: PageProblem) =>
    (block !== null && hidden.has(block)) ||
    namesIn(`${path} ${message} ${suggestion ?? ""}`).some(name =>
      hidden.has(name)
    );
  const told = problems.filter(each => !isOfHidden(each));
  // Said once, and only where it stops a save: nobody told of it could do anything about a warning.
  return problems.some(each => each.severity === "error" && isOfHidden(each))
    ? [...told, NOT_SHOWN]
    : told;
}
