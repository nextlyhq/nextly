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
import { isFollowedLink, isPlainRecord } from "@nextlyhq/blocks-engine/format";

import { isUrlSafe } from "../../shared/lib/rich-text-address";
import {
  isLineContent,
  writeRichTextMarkdown,
} from "../../shared/lib/rich-text-markdown";
import { TEXT_FORMAT } from "../../shared/lib/rich-text-markdown-inline";
import { paragraphNode } from "../../shared/lib/rich-text-nodes";
import { alignUnits, type UnitPair } from "../versions/diff/align-units";

import {
  blockLooks,
  LETTER_CASE,
  type LossCount,
  nodeLooks,
  textLooks,
} from "./looks";
import { imageKey, imagesIn, placeImages } from "./place-images";

/** What one change keeps between its blocks. */
interface Carrying {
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
}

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

function childrenOf(node: RichTextNode): readonly RichTextNode[] {
  return Array.isArray(node.children) ? node.children : [];
}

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
      const segment: Segment = { isLine: true, nodes: nodes.slice(from, to) };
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

/** What stands around a node for the converter to write it by itself. */
function wrapped(nodes: readonly RichTextNode[], holder: Holder): unknown {
  const inside = (type: string, children: unknown): unknown => ({
    type,
    children: [children],
  });
  const [node] = nodes;
  switch (holder.type) {
    case "list":
      return { type: "list", listType: holder.listType, children: [node] };
    case "table":
      return inside("table", node);
    case "tablerow":
      return inside("table", inside("tablerow", node));
    default:
      return holder.type === ROOT.type || !isLineContent(node, false)
        ? node
        : { type: "paragraph", children: nodes };
  }
}

