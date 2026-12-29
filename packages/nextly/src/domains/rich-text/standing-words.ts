/**
 * Names every look that went from words which are still in the text.
 *
 * What a change carries over is decided place by place (`carry-over.ts`), and
 * a word taken out of its place may stand in another: a paragraph is split in
 * two, a sentence moves, two items are joined. So the whole of the stored text
 * and the whole of the new one are compared at the end, word by word, each
 * with every look it wears: its own, its link's, its block's and its cell's.
 * A word that wears one no more is named, with the line it stands on, so that
 * whoever made the change can find it and put the look back.
 *
 * A word written more than once is followed by how it looks, and then by the
 * words beside it (`pairWords`).
 *
 * @module domains/rich-text/standing-words
 */

import type { RichTextNode } from "@nextlyhq/blocks-engine";
import { isPlainRecord } from "@nextlyhq/blocks-engine/format";

import type { RichTextMarkdown } from "../../shared/lib/rich-text-markdown";

import { childrenOf } from "./carrying";
import {
  blockLooks,
  type FormattingLoss,
  type Look,
  type LossCount,
  textLooks,
} from "./looks";
import { placesIn } from "./places-in";
import { cutShort, hasLetter, wordsAndSigns, wordsOf } from "./words";

/** A look on a word, and the stored node that gives it. */
interface Worn extends Look {
  readonly node: RichTextNode;
  /** Which of the word's characters wear it, from one to before another; left out for all. */
  readonly on?: readonly Range[];
}

type Range = readonly [from: number, to: number];

/** One line of a document's content: what stands between two breaks. */
interface Row {
  /** Which child of the document it is in. */
  readonly block: number;
  text: string;
}

/** One word of a document, or an image. */
interface Word {
  readonly text: string;
  readonly row: Row;
  readonly start: number;
  readonly end: number;
  /** Its place among the words. A sign between two of them is half a place on. */
  readonly place: number;
  readonly worn: readonly Worn[];
  /** Whether the new Markdown itself says how its paragraph is aligned. */
  readonly saysAlignment: boolean;
}

/** A look that a word had in the stored text and has not where it stands now. */
interface Loss {
  readonly look: Worn;
  readonly now: Word;
}

// ============================================================
// The words of a document
// ============================================================

const IMAGE = "\u0000image ";
const isImage = ({ text }: { readonly text: string }): boolean =>
  text.startsWith(IMAGE);

/** Tables and rows have settings of their own, which are not a word's look. */
const NOT_WORN: ReadonlySet<string> = new Set(["table", "tablerow"]);

const stringOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** A look that is on everything in a node. */
type NodeLook = Omit<Worn, "on">;

/** What one text or image of a row adds to it. */
interface Piece {
  readonly start: number;
  readonly end: number;
  readonly looks: readonly NodeLook[];
  readonly hasLetter: boolean;
  readonly image?: string;
}

const isText = ({ text }: RichTextNode): boolean => typeof text === "string";

class Words {
  readonly list: Word[] = [];
  /** Every row that has something in it, in their order. */
  readonly rows: Row[] = [];
  #row: Row = { block: 0, text: "" };
  #pieces: Piece[] = [];
  #place = 0;

  constructor(
    children: readonly RichTextNode[],
    readonly kept: ReadonlySet<unknown>,
    readonly saidAlignment: ReadonlySet<unknown>
  ) {
    children.forEach((child, block) => {
      this.#endRow(block, false);
      this.#read(child, block, [], false);
    });
    this.#endRow(0, false);
  }

