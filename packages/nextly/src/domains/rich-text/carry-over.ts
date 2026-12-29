/**
 * Puts what Markdown doesn't say back into a document that was read from it.
 *
 * Markdown has no word for an alignment, a colour, an image's size or where a
 * link opens, so a document read from it has none of them. The stored document
 * the text was written from has, and most of its words are usually still
 * there. The two are aligned block by block and word by word: what is the same
 * stays the stored node, what changed keeps the settings of what it replaced,
 * and what had no counterpart is counted as lost. Words that went from their
 * place without anything in it are counted by nobody here: whether they stand
 * somewhere else is asked of the whole text afterwards (`standing-words.ts`).
 *
 * "The same" is judged by the converter itself: two blocks are the same when
 * their Markdown is, and their placeholders stand for the same nodes.
 *
 * @module domains/rich-text/carry-over
 */

import type { RichTextNode } from "@nextlyhq/blocks-engine";

import {
  isLineContent,
  writeRichTextMarkdown,
} from "../../shared/lib/rich-text-markdown";
import { paragraphNode } from "../../shared/lib/rich-text-nodes";

import {
  AlignWork,
  alignWithin,
  type ChangedRun,
  type Pin,
  readPairs,
} from "./align-within";
import { carryLine } from "./carry-line";
import {
  carryImage,
  type Carrying,
  childrenOf,
  loseAll,
  withWritten,
  WRITTEN,
} from "./carrying";
import { blockLooks, type LossCount } from "./looks";
import { imagesIn, placeImages } from "./place-images";
import { wordSet } from "./words";

/** A block, or the line of loose content between two blocks. */
type Segment =
  | { readonly isLine: true; readonly nodes: readonly RichTextNode[] }
  | { readonly isLine: false; readonly nodes: readonly [RichTextNode] };

/** What holds the children being aligned. */
interface Holder {
  readonly type: string;
  readonly listType?: unknown;
}

const ROOT: Holder = { type: "root" };

function segmentsOf(
  nodes: readonly RichTextNode[],
  { type }: Holder
): Segment[] {
  const segments: Segment[] = [];
  let line: RichTextNode[] = [];
  const endLine = (): void => {
    if (line.length > 0) segments.push({ isLine: true, nodes: line });
    line = [];
  };
  for (const node of nodes) {
    if (isLineContent(node, type === ROOT.type)) line.push(node);
    else {
      endLine();
      segments.push({ isLine: false, nodes: [node] });
    }
  }
  endLine();
  return segments;
}

/** A block at the top of a document that a change didn't touch. */
export interface UntouchedBlock {
  /** The stored children it is, `to` not among them. */
  readonly from: number;
  readonly to: number;
  /** Which child of the new document it is. */
  readonly at: number;
}

interface PlacedSegment {
  readonly segment: Segment;
  /** Whether it is an untouched block, which stays with its stored one. */
  readonly isPinned: boolean;
}

/** The segments of two lists of children, each untouched block one of its own on both sides. */
function segmentsAround(
  untouched: readonly UntouchedBlock[],
  before: readonly RichTextNode[],
  after: readonly RichTextNode[],
  holder: Holder
): { stored: PlacedSegment[]; read: PlacedSegment[] } {
  const divide = (
    nodes: readonly RichTextNode[],
    blocks: readonly { from: number; to: number }[]
  ): PlacedSegment[] => {
    const segments: PlacedSegment[] = [];
    let start = 0;
    const between = (end: number): void => {
      for (const segment of segmentsOf(nodes.slice(start, end), holder)) {
        segments.push({ segment, isPinned: false });
      }
    };
    for (const { from, to } of blocks) {
      between(from);
      const [first, ...others] = nodes.slice(from, to) as [RichTextNode];
      const segment: Segment =
        others.length > 0 || isLineContent(first, true)
          ? { isLine: true, nodes: [first, ...others] }
          : { isLine: false, nodes: [first] };
      segments.push({ segment, isPinned: true });
      start = to;
    }
    between(nodes.length);
    return segments;
  };
  return {
    stored: divide(before, untouched),
    read: divide(
      after,
      untouched.map(({ at }) => ({ from: at, to: at + 1 }))
    ),
  };
}