/** A segment's Markdown and the nodes it keeps: equal for equal segments. */
function keyOf(
  { nodes }: Segment,
  holder: Holder,
  { names }: Carrying
): string {
  const written = writeRichTextMarkdown({
    root: { type: "root", children: [wrapped(nodes, holder)] },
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

/** Consecutive pairs that are not the same on both sides. */
interface ChangedRun {
  readonly before: number[];
  readonly after: number[];
}

/** Splits an alignment into the pairs that are the same and the runs between. */
function readPairs(pairs: readonly UnitPair[]): {
  same: { fromIndex: number; toIndex: number }[];
  runs: ChangedRun[];
} {
  const same: { fromIndex: number; toIndex: number }[] = [];
  const runs: ChangedRun[] = [];
  let run: ChangedRun | undefined;
  for (const pair of pairs) {
    if (pair.status === "unchanged") {
      same.push(pair);
      run = undefined;
      continue;
    }
    if (!run) runs.push((run = { before: [], after: [] }));
    if (pair.status !== "added") run.before.push(pair.fromIndex);
    if (pair.status !== "removed") run.after.push(pair.toIndex);
  }
  return { same, runs };
}

const wordsIn = (text: string): Set<string> =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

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
  const afterWords = after.map(to => wordsIn(afterKeys[to] ?? ""));
  let next = 0;
  for (const from of before) {
    const words = wordsIn(beforeKeys[from] ?? "");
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

/** An untouched segment: the stored one, by its place, and where it is in the new text. */
interface Pin {
  readonly from: number;
  readonly to: number;
}

/** A pair of two parts of the lists, by its places in the whole ones. */
function movedBy(pair: UnitPair, from: number, to: number): UnitPair {
  switch (pair.status) {
    case "added":
      return { ...pair, toIndex: pair.toIndex + to };
    case "removed":
      return { ...pair, fromIndex: pair.fromIndex + from };
    default:
      return {
        ...pair,
        fromIndex: pair.fromIndex + from,
        toIndex: pair.toIndex + to,
      };
  }
}

/** The pairs of two lists in which the pinned ones, given in their order, stay with each other. */
function pairsAround(
  pins: readonly Pin[],
  beforeKeys: readonly string[],
  afterKeys: readonly string[]
): UnitPair[] {
  const pairs: UnitPair[] = [];
  let from = 0;
  let to = 0;
  const align = (end: Pin): void => {
    const between = alignUnits(
      beforeKeys.slice(from, end.from),
      afterKeys.slice(to, end.to)
    );
    for (const pair of between.pairs) pairs.push(movedBy(pair, from, to));
  };
  for (const pin of pins) {
    align(pin);
    pairs.push({
      status: "unchanged",
      before: beforeKeys[pin.from] ?? "",
      after: afterKeys[pin.to] ?? "",
      fromIndex: pin.from,
      toIndex: pin.to,
    });
    from = pin.from + 1;
    to = pin.to + 1;
  }
  align({ from: beforeKeys.length, to: afterKeys.length });
  return pairs;
}

/** Aligns new segments with the stored ones, and counts what is lost. */
function originsOf(
  before: readonly Segment[],
  pairs: readonly UnitPair[],
  beforeKeys: readonly string[],
  afterKeys: readonly string[],
  carrying: Carrying
): Map<number, Origin> {
  const origins = new Map<number, Origin>();
  const { same, runs } = readPairs(pairs);
  for (const { fromIndex, toIndex } of same) {
    origins.set(toIndex, { index: fromIndex, isSame: true });
  }
  // A block that says the same somewhere else was moved.
  const moved = new Map<string, number[]>();
  for (const run of runs) {
    for (const from of run.before) {
      const key = beforeKeys[from] ?? "";
      const found = moved.get(key);
      if (found) found.push(from);
      else moved.set(key, [from]);
    }
  }
  const taken = new Set<number>();
  for (const run of runs) {
    for (const to of run.after) {
      const from = moved.get(afterKeys[to] ?? "")?.shift();
      if (from === undefined) continue;
      origins.set(to, { index: from, isSame: true });
      taken.add(from);
    }
  }
  for (const run of runs) {
    const left: ChangedRun = {
      before: run.before.filter(from => !taken.has(from)),
      after: run.after.filter(to => !origins.has(to)),
    };
    const partners = pairRun(left, beforeKeys, afterKeys);
    for (const [to, index] of partners) {
      origins.set(to, { index, isSame: false });
    }
    // Blocks that went and had nothing written in their place were removed,
    // and take their looks with them.
    if (left.after.length === 0) continue;
    const paired = new Set(partners.values());
    for (const from of left.before) {
      if (!paired.has(from)) loseAll(before[from]?.nodes ?? [], carrying);
    }
  }
  return origins;
}

/** Counts every look of nodes that are gone. */
function loseAll(nodes: readonly RichTextNode[], carrying: Carrying): void {
  const stack = [...nodes];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!isPlainRecord(node) || carrying.kept.has(node)) continue;
    carrying.losses.add(node, nodeLooks(node));
    for (const child of childrenOf(node)) stack.push(child);
  }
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
  const pinned = new Set<Segment>();
  const filled: Segment[] = [];
  const beforeKeys: string[] = [];
  // `empties[i]` stand before the filled segment `i`.
  const empties: RichTextNode[][] = [[]];
  for (const { segment, isPinned } of stored) {
    // It is paired already, so nothing asks what it says.
    const key = isPinned ? "pinned" : keyOf(segment, holder, carrying);
    if (isPinned) pinned.add(segment);
    if (key === "") empties.at(-1)?.push(...segment.nodes);
    else {
      filled.push(segment);
      beforeKeys.push(key);
      empties.push([]);
    }
  }
  if (read.length === 0) {
    return filled.length === 0 ? [...before] : [];
  }
  const keyBy = new Map(
    filled.map(({ nodes }, i) => [nodes[0], beforeKeys[i]])
  );
  const afterKeys = read.map(({ segment, isPinned }) => {
    if (isPinned) return "pinned";
    const [node] = segment.nodes;
    const as = node && carrying.unchanged.get(node);
    const known = as && keyBy.get(as);
    if (known !== undefined) return known;
    const key = keyOf(segment, holder, carrying);
    return saysAlignment(segment.nodes) ? `${key}\naligned` : key;
  });
  const indexesOf = (flags: readonly boolean[]): number[] =>
    flags.flatMap((isPinned, i) => (isPinned ? [i] : []));
  const to = indexesOf(read.map(({ isPinned }) => isPinned));
  const pins = indexesOf(filled.map(segment => pinned.has(segment))).map(
    (from, i): Pin => ({ from, to: to[i] ?? 0 })
  );
  const pairs = pairsAround(pins, beforeKeys, afterKeys);
  const origins = originsOf(filled, pairs, beforeKeys, afterKeys, carrying);
  const survivors = new Set([...origins.values()].map(({ index }) => index));
  const out: RichTextNode[] = [];
  const takeEmpties = (index: number): void => {
    out.push(...(empties[index] ?? []));
    empties[index] = [];
  };
  read.forEach(({ segment }, i) => {
    const origin = origins.get(i);
    const source = origin && filled[origin.index];
    if (!source) {
      out.push(...segment.nodes);
      return;
    }
    // Before the block, unless the block they follow is there to have them.
    if (origin.index === 0 || !survivors.has(origin.index - 1)) {
      takeEmpties(origin.index);
    }
    // A line that is a paragraph now says the same and is another node.
    const isAsStored =
      pinned.has(source) ||
      (origin.isSame && (segment.isLine || !source.isLine));
    out.push(
      ...(isAsStored
        ? placedAs(source.nodes, segment.nodes)
        : carrySegment(source, segment, carrying))
    );
    takeEmpties(origin.index + 1);
  });
  const dropped = empties.reduce((count, nodes) => count + nodes.length, 0);
  if (dropped > 0) carrying.losses.addPlaces("empty paragraphs", dropped);
  return out;
}

/** The stored nodes, with what a list item has from the list it is in now. */
function placedAs(
  stored: readonly RichTextNode[],
  read: readonly RichTextNode[]
): readonly RichTextNode[] {
  const [item] = stored;
  const [now] = read;
  if (item?.type !== "listitem" || now?.type !== "listitem") return stored;
  const placed = withWritten(item, now);
  const isAsStored = WRITTEN.listitem?.every(
    field => placed[field] === item[field]
  );
  return isAsStored ? stored : [placed];
}

/** A stored node with the fields the Markdown says as the new text has them. */
function withWritten(before: RichTextNode, after: RichTextNode): RichTextNode {
  const node: RichTextNode = { ...before };
  for (const field of WRITTEN[after.type] ?? []) {
    if (after[field] === undefined) delete node[field];
    else node[field] = after[field];
  }
  return node;
}

function carrySegment(
  stored: Segment,
  read: Segment,
  carrying: Carrying
): RichTextNode[] {
  if (stored.isLine && read.isLine) {
    return carryLine(stored.nodes, read.nodes, carrying);
  }
  const [before] = stored.nodes;
  const [after] = read.nodes;
  if (!before || !after) return [...read.nodes];
  if (read.isLine && before.type === "paragraph") {
    // A paragraph alone in a quote reads as the quote's own line.
    return [carryNode(before, paragraphNode([...read.nodes]), carrying)];
  }
  if (stored.isLine && holdsLine(after)) {
    const children = carryLine(stored.nodes, childrenOf(after), carrying);
    return [{ ...after, children }];
  }
  if (stored.isLine || read.isLine) {
    loseAll(stored.nodes, carrying);
    return [...read.nodes];
  }
  // An image at the top of a document reads as a line that holds only it.
  const [only, ...others] = childrenOf(after);
  if (before.type === "image" && only?.type === "image" && !others.length) {
    return [carryNode(before, only, carrying)];
  }
  return [carryNode(before, after, carrying)];
}

// ============================================================
// One node
// ============================================================

/** The fields the Markdown of each kind says, which the new text decides. */
const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  heading: ["tag"],
  list: ["listType", "start", "tag"],
  listitem: ["checked", "value", "indent"],
  code: ["language"],
  image: ["src", "altText", "title", "caption"],
};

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
  if (before === after) return after;
  if (carrying.kept.has(before) || carrying.kept.has(after)) return after;
  if (before.type !== after.type) {
    if (holdsLine(before) && holdsLine(after)) {
      carrying.losses.add(before, blockLooks(before));
      const children = carryLine(
        childrenOf(before),
        childrenOf(after),
        carrying
      );
      return { ...after, children };
    }
    loseAll([before], carrying);
    return after;
  }
  if (before.type === "image" && before.src !== after.src) {
    // A size belongs to the picture that was there.
    carrying.losses.add(before, blockLooks(before));
    return after;
  }
  if (before.type === "image") carrying.placed.add(before);
  const node = withWritten(before, after);
  if (!Array.isArray(after.children)) return node;
  node.children =
    holdsLine(before) && holdsLine(after)
      ? carryLine(childrenOf(before), childrenOf(after), carrying)
      : carryChildren(
          childrenOf(before),
          childrenOf(after),
          { type: after.type, listType: after.listType },
          carrying
        );
  return settled(node, before, after, carrying);
}

