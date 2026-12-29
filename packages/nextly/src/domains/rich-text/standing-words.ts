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

import {
  blockLooks,
  type FormattingLoss,
  type Look,
  type LossCount,
  textLooks,
} from "./looks";

/** A look on a word, and the stored node that gives it. */
interface Worn extends Look {
  readonly node: RichTextNode;
  /** Which of the word's characters wear it: `1` or `0` each, `""` for all. */
  readonly on: string;
}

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

/** Scripts written without spaces: each character is compared by itself. */
const UNSPACED =
  "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}";
const LETTER = "[\\p{L}\\p{N}\\p{M}_]";
const WORDS = new RegExp(
  `[${UNSPACED}]\\p{M}*|(?:(?![${UNSPACED}])${LETTER})+|[^\\s\\p{L}\\p{N}\\p{M}_]+`,
  "gu"
);
const HAS_LETTER = new RegExp(LETTER, "u");

const IMAGE = "\u0000image ";
const isImage = ({ text }: { readonly text: string }): boolean =>
  text.startsWith(IMAGE);

/** Tables and rows have settings of their own, which are not a word's look. */
const NOT_WORN: ReadonlySet<string> = new Set(["table", "tablerow"]);

const stringOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** What one text or image of a row adds to it. */
interface Piece {
  readonly start: number;
  readonly end: number;
  readonly looks: readonly Omit<Worn, "on">[];
  readonly hasLetter: boolean;
  readonly image?: string;
}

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
    around: readonly Omit<Worn, "on">[],
    says: boolean
  ): void {
    if (!isPlainRecord(node) || this.kept.has(node)) return;
    if (node.type === "linebreak") {
      this.#endRow(block, says);
      return;
    }
    const isText = typeof node.text === "string";
    const own = isText ? textLooks(node) : blockLooks(node);
    const looks = NOT_WORN.has(node.type)
      ? around
      : [...around, ...own.map(look => ({ ...look, node }))];
    if (isText || node.type === "image") {
      const text = isText ? stringOf(node.text) : ` ${stringOf(node.altText)} `;
      if (text === "") return;
      const start = this.#row.text.length;
      this.#row.text += text;
      this.#pieces.push({
        start,
        end: start + text.length,
        looks,
        hasLetter: HAS_LETTER.test(text),
        ...(isText ? {} : { image: stringOf(node.src) }),
      });
      return;
    }
    const isBlock = node.type !== "link" && node.type !== "autolink";
    const saysNow = says || this.saidAlignment.has(node);
    if (isBlock) this.#endRow(block, says);
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        this.#read(child, block, looks, saysNow);
      }
    }
    if (isBlock) this.#endRow(block, saysNow);
  }

  /** Reads the words of the row that ends, and starts the next. */
  #endRow(block: number, saysAlignment: boolean): void {
    const row = this.#row;
    const pieces = this.#pieces;
    this.#row = { block, text: "" };
    this.#pieces = [];
    if (pieces.length > 0) this.rows.push(row);
    let first = 0;
    const add = (text: string, start: number, worn: readonly Worn[]): void => {
      const isWord = text.startsWith(IMAGE) || HAS_LETTER.test(text);
      if (isWord) this.#place = Math.floor(this.#place) + 1;
      this.list.push({
        text,
        row,
        start,
        end: start + (text.startsWith(IMAGE) ? 0 : text.length),
        place: isWord ? this.#place : this.#place + 0.5,
        worn,
        saysAlignment,
      });
    };
    for (const { image, start, looks } of pieces) {
      if (image === undefined) continue;
      add(
        IMAGE + image,
        start,
        looks.map(look => ({ ...look, on: "" }))
      );
    }
    for (const { 0: text, index } of row.text.matchAll(WORDS)) {
      const end = index + text.length;
      while ((pieces[first]?.end ?? Infinity) <= index) first += 1;
      const under: Piece[] = [];
      for (let i = first; (pieces[i]?.start ?? Infinity) < end; i += 1) {
        const piece = pieces[i];
        if (piece) under.push(piece);
      }
      // The words of an image are the image's, which is one word already.
      if (under.some(({ image }) => image !== undefined)) continue;
      const isWord = HAS_LETTER.test(text);
      add(
        text,
        index,
        // A sign beside words goes with them; one that is all its text is looked at.
        isWord || !under.some(({ hasLetter }) => hasLetter)
          ? wornBy(under, index, end)
          : []
      );
    }
  }
}

/** The looks of the pieces a word is made of, each with the characters it is on. */
function wornBy(under: readonly Piece[], start: number, end: number): Worn[] {
  const [only, ...others] = under;
  if (only && others.length === 0) {
    return only.looks.map(look => ({ ...look, on: "" }));
  }
  const worn = new Map<string, { look: Omit<Worn, "on">; on: string[] }>();
  for (const piece of under) {
    for (const look of piece.looks) {
      const key = keyOf(look);
      const found = worn.get(key) ?? {
        look,
        on: Array.from({ length: end - start }, () => "0"),
      };
      worn.set(key, found);
      const to = Math.min(end, piece.end) - start;
      found.on.fill("1", Math.max(start, piece.start) - start, to);
    }
  }
  return [...worn.values()].map(({ look, on }) => ({
    ...look,
    on: on.includes("0") ? on.join("") : "",
  }));
}