// ============================================================
// Blocks
// ============================================================

/** What stands around a segment for the converter to write it by itself. */
function wrapped({ isLine, nodes }: Segment, holder: Holder): unknown[] {
  switch (holder.type) {
    case ROOT.type:
      return [...nodes];
    case "list":
      return [{ type: "list", listType: holder.listType, children: nodes }];
    case "table":
      return [{ type: "table", children: nodes }];
    case "tablerow": {
      const row = { type: "tablerow", children: nodes };
      return [{ type: "table", children: [row] }];
    }
    default:
      return isLine ? [{ type: "paragraph", children: nodes }] : [...nodes];
  }
}

/** A segment's Markdown and the nodes it keeps: equal for equal segments. */
function keyOf(segment: Segment, holder: Holder, { names }: Carrying): string {
  const written = writeRichTextMarkdown({
    root: { type: "root", children: wrapped(segment, holder) },
  });
  if (!written?.markdown) return "";
  const kept = written.placeholders.map(({ node }) => {
    const name = names.get(node) ?? names.size;
    names.set(node, name);
    return name;
  });
  return `${kept.join(",")}\n${written.markdown}`;
}

/**
 * Whether a new table says how a column is aligned. The converter writes no
 * alignment, so to a key alone such a table is the stored one.
 */
function saysAlignment(nodes: readonly RichTextNode[]): boolean {
  const stack = [...nodes];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node.type === "paragraph" && node.format) return true;
    if (node.type.startsWith("table")) stack.push(...childrenOf(node));
  }
  return false;
}

/** Where each new segment comes from. */
interface Origin {
  readonly index: number;
  /** Whether the stored segment says the same, so that it stays as it is. */
  readonly isSame: boolean;
}

