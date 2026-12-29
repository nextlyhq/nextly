/**
 * The Markdown converter's inline content: the words of a paragraph, a
 * heading, a cell or a link, with their formats, links and images.
 *
 * Formats are written as delimiters that readers judge by the characters
 * beside them, so a line is read into pieces first and written once every
 * piece's neighbours are known.
 *
 * @module lib/rich-text-markdown-inline
 */

import type { TEXT_FORMAT as EngineTextFormat } from "@nextlyhq/blocks-engine";
import { isFollowedLink, isPlainRecord } from "@nextlyhq/blocks-engine/format";

import { isUrlSafe } from "./rich-text-address";
import {
  childrenOf,
  CONTROL,
  escapeAttribute,
  escapeOneLine,
  escapeText,
  reference,
  type StoredNode,
  textOf,
  typeOf,
  wordsOf,
  writeTarget,
} from "./rich-text-markdown-text";

/**
 * Lexical's format bits. The type is the engine's own constant, so a bit that
 * is added or renumbered there stops this file compiling.
 */
export const TEXT_FORMAT: typeof EngineTextFormat = {
  BOLD: 1,
  ITALIC: 2,
  STRIKETHROUGH: 4,
  UNDERLINE: 8,
  CODE: 16,
  SUBSCRIPT: 32,
  SUPERSCRIPT: 64,
  HIGHLIGHT: 128,
  LOWERCASE: 256,
  UPPERCASE: 512,
  CAPITALIZE: 1024,
};

/**
 * How many containers deep the Markdown goes. A container below that is a
 * placeholder, so a value nested thousands deep neither overflows the stack
 * nor is written with an indent that grows with every level.
 */
export const MAX_DEPTH = 32;

/** The kind of a placeholder for stored data that is not a node. */
const UNKNOWN_KIND = "unknown";

const LINE_ENDING = /\r\n?|\n/;

/** A placeholder as it was written, and the stored node it stands for. */
export interface StoredPlaceholder {
  readonly number: number;
  readonly kind: string;
  /** The words the block shows, on one line. */
  readonly words: string;
  /** The whole tag, as a reader finds it again. */
  readonly tag: string;
  readonly node: unknown;
  /** Whether the node is stored as a block, not inside a line of text. */
  readonly isBlock: boolean;
}

/** What one conversion keeps between its nodes. */
export interface Conversion {
  /** The document's placeholders so far, in reading order. */
  placeholders: StoredPlaceholder[];
  /** Set when a table cell holds what no cell can. */
  cellRefused: boolean;
}

/** Where a node stands. */
export interface Place {
  readonly conversion: Conversion;
  readonly depth: number;
}

/**
 * How a line of inline content is written: `paragraph` may span lines and
 * start with anything; `line` is one line (a heading, a cell); `label` is the
 * words of a link.
 */
type InlineMode = "paragraph" | "line" | "cell" | "label";

export const below = (place: Place): Place => ({
  ...place,
  depth: place.depth + 1,
});

/** One stretch of inline content that is written the same way throughout. */
type Piece =
  | {
      kind: "text" | "code";
      text: string;
      marks: number;
      /** Only spaces, split from a delimited text. */
      isSpace?: boolean;
    }
  /** Finished Markdown: a link, an image, a placeholder. */
  | { kind: "atom"; text: string; marks: 0; isSpace?: undefined }
  | { kind: "break"; text: ""; marks: 0; isSpace?: undefined };

interface Mark {
  readonly bit: number;
  readonly open: string;
  readonly close: string;
  /** For bold and italic: the same delimiter in the other character. */
  readonly other?: Mark;
}

const tag = (bit: number, name: string): Mark => ({
  bit,
  open: `<${name}>`,
  close: `</${name}>`,
});
const delimiter = (bit: number, run: string, other?: Mark): Mark => ({
  bit,
  open: run,
  close: run,
  other,
});

const { BOLD, ITALIC, STRIKETHROUGH } = TEXT_FORMAT;

/**
 * The formats Markdown can carry besides code, outermost first where two
 * cover the same words.
 */
const MARKS: readonly Mark[] = [
  tag(TEXT_FORMAT.HIGHLIGHT, "mark"),
  tag(TEXT_FORMAT.UNDERLINE, "u"),
  tag(TEXT_FORMAT.SUPERSCRIPT, "sup"),
  tag(TEXT_FORMAT.SUBSCRIPT, "sub"),
  delimiter(BOLD, "**", delimiter(BOLD, "__")),
  delimiter(ITALIC, "*", delimiter(ITALIC, "_")),
  delimiter(STRIKETHROUGH, "~~"),
];