const keyOf = ({ formatting, setting }: Look): string =>
  `${formatting}\n${setting}`;

/** Whether a word wears a look wherever a stored one did. */
function wears(word: Word, look: Worn): boolean {
  return word.worn.some(
    worn =>
      worn.formatting === look.formatting &&
      worn.setting === look.setting &&
      (worn.on === "" ||
        (look.on !== "" &&
          [...look.on].every((on, i) => on === "0" || worn.on[i] === "1")))
  );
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
          .map(look => `${keyOf(look)}\n${look.on}`)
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
    word.worn
      .filter(
        look =>
          !wears(now, look) &&
          !(look.formatting === "alignment" && now.saysAlignment)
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

function wordsOf({ first, last }: Phrase): string {
  if (isImage(first)) return first.text.slice(IMAGE.length);
  const { text } = first.row;
  const words = text.slice(first.start, last.end).replace(/\s+/g, " ").trim();
  return words.length > MAX_WORDS
    ? `${words.slice(0, MAX_WORDS - 3)}...`
    : words;
}

/** Where a link goes, as the Markdown of one says it after its words. */
const ADDRESS =
  /\]\((?:<[^<>]*>|(?:\\.|\([^()\s]*\)|[^()\s\\])*)(?:\s+"(?:\\.|[^"\\])*")?\)/g;

/** A line of Markdown as the words a reader sees in it, without an image's caption: no row has that. */
const seen = (line: string): string[] =>
  line
    .replace(ADDRESS, "]")
    .replace(/<figcaption>[^<]*<\/figcaption>/g, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\\(?=[^\s\w])|[*~]/g, "")
    .match(WORDS)
    ?.filter(word => HAS_LETTER.test(word)) ?? [];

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
  for (const [block, inIt] of byBlock) {
    const place = blocks.find(({ from, to }) => from <= block && block < to);
    if (!place) continue;
    const first = markdown.slice(0, place.start).split("\n").length;
    const texts = markdown.slice(place.start, place.end).split("\n");
    const words = texts.flatMap((text, i) =>
      seen(text).map(word => ({ word, line: first + i }))
    );
    let at = 0;
    let line = first;
    let misses = 0;
    for (const row of inIt) {
      const wanted = seen(row.text);
      if (wanted.length === 0) {
        // Signs alone: the next line that has them.
        const sign = row.text.trim();
        const on = texts.findIndex(
          (text, i) => first + i >= line && text.includes(sign)
        );
        if (on !== -1) line = first + on;
      } else if (misses < MAX_MISSES) {
        const found = placeOf(words, wanted, at);
        if (found === -1) misses += 1;
        else {
          line = words[found]?.line ?? line;
          at = found + wanted.length;
        }
      }
      lines.set(row, line);
    }
  }
  return lines;
}

/** Where some words stand side by side, from a place on, or -1. */
function placeOf(
  words: readonly { readonly word: string }[],
  wanted: readonly string[],
  from: number
): number {
  for (let at = from; at + wanted.length <= words.length; at += 1) {
    if (wanted.every((word, i) => words[at + i]?.word === word)) return at;
  }
  return -1;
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
  const named = new Map<unknown, Set<string>>();
  const result: FormattingLoss[] = [];
  if (now && old.some(({ worn }) => worn.length > 0)) {
    const words = new Words(after, kept, counted.saidAlignment);
    const current = words.list;
    const marks = new Map([...marksOf(old), ...marksOf(current)]);
    const losses: Loss[] = [];
    for (const standing of byText(old, current).values()) {
      if (standing.after.length > 0) {
        for (const loss of lossesAmong(standing, marks)) losses.push(loss);
      }
    }
    for (const { look } of losses) {
      const names = named.get(look.node) ?? new Set();
      named.set(look.node, names.add(look.formatting));
    }
    const phrases = phrasesOf(losses);
    const told = phrases.slice(0, MAX_NAMED);
    const blocks = new Set(told.map(({ first }) => first.row.block));
    const lines = linesOf(words.rows, blocks, now);
    for (const phrase of told) {
      result.push({
        formatting: phrase.look.formatting,
        count: 1,
        words: wordsOf(phrase),
        line: lines.get(phrase.first.row),
      });
    }
    for (const { look } of phrases.slice(MAX_NAMED)) {
      counted.addPlaces(look.formatting, 1);
    }
  }
  const rest = counted.list(
    (node, formatting) => named.get(node)?.has(formatting) === true
  );
  return [...result, ...rest];
}