/** The settings of a kind that both sides have a part in. */
function settled(
  node: RichTextNode,
  before: RichTextNode,
  after: RichTextNode,
  { losses }: Carrying
): RichTextNode {
  switch (node.type) {
    case "paragraph": {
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
      return node;
    }
    case "quote":
      // Kept as it was stored, unless it only now holds blocks.
      if (holdsLine(node)) delete node.shadowRoot;
      else if (holdsLine(before)) node.shadowRoot = after.shadowRoot;
      return node;
    case "tablecell": {
      // The Markdown says which row is the header, and not which column.
      const row = Number(after.headerState) & 1;
      node.headerState = row | (Number(before.headerState ?? 0) & ~1);
      return node;
    }
    default:
      return node;
  }
}

// ============================================================
// A line of content
// ============================================================

/** The formats Markdown can't put on a space. */
const DELIMITED =
  TEXT_FORMAT.BOLD | TEXT_FORMAT.ITALIC | TEXT_FORMAT.STRIKETHROUGH;
/** The formats Markdown says: all that are more than how letters show. */
const SAID = ~LETTER_CASE;

/** One character of a line, or one node in it that is not text. */
interface Unit {
  readonly text: string;
  /** What it is to a reader of the Markdown: equal for equal units. */
  readonly key: string;
  /** The text or other node it is part of. */
  readonly leaf: RichTextNode;
  readonly format: number;
  /** The link around it, whether or not the Markdown says it. */
  readonly link: RichTextNode | undefined;
  readonly isText: boolean;
}