  #read(
    node: RichTextNode,
    block: number,
    around: readonly NodeLook[],
    says: boolean
  ): void {
    if (!isPlainRecord(node) || this.kept.has(node)) return;
    if (node.type === "linebreak") {
      this.#endRow(block, says);
      return;
    }
    const own = isText(node) ? textLooks(node) : blockLooks(node);
    const looks = NOT_WORN.has(node.type)
      ? around
      : [...around, ...own.map(look => ({ ...look, node }))];
    if (isText(node) || node.type === "image") this.#addPiece(node, looks);
    else this.#readChildren(node, block, looks, says);
  }

  #readChildren(
    node: RichTextNode,
    block: number,
    looks: readonly NodeLook[],
    says: boolean
  ): void {
    const isBlock = node.type !== "link" && node.type !== "autolink";
    const saysNow = says || this.saidAlignment.has(node);
    if (isBlock) this.#endRow(block, says);
    for (const child of childrenOf(node)) {
      this.#read(child, block, looks, saysNow);
    }
    if (isBlock) this.#endRow(block, saysNow);
  }

  #addPiece(node: RichTextNode, looks: readonly NodeLook[]): void {
    const isWords = isText(node);
    const text = isWords ? stringOf(node.text) : ` ${stringOf(node.altText)} `;
    if (text === "") return;
    const start = this.#row.text.length;
    this.#row.text += text;
    this.#pieces.push({
      start,
      end: start + text.length,
      looks,
      hasLetter: hasLetter(text),
      ...(isWords ? {} : { image: stringOf(node.src) }),
    });
  }

  /** Reads the words of the row that ends, and starts the next. */
  #endRow(block: number, saysAlignment: boolean): void {
    const row = this.#row;
    const pieces = this.#pieces;
    this.#row = { block, text: "" };
    this.#pieces = [];
    if (pieces.length === 0) return;
    this.rows.push(row);
    this.#addImages(pieces, row, saysAlignment);
    let first = 0;
    for (const { 0: text, index } of wordsAndSigns(row.text)) {
      const end = index + text.length;
      while ((pieces[first]?.end ?? Infinity) <= index) first += 1;
      const under = piecesUnder(pieces, first, end);
      // The words of an image are the image's, which is one word already.
      if (under.some(({ image }) => image !== undefined)) continue;
      const isWord = hasLetter(text);
      // A sign beside words goes with them; one that is all its text is looked at.
      const isLookedAt = isWord || !under.some(piece => piece.hasLetter);
      const worn = isLookedAt ? wornBy(under, index, end) : [];
      this.#add({ text, row, start: index, end, worn, saysAlignment }, isWord);
    }
  }

  /** Each image of a row is one word, whatever its own words are. */
  #addImages(pieces: readonly Piece[], row: Row, saysAlignment: boolean): void {
    for (const { image, start, looks } of pieces) {
      if (image === undefined) continue;
      const word = { text: IMAGE + image, row, start, end: start };
      this.#add({ ...word, worn: looks, saysAlignment }, true);
    }
  }

  #add(word: Omit<Word, "place">, isWord: boolean): void {
    if (isWord) this.#place = Math.floor(this.#place) + 1;
    const place = isWord ? this.#place : this.#place + 0.5;
    this.list.push({ ...word, place });
  }
}

/** The pieces from one on that start before a place. */
function piecesUnder(
  pieces: readonly Piece[],
  first: number,
  end: number
): Piece[] {
  let last = first;
  while ((pieces[last]?.start ?? Infinity) < end) last += 1;
  return pieces.slice(first, last);
}

/** The looks of the pieces a word is made of, each with the characters it is on. */
function wornBy(
  under: readonly Piece[],
  start: number,
  end: number
): readonly Worn[] {
  const [only, ...others] = under;
  if (only && others.length === 0) return only.looks;
  const worn = new Map<string, { look: NodeLook; on: [number, number][] }>();
  for (const piece of under) {
    const from = Math.max(start, piece.start) - start;
    const to = Math.min(end, piece.end) - start;
    for (const look of piece.looks) {
      const key = keyOf(look);
      const found = worn.get(key) ?? { look, on: [] };
      worn.set(key, found);
      const last = found.on.at(-1);
      // Beside the last, or that one again where a piece has a look twice.
      if (last && last[1] >= from) last[1] = to;
      else found.on.push([from, to]);
    }
  }
  return [...worn.values()].map(({ look, on }) => {
    const [[from, to] = [0, 0], ...more] = on;
    const isWhole = more.length === 0 && from === 0 && to === end - start;
    return isWhole ? look : { ...look, on };
  });
}

const keyOf = ({ formatting, setting }: Look): string =>
  `${formatting}\n${setting}`;

/** Whether all of some characters are among others, both in their order. */
function covers(
  worn: readonly Range[],
  asked: readonly Range[] | undefined
): boolean {
  if (!asked) return false;
  let at = 0;
  return asked.every(([from, to]) => {
    while ((worn[at]?.[1] ?? Infinity) < to) at += 1;
    const found = worn[at];
    return found !== undefined && found[0] <= from;
  });
}

/** The looks of a stored word that the new one doesn't wear wherever the stored one did. */
function notWorn(word: Word, now: Word): Worn[] {
  const wornNow = new Map(now.worn.map(look => [keyOf(look), look]));
  return word.worn.filter(look => {
    const worn = wornNow.get(keyOf(look));
    return !worn || (worn.on !== undefined && !covers(worn.on, look.on));
  });
}

// ============================================================
// Which of them lost a look
// ============================================================

interface Standing {
  readonly before: Word[];
  readonly after: Word[];
}

/** The words of both documents by how they are written. */
function byText(
  before: readonly Word[],
  after: readonly Word[]
): Map<string, Standing> {
  const found = new Map<string, Standing>();
  for (const word of before) {
    const same = found.get(word.text);
    if (same) same.before.push(word);
    else found.set(word.text, { before: [word], after: [] });
  }
  for (const word of after) found.get(word.text)?.after.push(word);
  return found;
}