const ALL_MARKS = MARKS.reduce((bits, mark) => bits | mark.bit, 0);

/** The formats written as delimiters, which cannot stand beside a space. */
const DELIMITED = BOLD | ITALIC | STRIKETHROUGH;

export function placeholder(
  node: unknown,
  { conversion }: Place,
  isBlock = false
): string {
  const { placeholders } = conversion;
  const number = placeholders.length + 1;
  const kind = typeOf(node) || UNKNOWN_KIND;
  const words = wordsOf(node);
  const text = words ? ` text="${escapeAttribute(words)}"` : "";
  const tag = `<nextly-block number="${number}" kind="${escapeAttribute(kind)}"${text} />`;
  placeholders.push({ number, kind, words, tag, node, isBlock });
  return tag;
}

export function writeImage(
  node: StoredNode,
  place: Place,
  isBlock = false
): string {
  const { src, altText, title, caption } = node;
  const alt = textOf(altText);
  const words = textOf(caption);
  // An image whose address may not be written stays as a placeholder, which
  // carries its alt text and caption.
  if (!isUrlSafe(src) || alt === undefined || words === undefined) {
    return placeholder(node, place, isBlock);
  }
  const image = `![${escapeOneLine(alt, { inLabel: true })}]${writeTarget(src, title)}`;
  return words
    ? `${image}<figcaption>${escapeOneLine(words)}</figcaption>`
    : image;
}

/** An address that can be written as `<address>`, where nothing is escaped. */
const BARE_ADDRESS = /^https?:\/\/[^\s<>\\]+$/i;
const BARE_MAILBOX = /^[\w.+-]+@[A-Za-z\d-]+(?:\.[A-Za-z\d-]+)+$/;

/**
 * An address the editor linked as it was typed, in Markdown's own form for
 * one, or `undefined` when the node is more than its address.
 */