const TEXTS: ReadonlySet<string> = new Set(["text", "tab", "code-highlight"]);

const isSaid = (link: RichTextNode): boolean =>
  isFollowedLink(link) && isUrlSafe(link.url);

/** Names one link apart from others: where it goes, and its title. */
const linkKey = (link: RichTextNode | undefined): string =>
  link && isSaid(link) ? JSON.stringify([link.url, link.title || ""]) : "";

function unitsOf(
  nodes: readonly RichTextNode[],
  carrying: Carrying,
  link?: RichTextNode
): Unit[] {
  return nodes.flatMap((node): Unit[] => {
    const around = linkKey(link);
    const single = (key: string): Unit[] => [
      {
        text: "",
        key: `${key}|${around}`,
        leaf: node,
        format: 0,
        link,
        isText: false,
      },
    ];
    if (carrying.kept.has(node)) {
      return single(`kept ${carrying.names.get(node) ?? "new"}`);
    }
    if (TEXTS.has(node.type) && typeof node.text === "string") {
      const format = Number(node.format ?? 0);
      return Array.from(node.text, text => {
        const isSpace = !(format & TEXT_FORMAT.CODE) && text.trim() === "";
        const said = format & SAID & (isSpace ? ~DELIMITED : ~0);
        const key = `${text}|${said}|${around}`;
        return { text, key, leaf: node, format, link, isText: true };
      });
    }
    if (node.type === "link" || node.type === "autolink") {
      return unitsOf(
        childrenOf(node),
        carrying,
        link && isSaid(link) ? link : node
      );
    }
    if (node.type === "linebreak") return single("break");
    return single(`${node.type} ${imageKey(node)}`);
  });
}

/** Groups the letters of each word, so that words are aligned and not letters. */
function wordsOf(units: readonly Unit[]): { key: string; units: Unit[] }[] {
  const words: { key: string; look: string | undefined; units: Unit[] }[] = [];
  for (const unit of units) {
    const isLetter = unit.isText && /[\p{L}\p{N}_]/u.test(unit.text);
    const look = isLetter ? unit.key.slice(unit.text.length) : undefined;
    const last = words.at(-1);
    if (last && look !== undefined && last.look === look) {
      last.key += unit.text;
      last.units.push(unit);
    } else {
      words.push({
        key: look === undefined ? unit.key : `${look}|${unit.text}`,
        look,
        units: [unit],
      });
    }
  }
  return words;
}

/** The stored unit a new one is the same as, or takes its look from. */
type Source =
  | { readonly kind: "same"; readonly unit: Unit }
  | { readonly kind: "look"; readonly leaf: RichTextNode }
  | undefined;