/** What pairs of one word are found by: how it looks, and what stands beside it. */
interface Marks {
  readonly looks: string;
  readonly before: string;
  readonly after: string;
}

/** From the surest sign that two are the same word to none but their order. */
const WAYS: readonly ((marks: Marks) => string)[] = [
  ({ looks, before, after }) => `${looks}\n${before}\n${after}`,
  ({ looks, before }) => `${looks}\n${before}`,
  ({ looks, after }) => `${looks}\n${after}`,
  ({ looks }) => looks,
  ({ before, after }) => `${before}\n${after}`,
  ({ before }) => before,
  ({ after }) => after,
  () => "",
];

/**
 * Pairs the places a word stood in with those it stands in now, each with one
 * other. Those that look the same come first, so what is left over is what
 * looks different: a word that stood twice, once red, and stands once now
 * without the red is the one that was never red. Each way goes over the words
 * once, however often one word is written.
 */
function pairWords(
  { before, after }: Standing,
  marks: ReadonlyMap<Word, Marks>
): Map<Word, Word> {
  const pairs = new Map<Word, Word>();
  let from = [...before];
  let to = [...after];
  for (const way of WAYS) {
    if (from.length === 0 || to.length === 0) break;
    const signOf = (word: Word): string => {
      const found = marks.get(word);
      return found ? way(found) : "";
    };
    const open = new Map<string, Word[]>();
    // Taken from the end, so that the first comes out first.
    for (const word of to.reverse()) {
      const sign = signOf(word);
      const found = open.get(sign);
      if (found) found.push(word);
      else open.set(sign, [word]);
    }
    const taken = new Set<Word>();
    from = from.filter(word => {
      const match = open.get(signOf(word))?.pop();
      if (!match) return true;
      pairs.set(word, match);
      taken.add(match);
      return false;
    });
    to = to.reverse().filter(word => !taken.has(word));
  }
  return pairs;
}

/** The marks of each word of a document. */
function marksOf(words: readonly Word[]): Map<Word, Marks> {
  return new Map(
    words.map((word, i) => [
      word,
      {
        looks: word.worn
          .map(look => `${keyOf(look)}\n${look.on?.join(" ") ?? ""}`)
          .sort()
          .join("\n"),
        before: words[i - 1]?.text ?? "",
        after: words[i + 1]?.text ?? "",
      },
    ])
  );
}

function lossesAmong(
  standing: Standing,
  marks: ReadonlyMap<Word, Marks>
): Loss[] {
  return [...pairWords(standing, marks)].flatMap(([word, now]) =>
    notWorn(word, now)
      .filter(
        ({ formatting }) => formatting !== "alignment" || !now.saysAlignment
      )
      .map(look => ({ look, now }))
  );
}

// ============================================================
// In words
// ============================================================

/** Words that stand side by side and lost the same look. An image among them is named only alone. */
interface Phrase {
  readonly look: Worn;
  first: Word;
  last: Word;
}

function phrasesOf(losses: readonly Loss[]): Phrase[] {
  const phrases: Phrase[] = [];
  const open = new Map<string, Phrase>();
  const sorted = [...losses].sort((a, b) => a.now.place - b.now.place);
  for (const { look, now } of sorted) {
    const key = keyOf(look);
    const phrase = open.get(key);
    if (
      phrase &&
      phrase.last.row === now.row &&
      now.place - phrase.last.place <= 1
    ) {
      if (isImage(phrase.first) && !isImage(now)) phrase.first = now;
      phrase.last = now;
    } else {
      const next = { look, first: now, last: now };
      phrases.push(next);
      open.set(key, next);
    }
  }
  return phrases;
}

/** Words of this many characters are enough to know them by. */
const MAX_WORDS = 80;
/** This many losses are named one by one, and the rest counted. */
export const MAX_NAMED = 50;

function spoken({ first, last }: Phrase): string {
  if (isImage(first)) return first.text.slice(IMAGE.length);
  const { text } = first.row;
  const words = text.slice(first.start, last.end).replace(/\s+/g, " ").trim();
  return cutShort(words, MAX_WORDS);
}

/** Where a link goes, as the Markdown of one says it after its words. */
const ADDRESS =
  /\]\((?:<[^<>]*>|(?:\\.|\([^()\s]*\)|[^()\s\\])*)(?:\s+"(?:\\.|[^"\\])*")?\)/g;

/** A line of Markdown as the words a reader sees in it, without an image's caption: no row has that. */
const seen = (line: string): readonly string[] =>
  // A character beside emphasis can be written by its number.
  wordsOf(
    line
      .replace(ADDRESS, "]")
      .replace(/<figcaption>[^<]*<\/figcaption>/g, "")
      .replace(/<\/?[a-z][^<>]*>/gi, "")
      .replace(/\\(?=[^\s\w]|_)|[*~_]/g, "")
      .replace(/&#(\d{1,7});/g, (written, code: string) =>
        Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : written
      )
  );

