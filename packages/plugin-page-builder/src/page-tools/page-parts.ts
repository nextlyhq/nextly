/**
 * The blocks of a page as one answer holds them. A page can hold thousands of blocks and one answer
 * can't, so a page too large for it is shown in order from its first block, or from a block asked
 * for, and says for each place it stopped at which block comes next. Asked again from that block, the
 * answer goes on: every answer shows at least the block it starts from, so asking on always ends.
 *
 * What of one block is longer than an answer is named, never left out unsaid: a text is shown by its
 * start, and where that isn't enough the block's largest parts are left out.
 *
 * @module page-tools/page-parts
 */
import { walkNodes, type BlockNode } from "@nextlyhq/blocks-engine";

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

/** A text shown by its start alone, or a part that isn't shown, by its block and place. */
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

/** What stands for the page itself where a block is named. */
export const THE_PAGE = "page";

/** Every text in `value`, at any depth. */
function* textsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (typeof value === "object" && value !== null) {
    for (const each of Object.values(value)) yield* textsIn(each);
  }
}

/** `block` as an answer shows it by itself: without the blocks in it, and without its custom CSS. */
function aloneOf(block: BlockNode): Omit<BlockNode, "slots"> {
  const { slots: _slots, customCss: _css, ...alone } = block;
  return alone;
}

/**
 * The texts of a page as a read cuts them, for a change to know one by wherever it comes back. A text
 * somebody wrote that looks like one is none.
 */
export function cutTexts(nodes: readonly BlockNode[]): ReadonlySet<string> {
  const starts = new Set<string>();
  walkNodes([...nodes], block => {
    if (JSON.stringify(aloneOf(block)).length <= ROOM_FOR_BLOCKS) return;
    for (const text of textsIn(block.props)) {
      if (text.length > START_SHOWN) starts.add(startOf(text));
    }
  });
  if (starts.size > 0) {
    walkNodes([...nodes], ({ props }) => {
      for (const text of textsIn(props)) starts.delete(text);
    });
  }
  return starts;
}

/** The parts of `block` that a read leaves out whole, being too large for an answer. */
export const partsLeftOut = (block: BlockNode): string[] =>
  shownAlone(aloneOf(block), ROOM_FOR_BLOCKS).cut.filter(
    at => !/[.[]/.test(at)
  );

/** What every block is shown with, however large it is. */
const ALWAYS_SHOWN: ReadonlySet<string> = new Set(["id", "type", "version"]);

/** `whole` without its largest parts, as few as leave it no longer than `most`, and their names. */
function withoutLargest(
  whole: Readonly<Record<string, unknown>>,
  most: number
): { shown: Record<string, unknown>; leftOut: string[] } {
  const sizes = Object.entries(whole)
    .filter(([name]) => !ALWAYS_SHOWN.has(name))
    .map(([name, part]) => ({
      name,
      size: (JSON.stringify(part) ?? "").length,
    }))
    .sort((a, b) => b.size - a.size);
  let over = JSON.stringify(whole).length - most;
  const leftOut: string[] = [];
  for (const { name, size } of sizes) {
    if (over <= 0) break;
    leftOut.push(name);
    over -= size;
  }
  return {
    shown: Object.fromEntries(
      Object.entries(whole).filter(([name]) => !leftOut.includes(name))
    ),
    leftOut,
  };
}

/** A block larger than an answer: its long texts cut, and then its largest parts left out. */
function shownAlone(
  alone: Omit<BlockNode, "slots">,
  most: number
): { shown: Omit<BlockNode, "slots">; cut: string[] } {
  if (JSON.stringify(alone).length <= most) return { shown: alone, cut: [] };
  const cut: string[] = [];
  const props = shortened(alone.props, "props", at => cut.push(at));
  const { shown, leftOut } = withoutLargest({ ...alone, props }, most);
  return {
    // A block without props is none, so those are shown as empty.
    shown: { props: {}, ...shown } as Omit<BlockNode, "slots">,
    cut: [...(leftOut.includes("props") ? [] : cut), ...leftOut],
  };
}

/** The most characters, as JSON, the settings of a page take of an answer. */
const ROOM_FOR_SETTINGS = 5_000;

/** The settings of a page as an answer shows them, and which of them are too large for it. */
export function settingsShown(settings: Readonly<Record<string, unknown>>): {
  settings: Record<string, unknown>;
  cut: CutText[];
} {
  const { shown, leftOut } = withoutLargest(settings, ROOM_FOR_SETTINGS);
  return {
    settings: shown,
    cut: leftOut.map(name => ({ block: THE_PAGE, at: `settings.${name}` })),
  };
}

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

/**
 * How large each block is: as JSON, with what is in it and without, and how many blocks that is.
 * `named` is what naming it among the blocks with custom CSS takes.
 */
interface Size {
  readonly whole: number;
  readonly own: number;
  readonly named: number;
  readonly blocks: number;
}

function measured(
  nodes: readonly BlockNode[],
  withCss: ReadonlySet<string>,
  sizes: Map<BlockNode, Size>
): void {
  for (const node of nodes) {
    const { slots, ...alone } = node;
    const own = JSON.stringify(alone).length;
    const named = withCss.has(node.id) ? JSON.stringify(node.id).length + 1 : 0;
    let whole = own + named;
    let blocks = 1;
    for (const [slot, inside] of Object.entries(slots ?? {})) {
      measured(inside, withCss, sizes);
      whole += slot.length + 8;
      for (const each of inside) {
        const size = sizes.get(each);
        whole += (size?.whole ?? 0) + 1;
        blocks += size?.blocks ?? 0;
      }
    }
    sizes.set(node, { whole, own, named, blocks });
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

/**
 * As many of `siblings`, in order and each with what is in it, as `most` characters hold, with the
 * names of those of them that are among `withCss`.
 */
export function partOf(
  siblings: Siblings,
  most: number = ROOM_FOR_BLOCKS,
  withCss: ReadonlySet<string> = new Set()
): PagePart {
  const sizes = new Map<BlockNode, Size>();
  measured(siblings.nodes, withCss, sizes);
  const leftOut: LeftOut[] = [];
  const cut: CutText[] = [];
  let room = most;

  /** A block that has to be shown, whether an answer holds all of it or not. */
  const cutBlock = (alone: Omit<BlockNode, "slots">): BlockNode => {
    const block = shownAlone(alone, most);
    cut.push(...block.cut.map(at => ({ block: alone.id, at })));
    return block.shown;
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
      const own = size.own + size.named;
      if (own > room && !isFirst) {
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
      const itself: BlockNode = isFirst ? cutBlock(alone) : alone;
      room = Math.max(0, room - own);
      const inside = Object.entries(slots ?? {}).flatMap(([name, held]) => {
        const some = shown({ nodes: held, in: node.id, slot: name }, false);
        // A slot none of whose blocks is shown isn't an empty one: `leftOut` names it.
        return some.length === 0 && held.length > 0
          ? []
          : [[name, some] as const];
      });
      kept.push(
        inside.length === 0
          ? itself
          : { ...itself, slots: Object.fromEntries(inside) }
      );
    }
    return kept;
  };

  return { nodes: shown(siblings, true), leftOut, cut };
}