/** A line read from Markdown, with the looks of the stored one. */
function carryLine(
  before: readonly RichTextNode[],
  after: readonly RichTextNode[],
  carrying: Carrying
): RichTextNode[] {
  const oldWords = wordsOf(unitsOf(before, carrying));
  const newWords = wordsOf(unitsOf(after, carrying));
  const alignment = alignUnits(
    oldWords.map(({ key }) => key),
    newWords.map(({ key }) => key)
  );
  const { same, runs } = readPairs(alignment.pairs);
  const sources = new Map<Unit, Source>();
  for (const { fromIndex, toIndex } of same) {
    const old = oldWords[fromIndex]?.units ?? [];
    newWords[toIndex]?.units.forEach((unit, i) => {
      const from = old[i];
      if (from) sources.set(unit, { kind: "same", unit: from });
    });
  }
  const newUnits = newWords.flatMap(({ units }) => units);
  // Where each new word starts among the units.
  const starts: number[] = [];
  let start = 0;
  for (const { units } of newWords) {
    starts.push(start);
    start += units.length;
  }
  for (const run of runs) {
    const [first] = run.after;
    if (first === undefined) continue;
    const gone = run.before.flatMap(i => oldWords[i]?.units ?? []);
    const come = run.after.flatMap(i => newWords[i]?.units ?? []);
    const at = starts[first] ?? 0;
    const beside = [newUnits[at - 1], newUnits[at + come.length]].map(unit => {
      const source = unit && sources.get(unit);
      return source?.kind === "same" ? source.unit.leaf : undefined;
    });
    carryRun(gone, come, beside, sources, carrying);
  }
  const oldUnits = oldWords.flatMap(({ units }) => units);
  const links = carryLinks(oldUnits, newUnits, sources, carrying);
  return assemble(newUnits, sources, links);
}

/**
 * New words where others stood. As when typing over a selection, they take the
 * look the old ones had, if those had one look; words put between two others
 * take the look both have. Any other look of the old words is lost.
 */
function carryRun(
  gone: readonly Unit[],
  come: readonly Unit[],
  beside: readonly (RichTextNode | undefined)[],
  sources: Map<Unit, Source>,
  carrying: Carrying
): void {
  const left = carryImages(gone, come, sources, carrying);
  const leaves = left.filter(({ isText }) => isText).map(({ leaf }) => leaf);
  const looks = new Set((leaves.length > 0 ? leaves : beside).map(lookOf));
  const [look] = looks;
  const [leaf] = leaves.length > 0 ? leaves : beside;
  // An image or a line break has no use for a text's look.
  if (looks.size === 1 && look && leaf && come.some(({ isText }) => isText)) {
    for (const unit of come) {
      if (unit.isText) sources.set(unit, { kind: "look", leaf });
    }
    return;
  }
  for (const lost of new Set(leaves)) {
    carrying.losses.add(lost, textLooks(lost));
  }
}

/** Pairs images of one address whose words changed; answers what is left. */
function carryImages(
  gone: readonly Unit[],
  come: readonly Unit[],
  sources: Map<Unit, Source>,
  carrying: Carrying
): Unit[] {
  const isImage = ({ leaf }: Unit): boolean =>
    leaf.type === "image" && !carrying.kept.has(leaf);
  const left = [...gone];
  for (const unit of come.filter(isImage)) {
    const at = left.findIndex(
      old => isImage(old) && old.leaf.src === unit.leaf.src
    );
    const [old] = at === -1 ? [] : left.splice(at, 1);
    if (!old) continue;
    const leaf = carryNode(old.leaf, unit.leaf, carrying);
    sources.set(unit, { kind: "same", unit: { ...old, leaf } });
  }
  for (const unit of left.filter(isImage)) {
    carrying.losses.add(unit.leaf, blockLooks(unit.leaf));
  }
  return left;
}

/** The fields of a text that are its look and not said in Markdown. */
const NOT_LOOK: ReadonlySet<string> = new Set([
  "type",
  "version",
  "text",
  "format",
  "detail",
  "mode",
  "highlightType",
]);

function lookFields(leaf: RichTextNode): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(leaf).filter(([field]) => !NOT_LOOK.has(field))
  );
}

/** A text's look, as a string to compare; `""` when it has none. */
function lookOf(leaf: RichTextNode | undefined): string {
  if (!leaf || textLooks(leaf).length === 0) return "";
  const letterCase = Number(leaf.format ?? 0) & LETTER_CASE;
  return JSON.stringify([letterCase, lookFields(leaf)]);
}

/** The stored node of one new unit, all of it but its text. */
function leafFor(unit: Unit, source: Source): RichTextNode {
  if (!source) return unit.leaf;
  if (source.kind === "look") {
    const letterCase = Number(source.leaf.format ?? 0) & LETTER_CASE;
    return {
      ...unit.leaf,
      ...lookFields(source.leaf),
      format: unit.format | letterCase,
    };
  }
  // The same character in the same formats, a space's own ones included.
  return source.unit.leaf;
}