/** Rows of a block that aren't found in its Markdown before no more are looked for. */
const MAX_MISSES = 20;

/**
 * The line of the new Markdown each row of some blocks starts on. The rows of
 * a block stand in its Markdown in their order, so each is looked for from
 * where the one before it ended: the same words in two rows are not mistaken
 * for each other. A row whose words the Markdown writes in another way has the
 * line that was reached.
 */
function linesOf(
  rows: readonly Row[],
  asked: ReadonlySet<number>,
  { markdown, blocks }: RichTextMarkdown
): Map<Row, number> {
  const byBlock = new Map<number, Row[]>();
  for (const row of rows) {
    if (!asked.has(row.block)) continue;
    const found = byBlock.get(row.block);
    if (found) found.push(row);
    else byBlock.set(row.block, [row]);
  }
  const lines = new Map<Row, number>();
  for (const [at, inIt] of byBlock) {
    const place = blocks.find(({ from, to }) => from <= at && at < to);
    if (!place) continue;
    const before = markdown.slice(0, place.start).split("\n").length - 1;
    const block = new BlockLines(markdown.slice(place.start, place.end));
    for (const row of inIt) lines.set(row, before + block.lineOf(row.text));
  }
  return lines;
}

/** The lines of one block's Markdown, which its rows are looked for in, one after another. */
class BlockLines {
  readonly #lines: readonly string[];
  readonly #words: string[] = [];
  /** The line each word is on, counted from 1. */
  readonly #on: number[] = [];
  #at = 0;
  #line = 1;
  #misses = 0;

  constructor(markdown: string) {
    this.#lines = markdown.split("\n");
    this.#lines.forEach((line, i) => {
      for (const word of seen(line)) {
        this.#words.push(word);
        this.#on.push(i + 1);
      }
    });
  }

  /** The line a row starts on, looked for from where the one before it ended. */
  lineOf(row: string): number {
    const wanted = seen(row);
    if (wanted.length === 0) this.#goToSign(row.trim());
    else if (this.#misses < MAX_MISSES) this.#goToWords(wanted);
    return this.#line;
  }

  /** Signs alone: the next line that has them. */
  #goToSign(sign: string): void {
    const on = this.#lines.findIndex(
      (line, i) => i + 1 >= this.#line && line.includes(sign)
    );
    if (on !== -1) this.#line = on + 1;
  }

  #goToWords(wanted: readonly string[]): void {
    const from = this.#at;
    const [found] = placesIn(this.#words, wanted, { from, most: 1 });
    if (found === undefined) {
      this.#misses += 1;
      return;
    }
    this.#line = this.#on[found] ?? this.#line;
    this.#at = found + wanted.length;
  }
}

/**
 * Everything a change lost: first the looks that went from words still in the
 * text, in the order the words stand there, then what else was counted.
 *
 * @param before - the stored children
 * @param after - the new children
 * @param now - the Markdown of the new document
 * @param kept - the stored nodes placeholders stand for, which are never opened
 * @param counted - what the change counted as it was made
 */
export function lossesOf(
  before: readonly RichTextNode[],
  after: readonly RichTextNode[],
  now: RichTextMarkdown | null,
  kept: ReadonlySet<unknown>,
  counted: LossCount
): FormattingLoss[] {
  const old = new Words(before, kept, new Set()).list;
  const words = new Words(after, kept, counted.saidAlignment);
  const losses = now ? lossesBetween(old, words.list) : [];
  const named = new Map<unknown, Set<string>>();
  for (const { look } of losses) {
    const names = named.get(look.node) ?? new Set();
    named.set(look.node, names.add(look.formatting));
  }
  const phrases = phrasesOf(losses);
  const told = phrases.slice(0, MAX_NAMED);
  for (const { look } of phrases.slice(MAX_NAMED)) {
    counted.addPlaces(look.formatting, 1);
  }
  const blocks = new Set(told.map(({ first }) => first.row.block));
  const lines = now ? linesOf(words.rows, blocks, now) : new Map<Row, number>();
  const result = told.map(
    (phrase): FormattingLoss => ({
      formatting: phrase.look.formatting,
      count: 1,
      words: spoken(phrase),
      line: lines.get(phrase.first.row),
    })
  );
  const rest = counted.list(
    (node, formatting) => named.get(node)?.has(formatting) === true
  );
  return [...result, ...rest];
}

/** Every look that went from a word which stands in both documents. */
function lossesBetween(old: readonly Word[], current: readonly Word[]): Loss[] {
  if (!old.some(({ worn }) => worn.length > 0)) return [];
  const marks = new Map([...marksOf(old), ...marksOf(current)]);
  return [...byText(old, current).values()].flatMap(standing =>
    standing.after.length > 0 ? lossesAmong(standing, marks) : []
  );
}