/** How much of two texts is the same words, from 0 to 1. */
function likeness(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

/** Above this many comparisons a run is paired by its order alone. */
const MAX_COMPARISONS = 10_000;

/**
 * Which rewritten block each new one of a run stands for. As many as before
 * are paired in order. Otherwise something came or went between them, and each
 * goes to the new block with most of its words, in order.
 */
function pairRun(
  { before, after }: ChangedRun,
  beforeKeys: readonly string[],
  afterKeys: readonly string[]
): Map<number, number> {
  const partners = new Map<number, number>();
  const isInOrder =
    before.length === after.length ||
    before.length * after.length > MAX_COMPARISONS;
  if (isInOrder) {
    after.forEach((to, i) => {
      const from = before[i];
      if (from !== undefined) partners.set(to, from);
    });
    return partners;
  }
  const afterWords = after.map(to => wordSet(afterKeys[to] ?? ""));
  let next = 0;
  for (const from of before) {
    const words = wordSet(beforeKeys[from] ?? "");
    let best = -1;
    let score = 0;
    for (let i = next; i < after.length; i++) {
      const found = likeness(words, afterWords[i] ?? new Set());
      if (found > score) {
        best = i;
        score = found;
      }
    }
    const to = after[best];
    if (to === undefined) continue;
    partners.set(to, from);
    next = best + 1;
  }
  return partners;
}

/** Aligns new segments with the stored ones, and counts what is lost. */
function originsOf(
  before: readonly Segment[],
  pairs: ReturnType<typeof readPairs>,
  beforeKeys: readonly string[],
  afterKeys: readonly string[],
  carrying: Carrying
): Map<number, Origin> {
  const { same, runs } = pairs;
  const origins = new Map<number, Origin>();
  for (const { from, to } of same) {
    origins.set(to, { index: from, isSame: true });
  }
  const moved = movedIn(runs, beforeKeys, afterKeys);
  for (const [to, index] of moved) origins.set(to, { index, isSame: true });
  const taken = new Set(moved.values());
  for (const run of runs) {
    const left: ChangedRun = {
      before: run.before.filter(from => !taken.has(from)),
      after: run.after.filter(to => !moved.has(to)),
    };
    const partners = pairRun(left, beforeKeys, afterKeys);
    for (const [to, index] of partners) {
      origins.set(to, { index, isSame: false });
    }
    // Blocks that went and had nothing written in their place were removed,
    // and take their looks with them.
    if (left.after.length === 0) continue;
    const paired = new Set(partners.values());
    const gone = left.before.filter(from => !paired.has(from));
    for (const from of gone) loseAll(before[from]?.nodes ?? [], carrying);
  }
  return origins;
}

/** The blocks that say the same somewhere else, each with the stored one that was moved there. */
function movedIn(
  runs: readonly ChangedRun[],
  beforeKeys: readonly string[],
  afterKeys: readonly string[]
): Map<number, number> {
  // The last first, so that the first is taken off the end.
  const open = new Map<string, number[]>();
  for (const from of runs.flatMap(run => run.before).reverse()) {
    const key = beforeKeys[from] ?? "";
    const same = open.get(key);
    if (same) same.push(from);
    else open.set(key, [from]);
  }
  const moved = new Map<number, number>();
  for (const to of runs.flatMap(run => run.after)) {
    const from = open.get(afterKeys[to] ?? "")?.pop();
    if (from !== undefined) moved.set(to, from);
  }
  return moved;
}

/** The stored segments of a container that write something, and what stands between them. */
interface Filled {
  readonly segments: Segment[];
  readonly keys: string[];
  /** Which of them are untouched blocks, by their place. */
  readonly pinned: number[];
  /** `empties[i]` stand before the segment `i`: empty paragraphs, which write nothing. */
  readonly empties: (readonly RichTextNode[])[];
}

/** The key of an untouched block: it is paired already, so nothing asks what it says. */
const PINNED = "pinned";

function filledOf(
  stored: readonly PlacedSegment[],
  holder: Holder,
  carrying: Carrying
): Filled {
  const filled: Filled = { segments: [], keys: [], pinned: [], empties: [] };
  let empty: RichTextNode[] = [];
  for (const { segment, isPinned } of stored) {
    const key = isPinned ? PINNED : keyOf(segment, holder, carrying);
    if (key === "") {
      for (const node of segment.nodes) empty.push(node);
      continue;
    }
    if (isPinned) filled.pinned.push(filled.segments.length);
    filled.segments.push(segment);
    filled.keys.push(key);
    filled.empties.push(empty);
    empty = [];
  }
  filled.empties.push(empty);
  return filled;
}

/** The keys of the new segments, those that are a stored one's sign for sign with its key. */
function keysOfRead(
  read: readonly PlacedSegment[],
  { segments, keys }: Filled,
  holder: Holder,
  carrying: Carrying
): string[] {
  const byNode = new Map(segments.map((segment, i) => [segment.nodes[0], i]));
  const known = new Map<number, string>();
  // An untouched block has no key yet, and a new one may say the same as it does.
  const keyAt = (place: number): string => {
    const own = keys[place] ?? PINNED;
    const segment = segments[place];
    if (own !== PINNED || !segment) return own;
    const key = known.get(place) ?? keyOf(segment, holder, carrying);
    known.set(place, key);
    return key;
  };
  return read.map(({ segment, isPinned }) => {
    if (isPinned) return PINNED;
    const [node] = segment.nodes;
    const as = node && carrying.unchanged.get(node);
    const place = as && byNode.get(as);
    if (place !== undefined) return keyAt(place);
    const key = keyOf(segment, holder, carrying);
    return saysAlignment(segment.nodes) ? `${key}\naligned` : key;
  });
}

/**
 * The children of a container as they are stored next.
 *
 * Stored children that write nothing, which are empty paragraphs, stay beside
 * the block they stand next to for as long as that block stays.
 */
function carryChildren(
  before: readonly RichTextNode[],
  after: readonly RichTextNode[],
  holder: Holder,
  carrying: Carrying,
  untouched: readonly UntouchedBlock[] = []
): RichTextNode[] {
  const { stored, read } = segmentsAround(untouched, before, after, holder);
  const filled = filledOf(stored, holder, carrying);
  if (read.length === 0) {
    return filled.segments.length === 0 ? [...before] : [];
  }
  const afterKeys = keysOfRead(read, filled, holder, carrying);
  const to = read.flatMap(({ isPinned }, i) => (isPinned ? [i] : []));
  const pins = filled.pinned.map((from, i): Pin => ({ from, to: to[i] ?? 0 }));
  const pairs = readPairs(
    alignWithin(filled.keys, afterKeys, carrying.work, pins)
  );
  const { segments, keys } = filled;
  const origins = originsOf(segments, pairs, keys, afterKeys, carrying);
  return placeSegments(read, filled, origins, holder, carrying);
}

/** Puts each new segment in its place, as what it comes from, with the empty paragraphs beside it. */
function placeSegments(
  read: readonly PlacedSegment[],
  { segments, pinned, empties }: Filled,
  origins: ReadonlyMap<number, Origin>,
  { type }: Holder,
  carrying: Carrying
): RichTextNode[] {
  const isPinned = new Set(pinned);
  const survivors = new Set([...origins.values()].map(({ index }) => index));
  const out: (readonly RichTextNode[])[] = [];
  let last: RichTextNode | undefined;
  const put = (nodes: readonly RichTextNode[]): void => {
    out.push(nodes);
    last = nodes.at(-1) ?? last;
  };
  const placed = new Set<number>();
  const takeEmpties = (index: number): void => {
    if (!placed.has(index)) put(empties[index] ?? []);
    placed.add(index);
  };
  const isAsStored = (origin: Origin, source: Segment, segment: Segment) => {
    if (!origin.isSame && !isPinned.has(origin.index)) return false;
    if (segment.isLine || !source.isLine) return true;
    // A line reads as a paragraph, which is another node. At the top of a
    // document it stays the line it is, unless it would run on from another.
    return type === ROOT.type && !(last && isLineContent(last, true));
  };
  read.forEach(({ segment }, i) => {
    const origin = origins.get(i);
    const source = origin && segments[origin.index];
    if (!source) {
      put(segment.nodes);
      return;
    }
    const { index } = origin;
    // Before the block, unless the block they follow is there to have them.
    if (index === 0 || !survivors.has(index - 1)) takeEmpties(index);
    put(
      isAsStored(origin, source, segment)
        ? placedAs(source.nodes, segment.nodes)
        : carrySegment(source, segment, carrying)
    );
    takeEmpties(index + 1);
  });
  const dropped = empties.reduce(
    (count, nodes, i) => count + (placed.has(i) ? 0 : nodes.length),
    0
  );
  if (dropped > 0) carrying.losses.addPlaces("empty paragraphs", dropped);
  return out.flat();
}

/** The stored nodes, with what a list item has from the list it is in now. */
function placedAs(
  stored: readonly RichTextNode[],
  read: readonly RichTextNode[]
): RichTextNode[] {
  const [item] = stored;
  const [now] = read;
  if (item?.type !== "listitem" || now?.type !== "listitem") return [...stored];
  const placed = withWritten(item, now);
  const isAsStored = WRITTEN.listitem?.every(
    field => placed[field] === item[field]
  );
  return isAsStored ? [...stored] : [placed];
}

function carrySegment(
  stored: Segment,
  read: Segment,
  carrying: Carrying
): RichTextNode[] {
  if (stored.isLine) return carryFromLine(stored.nodes, read, carrying);
  const [before] = stored.nodes;
  if (read.isLine) {
    if (before.type === "paragraph") {
      // A paragraph alone in a quote reads as the quote's own line.
      return [carryNode(before, paragraphNode([...read.nodes]), carrying)];
    }
    loseAll(stored.nodes, carrying);
    return [...read.nodes];
  }
  const [after] = read.nodes;
  // An image at the top of a document reads as a line that holds only it.
  const only = before.type === "image" ? onlyChildOf(after) : undefined;
  const isImage = only?.type === "image";
  return [carryNode(before, isImage ? only : after, carrying)];
}

/** What stands in the place of a line of loose content. */
function carryFromLine(
  stored: readonly RichTextNode[],
  read: Segment,
  carrying: Carrying
): RichTextNode[] {
  if (read.isLine) return carryLine(stored, read.nodes, carrying);
  const [after] = read.nodes;
  if (holdsLine(after)) {
    const children = carryLine(stored, childrenOf(after), carrying);
    return [{ ...after, children }];
  }
  loseAll(stored, carrying);
  return [after];
}

function onlyChildOf(node: RichTextNode): RichTextNode | undefined {
  const [only, ...others] = childrenOf(node);
  return others.length === 0 ? only : undefined;
}

// ============================================================
// One node
// ============================================================

/** The kinds that hold a line of content and nothing else. */
const LINES: ReadonlySet<string> = new Set(["paragraph", "heading", "code"]);

const holdsLine = (node: RichTextNode): boolean =>
  LINES.has(node.type) ||
  (node.type === "quote" &&
    childrenOf(node).every(child => isLineContent(child, false)));

/** A node read from Markdown with the settings of the stored one it replaces. */
function carryNode(
  before: RichTextNode,
  after: RichTextNode,
  carrying: Carrying
): RichTextNode {
  const { kept } = carrying;
  if (before === after || kept.has(before) || kept.has(after)) return after;
  if (before.type !== after.type) return carryAsOther(before, after, carrying);
  if (before.type === "image") return carryImage(before, after, carrying);
  const node = withWritten(before, after);
  if (!Array.isArray(after.children)) return node;
  const old = childrenOf(before);
  const holder = { type: after.type, listType: after.listType };
  node.children =
    holdsLine(before) && holdsLine(after)
      ? carryLine(old, after.children, carrying)
      : carryChildren(old, after.children, holder, carrying);
  SETTLED[node.type]?.(node, before, after, carrying);
  return node;
}

/** A node of another kind than the one it replaces, with the looks of the words in it. */
function carryAsOther(
  before: RichTextNode,
  after: RichTextNode,
  carrying: Carrying
): RichTextNode {
  if (!holdsLine(before) || !holdsLine(after)) {
    loseAll([before], carrying);
    return after;
  }
  carrying.losses.add(before, blockLooks(before));
  const children = carryLine(childrenOf(before), childrenOf(after), carrying);
  return { ...after, children };
}

/** Sets in `node`, which is made new, what both sides of its kind have a part in. */
const SETTLED: Readonly<
  Record<
    string,
    (
      node: RichTextNode,
      before: RichTextNode,
      after: RichTextNode,
      carrying: Carrying
    ) => void
  >
> = {
  paragraph: (node, _before, after, { losses }) => {
    // A table's column can say how it is aligned.
    if (after.format) {
      node.format = after.format;
      losses.saidAlignment.add(node);
    }
    const first = childrenOf(node).find(
      ({ type }) => type === "text" || type === "tab"
    );
    node.textFormat = first?.format ?? 0;
    node.textStyle = first?.style ?? "";
  },
  quote: (node, before, after) => {
    // Kept as it was stored, unless it only now holds blocks.
    if (holdsLine(node)) delete node.shadowRoot;
    else if (holdsLine(before)) node.shadowRoot = after.shadowRoot;
  },
  tablecell: (node, before, after) => {
    // The Markdown says which row is the header, and not which column.
    const row = Number(after.headerState) & 1;
    node.headerState = row | (Number(before.headerState ?? 0) & ~1);
  },
};

// ============================================================
// Entry
// ============================================================

/**
 * New children for a document, with everything of the stored ones that the
 * new text did not change.
 *
 * @param before - the stored children
 * @param after - the children read from Markdown
 * @param known - `kept`: the stored nodes placeholders stand for; `unchanged`:
 *   for each new block whose Markdown is a stored one's, such a block;
 *   `untouched`: the blocks a change left alone, in their order, which stay
 *   the stored ones wherever others go
 * @param losses - counts what could not be carried over
 */
export function carryOver(
  before: readonly RichTextNode[],
  after: readonly RichTextNode[],
  known: {
    readonly kept: ReadonlySet<unknown>;
    readonly unchanged: ReadonlyMap<RichTextNode, RichTextNode>;
    readonly untouched?: readonly UntouchedBlock[];
  },
  losses: LossCount
): RichTextNode[] {
  const names = new Map<unknown, number>();
  for (const node of known.kept) names.set(node, names.size);
  const placed = new Set<unknown>();
  const images = {
    stored: imagesIn(before, known.kept),
    read: imagesIn(after, known.kept),
    placed,
  };
  const { kept, unchanged, untouched } = known;
  const work = new AlignWork();
  const carrying = { kept, unchanged, losses, names, placed, work };
  const children = carryChildren(before, after, ROOT, carrying, untouched);
  placeImages(children, images, known.kept, withWritten, losses);
  return children;
}