function writeAutolink(node: StoredNode, url: string): string | undefined {
  const [only, ...others] = childrenOf(node);
  const label =
    node.type === "autolink" &&
    others.length === 0 &&
    !node.title &&
    isPlainRecord(only) &&
    only.type === "text" &&
    !only.format
      ? textOf(only.text)
      : undefined;
  if (label === undefined) return undefined;
  const isWeb =
    label === url &&
    BARE_ADDRESS.test(url) &&
    !CONTROL.test(url) &&
    !/&[#\dA-Za-z]+;/.test(url);
  const isMailbox = url === `mailto:${label}` && isMarkdownMailbox(label);
  return isWeb || isMailbox ? `<${label}>` : undefined;
}

/** Whether `<label>` is an e-mail address to every Markdown reader. */
function isMarkdownMailbox(label: string): boolean {
  if (!BARE_MAILBOX.test(label)) return false;
  // Between its dots a host has at most 63 characters, none of its ends a `-`.
  const host = label.slice(label.indexOf("@") + 1);
  return host
    .split(".")
    .every(
      part => part.length <= 63 && !part.startsWith("-") && !part.endsWith("-")
    );
}

/** Reads inline nodes into pieces, joining neighbours written the same way. */
function readInline(
  nodes: readonly unknown[],
  place: Place,
  mode: InlineMode,
  pieces: Piece[] = []
): Piece[] {
  for (const node of nodes) {
    if (node === null || node === undefined) continue;
    const type = typeOf(node);
    if (!isPlainRecord(node) || type === undefined) {
      pieces.push(atom(placeholder(node, place)));
      continue;
    }
    switch (type) {
      case "text":
      case "tab":
      case "code-highlight":
        readText(node, place, pieces);
        break;
      case "linebreak":
        pieces.push({ kind: "break", text: "", marks: 0 });
        break;
      case "link":
      case "autolink":
        readLink(node, place, mode, pieces);
        break;
      case "image":
        pieces.push(atom(writeImage(node, place)));
        break;
      default:
        pieces.push(atom(placeholder(node, place)));
    }
  }
  return pieces;
}

const atom = (text: string): Piece => ({ kind: "atom", text, marks: 0 });

function readText(node: StoredNode, place: Place, pieces: Piece[]): void {
  const text = textOf(node.text);
  if (text === undefined) {
    pieces.push(atom(placeholder(node, place)));
    return;
  }
  const format = typeof node.format === "number" ? node.format : 0;
  const kind = format & TEXT_FORMAT.CODE ? "code" : "text";
  const marks = format & ALL_MARKS;
  text.split(LINE_ENDING).forEach((line, index) => {
    if (index > 0) pieces.push({ kind: "break", text: "", marks: 0 });
    if (line === "") return;
    const last = pieces.at(-1);
    if (last?.kind === kind && last.marks === marks) last.text += line;
    else pieces.push({ kind, text: line, marks });
  });
}

function readLink(
  node: StoredNode,
  place: Place,
  mode: InlineMode,
  pieces: Piece[]
): void {
  if (place.depth >= MAX_DEPTH) {
    pieces.push(atom(placeholder(node, place)));
    return;
  }
  const { url } = node;
  // A link inside a link, one its author took off, and one whose address may
  // not be written are their words alone.
  if (mode === "label" || !isFollowedLink(node) || !isUrlSafe(url)) {
    readInline(childrenOf(node), below(place), mode, pieces);
    return;
  }
  const label = () =>
    writeInline(
      readInline(childrenOf(node), below(place), "label"),
      "label",
      place
    );
  pieces.push(
    atom(
      writeAutolink(node, url) ?? `[${label()}]${writeTarget(url, node.title)}`
    )
  );
}

/**
 * Splits the spaces at the ends of a delimited text from its words, because a
 * delimiter beside a space is a plain character.
 */
function splitSpaces(pieces: readonly Piece[]): Piece[] {
  return pieces.flatMap((piece): Piece[] => {
    if (piece.kind !== "text" || !(piece.marks & DELIMITED)) return [piece];
    const { marks, text } = piece;
    const words = text.trim();
    const start = text.length - text.trimStart().length;
    const end = start + words.length;
    const parts: Piece[] = [
      { kind: "text", marks, text: text.slice(0, start), isSpace: true },
      { kind: "text", marks, text: words },
      { kind: "text", marks, text: text.slice(end), isSpace: true },
    ];
    return parts.filter(part => part.text !== "");
  });
}

/** The formats that close and open between two pieces. */
interface Boundary {
  readonly closes: string;
  readonly opens: string;
}

const NO_BOUNDARY: Boundary = { closes: "", opens: "" };

/**
 * For each piece and mark, where the unbroken stretch of the mark ends. A
 * delimiter that ends before a space does not stretch over it.
 */
function stretchesOf(
  pieces: readonly Piece[],
  shared: readonly number[]
): Map<Mark, number[]> {
  const written = pieces.map((piece, i) =>
    piece.isSpace ? piece.marks & (~DELIMITED | (shared[i] ?? 0)) : piece.marks
  );
  const ends = new Map<Mark, number[]>();
  for (const mark of MARKS) {
    const end: number[] = [];
    for (let i = pieces.length - 1; i >= 0; i--) {
      const goesOn = ((written[i + 1] ?? 0) & mark.bit) !== 0;
      end[i] = goesOn ? (end[i + 1] ?? i) : i;
    }
    ends.set(mark, end);
  }
  return ends;
}

/**
 * For each piece, the formats it shares with everything after it up to and
 * including the next one that is not a space.
 */
function sharedPastSpaces(pieces: readonly Piece[]): number[] {
  const shared: number[] = [];
  for (let i = pieces.length - 1; i >= 0; i--) {
    const next = pieces[i + 1];
    const onwards = next?.isSpace ? (shared[i + 1] ?? 0) : (next?.marks ?? 0);
    shared[i] = (pieces[i]?.marks ?? 0) & onwards;
  }
  return shared;
}

/**
 * How many of the open marks stay open for a piece. They nest, so one that
 * ends closes every mark inside it.
 */
function staysOpen(
  open: readonly Mark[],
  piece: Piece | undefined,
  shared: number
): number {
  const lasting = (marks: number): number => {
    const ended = open.findIndex(mark => !(marks & mark.bit));
    return ended === -1 ? open.length : ended;
  };
  if (!piece?.isSpace) return lasting(piece?.marks ?? 0);
  // A delimiter that would close straight after a space closes before it.
  const beyond = lasting(shared);
  const early = open.findIndex(
    (mark, i) => i >= beyond && (mark.bit & DELIMITED) !== 0
  );
  const stays = lasting(piece.marks);
  return early === -1 ? stays : Math.min(early, stays);
}

/**
 * The formats to close and open before each piece, and after the last. Where
 * several start together the one that lasts longest is outermost, so as few
 * as possible close early and open again.
 */
function boundariesOf(pieces: readonly Piece[]): Boundary[] {
  const shared = sharedPastSpaces(pieces);
  const ends = stretchesOf(pieces, shared);
  const open: Mark[] = [];
  return [...pieces, undefined].map((piece, i) => {
    const closing = open.splice(staysOpen(open, piece, shared[i] ?? 0));
    const closes = closing
      .reverse()
      .map(mark => mark.close)
      .join("");
    const isOpen = open.reduce((bits, mark) => bits | mark.bit, 0);
    // A delimiter opens at the next word, never in front of a space.
    const wanted = (piece?.marks ?? 0) & (piece?.isSpace ? ~DELIMITED : ~0);
    const starting = MARKS.filter(mark => wanted & ~isOpen & mark.bit).sort(
      (a, b) => (ends.get(b)?.[i] ?? 0) - (ends.get(a)?.[i] ?? 0)
    );
    // Straight after a closing `*`, an opening one would join its run, which
    // readers may then pair another way. `_` is a run of its own.
    const written =
      closes.endsWith("*") && starting[0]?.other
        ? starting.map(mark => mark.other ?? mark)
        : starting;
    open.push(...written);
    return { closes, opens: written.map(mark => mark.open).join("") };
  });
}

/**
 * Whether some reader takes a character for punctuation beside a delimiter,
 * and whether every reader takes it for punctuation or a space. They differ
 * on symbols, which CommonMark 0.31 counts as punctuation and GitHub's
 * version does not, and on characters outside the first 65,536.
 */
const maybePunctuation = (character: string): boolean =>
  /[\p{P}\p{S}\0]/u.test(character);
const surelyApart = (character: string): boolean =>
  /^[\p{P}\p{Zs}\t\n\f\r!-/:-@[-`{-~]$/u.test(character) &&
  character.length === 1;

/** The first or the last character of a piece, as it is written. */
interface Edge {
  /** The character a delimiter beside it sees. */
  seen: string;
  /** Whether the character is written as a reference. */
  encoded: boolean;
}

interface Edges {
  readonly first: Edge;
  /** The same object as `first` in a text of one character. */
  readonly last: Edge;
}

function edgesOf(piece: Piece | undefined): Edges {
  const edge = (seen: string): Edge => ({ seen, encoded: false });
  if (piece === undefined || piece.kind === "break") {
    return { first: edge("\n"), last: edge("\n") };
  }
  if (piece.kind === "code") return { first: edge("`"), last: edge("`") };
  const first = edge(firstCharacter(piece.text));
  return {
    first,
    last: first.seen === piece.text ? first : edge(lastCharacter(piece.text)),
  };
}

const firstCharacter = (text: string): string =>
  String.fromCodePoint(text.codePointAt(0) ?? 0xfffd);

function lastCharacter(text: string): string {
  const pair = text.slice(-2);
  return /^[\ud800-\udbff][\udc00-\udfff]$/.test(pair) ? pair : pair.slice(-1);
}

/**
 * Turns the characters beside a boundary into references where the delimiters
 * between them would not be read otherwise. A delimiter with punctuation on
 * its inner side counts only when its outer side is punctuation or a space,
 * and a reference is punctuation. Answers whether the one before was turned.
 */
function encodeBeside(
  { closes, opens }: Boundary,
  before: Edge,
  after: Edge
): boolean {
  const written = closes + opens;
  const wasEncoded = before.encoded;
  const encode = (edge: Edge): void => {
    edge.encoded = true;
    // Both ends of a reference, `&` and `;`, are punctuation.
    edge.seen = ";";
  };
  // Turning one side can make the other need it, and each turns once.
  for (let round = 0; round < 2; round++) {
    for (const run of written.matchAll(/\*+|_+|~+/g)) {
      const end = run.index + run[0].length;
      const left = written[run.index - 1] ?? before.seen;
      const right = written[end] ?? after.seen;
      const isOpening = end > closes.length;
      const isClosing = run.index < closes.length;
      if (isOpening && maybePunctuation(right) && !surelyApart(left)) {
        encode(before);
      }
      // A `_` never closes in front of a letter.
      const needsApart = run[0].startsWith("_") || maybePunctuation(left);
      if (isClosing && needsApart && !surelyApart(right)) encode(after);
    }
  }
  return before.encoded && !wasEncoded;
}

/** Every piece's edges, with those the delimiters need as references. */
function settleEdges(
  pieces: readonly Piece[],
  boundaries: readonly Boundary[]
): Edges[] {
  const edges = pieces.map(edgesOf);
  const outside = edgesOf(undefined);
  for (let i = 0; i < boundaries.length; i++) {
    const boundary = boundaries[i];
    const before = edges[i - 1] ?? outside;
    const after = edges[i] ?? outside;
    if (!boundary?.closes && !boundary?.opens) continue;
    const turned = encodeBeside(boundary, before.last, after.first);
    // A text of one character shows the boundary before it another edge now.
    if (turned && before.first === before.last) i -= 2;
  }
  return edges;
}

/**
 * A code span, whose fence is longer than any run of backticks inside. A
 * reader takes one space off each end, unless there is nothing but spaces.
 */
function writeCodeSpan(text: string): string {
  const fence = "`".repeat(longestBacktickRun(text) + 1);
  const isPadded =
    text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text);
  const pad = isPadded || text.startsWith("`") || text.endsWith("`") ? " " : "";
  return fence + pad + text + pad + fence;
}

export function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const run of text.matchAll(/`+/g)) {
    longest = Math.max(longest, run[0].length);
  }
  return longest;
}

/** The Markdown of a stretch of inline content as it grows. */
interface Written {
  readonly parts: string[];
  /** Whether nothing stands yet on the line it has come to. */
  lineIsEmpty: boolean;
}

function append(written: Written, text: string): void {
  if (text === "") return;
  written.parts.push(text);
  written.lineIsEmpty = false;
}

/** Goes on to the next line of the same paragraph. */
function appendLineEnd(written: Written): void {
  written.parts.push("\\\n");
  written.lineIsEmpty = true;
}

/** Finished Markdown. A `!` straight before a link would make it an image. */
function appendAtom(written: Written, text: string): void {
  const { parts } = written;
  if (text.startsWith("[") && parts.at(-1)?.endsWith("!")) {
    parts.push(`${parts.pop()?.slice(0, -1) ?? ""}\\!`);
  }
  append(written, text);
}

function writeInline(
  source: readonly Piece[],
  mode: InlineMode,
  { conversion }: Place
): string {
  const pieces = splitSpaces(source);
  const boundaries = boundariesOf(pieces);
  const edges = settleEdges(pieces, boundaries);
  const lastContent = pieces.findLastIndex(piece => piece.kind !== "break");
  const written: Written = { parts: [], lineIsEmpty: true };

  pieces.forEach((piece, i) => {
    const { closes, opens } = boundaries[i] ?? NO_BOUNDARY;
    append(written, closes + opens);
    switch (piece.kind) {
      case "break":
        // A backslash at the end of a block is a plain character.
        if (mode === "paragraph" && i <= lastContent) appendLineEnd(written);
        else append(written, "<br>");
        break;
      case "code":
        // Where a table reads a backslash before a pipe, a code span cannot
        // say that the backslash is its own.
        if (piece.text.includes("\\|")) conversion.cellRefused = true;
        append(written, writeCodeSpan(piece.text));
        break;
      case "atom":
        appendAtom(written, piece.text);
        break;
      case "text": {
        const isLast = i === pieces.length - 1;
        append(
          written,
          writeTextInPlace(piece.text, mode, {
            edges: edges[i],
            startsLine: written.lineIsEmpty,
            endsBlock: isLast && !boundaries[i + 1]?.closes,
          })
        );
      }
    }
  });
  append(written, boundaries.at(-1)?.closes ?? "");
  return written.parts.join("");
}

/**
 * One text piece where it stands. A space at the start of a line, or at the
 * end of the block, is dropped by every reader unless it is a reference; the
 * words of a link are neither.
 */
function writeTextInPlace(
  text: string,
  mode: InlineMode,
  place: { edges: Edges | undefined; startsLine: boolean; endsBlock: boolean }
): string {
  const { edges, startsLine, endsBlock } = place;
  const inLabel = mode === "label";
  const losesFirst = !inLabel && startsLine && /^[ \t]/.test(text);
  const losesLast = !inLabel && endsBlock && /[ \t]$/.test(text);
  return writeText(text, {
    inLabel,
    startsBlock: mode === "paragraph" && startsLine,
    encodeFirst: losesFirst || edges?.first.encoded === true,
    encodeLast: losesLast || edges?.last.encoded === true,
  });
}

/** One text piece, its first and last character as references where asked. */
function writeText(
  text: string,
  options: {
    inLabel: boolean;
    startsBlock: boolean;
    encodeFirst: boolean;
    encodeLast: boolean;
  }
): string {
  const first = options.encodeFirst ? firstCharacter(text) : "";
  const last =
    options.encodeLast && text.length > first.length ? lastCharacter(text) : "";
  const middle = escapeText(
    text.slice(first.length, text.length - last.length),
    {
      inLabel: options.inLabel,
      startsBlock: options.startsBlock && first === "",
    }
  );
  return (first && reference(first)) + middle + (last && reference(last));
}

/** Inline nodes as Markdown. */
export function writeLine(
  nodes: readonly unknown[],
  mode: InlineMode,
  place: Place
): string {
  return writeInline(readInline(nodes, place, mode), mode, place);
}