/**
 * For each new link, the stored one it continues: the one around the same
 * words, else one with the same address or the same words. A stored link that
 * the Markdown shows as plain words continues itself, if all its words do.
 */
function carryLinks(
  oldUnits: readonly Unit[],
  newUnits: readonly Unit[],
  sources: ReadonlyMap<Unit, Source>,
  carrying: Carrying
): ReadonlyMap<RichTextNode, RichTextNode> {
  const links = new Map<RichTextNode, RichTextNode>();
  // How much of each stored link is not in the new line.
  const left = new Map<RichTextNode, number>();
  for (const { link } of oldUnits) {
    if (link) left.set(link, (left.get(link) ?? 0) + 1);
  }
  for (const unit of newUnits) {
    const source = sources.get(unit);
    const old = source?.kind === "same" ? source.unit.link : undefined;
    if (!old) continue;
    left.set(old, (left.get(old) ?? 0) - 1);
    if (unit.link && !links.has(unit.link)) links.set(unit.link, old);
  }
  for (const [old, missing] of left) {
    if (!isSaid(old) && missing === 0) links.set(old, old);
  }
  const continued = new Set(links.values());
  for (const link of new Set(newUnits.flatMap(unit => unit.link ?? []))) {
    if (links.has(link)) continue;
    const old = [...left.keys()].find(
      candidate =>
        isSaid(candidate) &&
        !continued.has(candidate) &&
        (candidate.url === link.url || labelOf(candidate) === labelOf(link))
    );
    if (!old) continue;
    continued.add(old);
    links.set(link, old);
  }
  // Links that only went away took their settings with them.
  if (newUnits.every(unit => sources.get(unit)?.kind === "same")) return links;
  for (const link of left.keys()) {
    if (!continued.has(link)) carrying.losses.add(link, blockLooks(link));
  }
  return links;
}

const labelOf = (link: RichTextNode): string =>
  childrenOf(link)
    .map(({ text }) => text ?? "")
    .join("");

/** A link as it reads now, with what the stored one has besides. */
function carryLink(
  link: RichTextNode,
  old: RichTextNode | undefined
): RichTextNode {
  if (!old || old === link) return { ...link };
  if (linkKey(old) === linkKey(link)) return { ...old };
  const { url, title, type } = link;
  return { ...old, type, url, title };
}

/** Puts units together again: characters into texts, content into links. */
function assemble(
  units: readonly Unit[],
  sources: ReadonlyMap<Unit, Source>,
  links: ReadonlyMap<RichTextNode, RichTextNode>
): RichTextNode[] {
  const signatures = new Map<RichTextNode, string>();
  const signatureOf = (leaf: RichTextNode): string => {
    const known = signatures.get(leaf);
    if (known !== undefined) return known;
    // A field that is left out is the same as one with what it starts from.
    const { format, style, mode, detail, text: _, version: __, ...rest } = leaf;
    const signature = JSON.stringify([
      format || 0,
      style || "",
      mode ?? "normal",
      detail ?? 0,
      rest,
    ]);
    signatures.set(leaf, signature);
    return signature;
  };
  const looked = new Map<string, RichTextNode>();
  const out: RichTextNode[] = [];
  let around: RichTextNode | undefined;
  let into = out;
  let last: string | undefined;
  for (const unit of units) {
    const source = sources.get(unit);
    const old = source?.kind === "same" ? source.unit.link : undefined;
    const link = unit.link ?? (old && links.get(old));
    if (link !== around) {
      around = link;
      into = out;
      last = undefined;
      if (link) {
        into = [];
        out.push({ ...carryLink(link, links.get(link)), children: into });
      }
    }
    if (!unit.isText) {
      into.push(source?.kind === "same" ? source.unit.leaf : unit.leaf);
      last = undefined;
      continue;
    }
    let leaf = leafFor(unit, source);
    if (source?.kind === "look") {
      // One node for every character that takes this look.
      const signature = signatureOf(leaf);
      leaf = looked.get(signature) ?? leaf;
      looked.set(signature, leaf);
    }
    const signature = signatureOf(leaf);
    const text = into.at(-1);
    if (text && signature === last) text.text = (text.text ?? "") + unit.text;
    else into.push({ ...leaf, text: unit.text });
    last = signature;
  }
  return out;
}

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
  const carrying = { kept, unchanged, losses, names, placed };
  const children = carryChildren(before, after, ROOT, carrying, untouched);
  placeImages(children, images, known.kept, withWritten, losses);
  return children;
}
