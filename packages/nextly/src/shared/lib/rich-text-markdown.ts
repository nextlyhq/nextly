/**
 * Stored rich text as Markdown, for readers of text: a person at a terminal
 * and an AI agent.
 *
 * The Markdown is CommonMark 0.31 with GitHub's tables, task lists and
 * strikethrough. It is written to be read back, so everything in it that is
 * not plain text comes from a node, and never from the words an author typed:
 * every character of a stored text that Markdown would read as syntax is
 * escaped.
 *
 * What Markdown has no syntax for:
 *
 * - Underline, highlight, superscript and subscript are the inline HTML tags
 *   `<u>`, `<mark>`, `<sup>` and `<sub>`, and an image's caption is a
 *   `<figcaption>` straight after the image. A line break where Markdown
 *   allows none (a heading, a table cell, a link, the end of a paragraph) is
 *   `<br>`. A `<` in a stored text is escaped, so these tags are only ever
 *   the converter's.
 * - A block it cannot hold is one placeholder on one line:
 *
 *       <nextly-block number="2" kind="video" text="Our launch" />
 *
 *   `number` counts the document's placeholders from 1 in reading order, so
 *   the same stored value always gives the same placeholder the same number
 *   and a reader can find the node it stands for. `kind` is the node's stored
 *   type. `text` is every word the block shows, and is left out when it shows
 *   none. Values are escaped as in HTML.
 * - Alignment, colours, fonts, word styles, an image's size, a link's target
 *   and a table's header column are looks, and are not written. An empty
 *   paragraph is spacing, and is not written either.
 *
 * It loads only modules that import nothing heavy, because a terminal command
 * loads it on use; the engine's root brings a CSS parser.
 *
 * @module lib/rich-text-markdown
 */

import { isPlainRecord } from "@nextlyhq/blocks-engine/format";

import {
  below,
  type Conversion,
  longestBacktickRun,
  MAX_DEPTH,
  type Place,
  placeholder,
  type StoredPlaceholder,
  writeImage,
  writeLine,
} from "./rich-text-markdown-inline";
import {
  childrenOf,
  CONTROLS,
  reference,
  RUNNING_TEXT,
  type StoredNode,
  textOf,
  typeOf,
} from "./rich-text-markdown-text";

// ============================================================
// Blocks
// ============================================================

interface Block {
  readonly text: string;
  readonly kind: "paragraph" | "list" | "other";
  /** For a list: whether it is numbered, and which of its two markers it has. */
  readonly list?: { readonly numbered: boolean; readonly second: boolean };
}

/** A block with the children of its container it was written from. */
interface PlacedBlock extends Block {
  /** The first of them. */
  readonly from: number;
  /** The one after the last. */
  readonly to: number;
}

/** The nodes that are content of a line wherever they stand. */
const LINE_CONTENT: ReadonlySet<string | undefined> = new Set([
  ...RUNNING_TEXT,
  "linebreak",
]);

/** The nodes that are always blocks of their own. */
const BLOCKS: ReadonlySet<string | undefined> = new Set([
  "paragraph",
  "heading",
  "quote",
  "list",
  "listitem",
  "code",
  "horizontalrule",
  "table",
  "tablerow",
  "tablecell",
  "collapsible-container",
  "collapsible-title",
  "collapsible-content",
]);

/**
 * Whether a node runs on with the words beside it. The editor inserts an
 * image, a video or a button into the line the caret is in, and any other
 * node with nothing inside is taken for one of those; at the top of a
 * document each is a block of its own.
 */
export function isLineContent(node: unknown, atRoot: boolean): boolean {
  const type = typeOf(node);
  if (LINE_CONTENT.has(type)) return true;
  if (atRoot || BLOCKS.has(type)) return false;
  return !isPlainRecord(node) || childrenOf(node).length === 0;
}

/** The blocks of a container, its loose inline content as paragraphs. */
function readBlocks(nodes: readonly unknown[], place: Place): PlacedBlock[] {
  const blocks: PlacedBlock[] = [];
  let line: unknown[] = [];
  let lineFrom = 0;
  const endLine = (to: number): void => {
    const text = writeLine(line, "paragraph", place);
    if (text) blocks.push({ kind: "paragraph", text, from: lineFrom, to });
    line = [];
  };
  nodes.forEach((node, i) => {
    if (node === null || node === undefined) return;
    if (isLineContent(node, place.depth === 0)) {
      if (line.length === 0) lineFrom = i;
      line.push(node);
      return;
    }
    endLine(i);
    const block = writeBlock(node, below(place), blocks.at(-1));
    if (block.text) blocks.push({ ...block, from: i, to: i + 1 });
  });
  endLine(nodes.length);
  return blocks;
}

const HEADING_LEVEL = /^h([1-6])$/;

function writeBlock(
  node: unknown,
  place: Place,
  previous: Block | undefined
): Block {
  const kept = (): Block => ({
    kind: "other",
    text: placeholder(node, place, true),
  });
  if (!isPlainRecord(node) || place.depth > MAX_DEPTH) return kept();
  switch (node.type) {
    case "paragraph":
      return {
        kind: "paragraph",
        text: writeLine(childrenOf(node), "paragraph", place),
      };
    case "heading":
      return { kind: "other", text: writeHeading(node, place) };
    case "quote":
      return { kind: "other", text: writeQuote(node, place) };
    case "list":
      return writeList(node, place, previous);
    case "code": {
      const text = writeCode(node);
      return text === undefined ? kept() : { kind: "other", text };
    }
    case "horizontalrule":
      // Not `---`, which under a line of text would make it a heading and at
      // the top of a file would open its front matter.
      return { kind: "other", text: "***" };
    case "image":
      return { kind: "paragraph", text: writeImage(node, place, true) };
    case "table": {
      const { placeholders } = place.conversion;
      const count = placeholders.length;
      const text = writeTable(node, place);
      if (text !== undefined) return { kind: "other", text };
      // The table is one placeholder, not those its cells would have held.
      placeholders.length = count;
      return kept();
    }
    default:
      return kept();
  }
}

function writeHeading(node: StoredNode, place: Place): string {
  const level = Number(HEADING_LEVEL.exec(textOf(node.tag) ?? "")?.[1] ?? 1);
  // A heading may end in `#` characters of its own that are not read.
  const content = writeLine(childrenOf(node), "line", place).replace(
    /(^|[ \t])(#*)#$/,
    "$1$2\\#"
  );
  return "#".repeat(level) + (content && ` ${content}`);
}

function prefixLines(text: string, first: string, others: string): string {
  return text
    .split("\n")
    .map(
      (line, i) =>
        (i === 0 ? first : line === "" ? others.trimEnd() : others) + line
    )
    .join("\n");
}

function writeQuote(node: StoredNode, place: Place): string {
  const content = joinBlocks(readBlocks(childrenOf(node), place));
  return prefixLines(content, content ? "> " : ">", "> ");
}

/** The empty line between two blocks. */
const BETWEEN_BLOCKS = "\n\n";

function joinBlocks(blocks: readonly Block[]): string {
  return blocks.map(block => block.text).join(BETWEEN_BLOCKS);
}

/** One item: what it holds, and the box it has in a check list. */
interface Item {
  readonly nodes: unknown[];
  readonly checked: boolean | undefined;
}

/**
 * A list's items. Lexical stores a nested list in an item of its own after
 * the one it belongs under, which is where Markdown writes it.
 */
function itemsOf(node: StoredNode): Item[] {
  const items: Item[] = [];
  const isCheckList = node.listType === "check";
  for (const child of childrenOf(node)) {
    if (child === null || child === undefined) continue;
    const nodes = isListItem(child) ? [...childrenOf(child)] : [child];
    const previous = items.at(-1);
    const isNested =
      nodes.length > 0 && nodes.every(inner => typeOf(inner) === "list");
    if (isNested && previous) {
      for (const inner of nodes) previous.nodes.push(inner);
      continue;
    }
    // An item that is only there to hold a nested list has no box, though the
    // editor may store one for it.
    items.push({ nodes, checked: boxOf(child, !isNested, isCheckList) });
  }
  return items;
}

const isListItem = (node: unknown): node is StoredNode =>
  isPlainRecord(node) && node.type === "listitem";

/**
 * Whether an item's box is ticked, or `undefined` when it has none. A box only
 * where the item carries its own content (`standsAlone`, not one that is there
 * only to hold a nested list): a check list gives every such item a box, and
 * any other list gives one where a box is stored.
 */
function boxOf(
  child: unknown,
  standsAlone: boolean,
  isCheckList: boolean
): boolean | undefined {
  if (!isListItem(child) || !standsAlone) return undefined;
  const hasBox = isCheckList || typeof child.checked === "boolean";
  return hasBox ? child.checked === true : undefined;
}

/** The largest number Markdown reads as an item's: nine digits. */
const MAX_ITEM_NUMBER = 999_999_999;

function writeList(
  node: StoredNode,
  place: Place,
  previous: Block | undefined
): Block {
  const numbered = node.listType === "number";
  // Two lists in a row are one list to a reader unless their markers differ.
  const second = previous?.list?.numbered === numbered && !previous.list.second;
  const start = Number.isInteger(node.start) ? Number(node.start) : 1;
  const text = itemsOf(node)
    .map((item, i) => {
      const number = Math.min(Math.max(start, 0) + i, MAX_ITEM_NUMBER);
      const marker = numbered
        ? `${number}${second ? ")" : "."}`
        : second
          ? "*"
          : "-";
      return writeItem(item, marker, place);
    })
    .join("\n");
  return { kind: "list", text, list: { numbered, second } };
}

const INTERRUPTS = /^(?:[-*]|1[.)]) \S/;

/**
 * Whether a list may stand on the line after a block and still be read as
 * one: not after a line that is a tag alone, which goes on to a blank line,
 * and not when it is numbered from another number or its first item is empty.
 */
function followsOn(previous: Block | undefined, block: Block): boolean {
  return (
    previous?.kind === "paragraph" &&
    !previous.text.startsWith("<") &&
    block.kind === "list" &&
    INTERRUPTS.test(block.text)
  );
}

function writeItem(item: Item, marker: string, place: Place): string {
  const blocks = readBlocks(item.nodes, place);
  const [first] = blocks;
  const indent = " ".repeat(marker.length + 1);
  const box = item.checked === undefined ? "" : item.checked ? "[x]" : "[ ]";
  let content = "";
  blocks.forEach((block, i) => {
    const gap = followsOn(blocks[i - 1], block) ? "\n" : "\n\n";
    content += (i === 0 ? "" : gap) + block.text;
  });
  if (box) {
    content =
      first?.kind === "paragraph"
        ? `${box} ${content}`
        : [box, content].filter(Boolean).join("\n\n");
  } else if (first && first.kind !== "paragraph") {
    // On the marker's own line, a block that starts with a marker could read
    // as a rule: `- - -`.
    return `${marker}\n${prefixLines(content, indent, indent)}`;
  }
  return content ? prefixLines(content, `${marker} `, indent) : marker;
}

/**
 * A code block, or `undefined` when it holds a node that is not code. Its
 * fence is longer than any run of backticks inside.
 */
function writeCode(node: StoredNode): string | undefined {
  const code = codeOf(node);
  if (code === undefined) return undefined;
  const lines = code.replace(/\r\n?/g, "\n");
  const fence = "`".repeat(Math.max(3, longestBacktickRun(lines) + 1));
  // The language is one word on the fence's line, where references are read.
  const language = (textOf(node.language) ?? "")
    .replace(/[\s&\\`]/g, reference)
    .replace(CONTROLS, reference);
  return `${fence}${language}\n${lines === "" ? "" : `${lines}\n`}${fence}`;
}

/** What a code block holds, or `undefined` when a node in it is not code. */
function codeOf(node: StoredNode): string | undefined {
  let code = "";
  for (const child of childrenOf(node)) {
    if (child === null || child === undefined) continue;
    const text = codeIn(child);
    if (text === undefined) return undefined;
    code += text;
  }
  return code;
}

/** The nodes a code block keeps its text in. */
const CODE_TEXT: ReadonlySet<unknown> = new Set([
  "code-highlight",
  "text",
  "tab",
]);

function codeIn(child: unknown): string | undefined {
  if (!isPlainRecord(child)) return undefined;
  if (child.type === "linebreak") return "\n";
  return CODE_TEXT.has(child.type) ? textOf(child.text) : undefined;
}

const HEADER_ROW = 1;

/**
 * A table, or `undefined` when a GitHub table cannot hold it: a merged cell,
 * or a cell with more in it than lines of text.
 */
function writeTable(node: StoredNode, place: Place): string | undefined {
  const stored = childrenOf(node);
  const rows: string[][] = [];
  for (const row of stored) {
    const cells = cellsOf(row, place);
    if (cells === undefined) return undefined;
    rows.push(cells);
  }
  const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
  if (width === 0) return undefined;
  const writeRow = (cells: readonly string[]): string =>
    `|${cells.map(cell => ` ${cell} |`).join("")}`;
  // GitHub's tables always have a header row, and a row longer than it loses
  // its last cells. A table without one gets an empty row in its place.
  const header = isHeaderRow(stored[0]) ? (rows.shift() ?? []) : [];
  const padded = Array.from({ length: width }, (_, i) => header[i] ?? "");
  return [padded, padded.map(() => "---"), ...rows].map(writeRow).join("\n");
}

/** A row's cells, or `undefined` when it holds what a GitHub table cannot. */
function cellsOf(row: unknown, place: Place): string[] | undefined {
  if (!isPlainRecord(row) || row.type !== "tablerow") return undefined;
  const cells: string[] = [];
  for (const cell of childrenOf(row)) {
    if (!isPlainRecord(cell) || cell.type !== "tablecell") return undefined;
    const text = writeCell(cell, below(place));
    if (text === undefined) return undefined;
    cells.push(text);
  }
  return cells;
}

/** Whether a cell of the row is marked as heading its column. */
const isHeaderRow = (row: unknown): boolean =>
  isPlainRecord(row) &&
  childrenOf(row).some(
    cell => isPlainRecord(cell) && (Number(cell.headerState) & HEADER_ROW) !== 0
  );

const isMerged = (span: unknown): boolean =>
  span !== undefined && span !== null && span !== 1;

/**
 * A cell on one line, or `undefined`. Its paragraphs are set apart by two
 * breaks.
 */
function writeCell(cell: StoredNode, place: Place): string | undefined {
  if (isMerged(cell.colSpan) || isMerged(cell.rowSpan)) return undefined;
  const lines: (readonly unknown[])[] = [];
  let line: unknown[] | undefined;
  for (const child of childrenOf(cell)) {
    if (child === null || child === undefined) continue;
    if (isLineContent(child, false)) {
      if (line === undefined) lines.push((line = []));
      line.push(child);
    } else if (isPlainRecord(child) && child.type === "paragraph") {
      lines.push(childrenOf(child));
      line = undefined;
    } else return undefined;
  }
  const { conversion } = place;
  conversion.cellRefused = false;
  const text = lines
    .map(nodes => writeLine(nodes, "cell", place))
    .filter(Boolean)
    .join("<br><br>");
  // A table reads its pipes before anything else, code included.
  return conversion.cellRefused ? undefined : text.replace(/\|/g, "\\|");
}

// ============================================================
// Public API
// ============================================================

/** One block at the top of a document, in its Markdown and in the store. */
export interface MarkdownBlock {
  /** Where its Markdown starts, and where it ends. */
  readonly start: number;
  readonly end: number;
  /** The document's children it was written from, `to` not among them. */
  readonly from: number;
  readonly to: number;
}

/** A document's Markdown, and what each placeholder in it stands for. */
export interface RichTextMarkdown {
  readonly markdown: string;
  /** In reading order. A child that writes nothing is in none of them. */
  readonly blocks: readonly MarkdownBlock[];
  /** In reading order: the first is number 1. */
  readonly placeholders: readonly StoredPlaceholder[];
}

/**
 * Rich text as Markdown together with its placeholders, for reading the
 * Markdown back against the same stored document.
 *
 * @returns `null` for a value that is not a rich text document
 */
export function writeRichTextMarkdown(value: unknown): RichTextMarkdown | null {
  // The engine's `isRichTextValue`, without loading the engine's root.
  if (!isPlainRecord(value) || !isPlainRecord(value.root)) return null;
  const { root } = value;
  if (root.type !== "root" || !Array.isArray(root.children)) return null;
  const conversion: Conversion = { placeholders: [], cellRefused: false };
  const written = readBlocks(root.children as unknown[], {
    conversion,
    depth: 0,
  });
  let end = -BETWEEN_BLOCKS.length;
  const blocks = written.map(({ text, from, to }): MarkdownBlock => {
    const start = end + BETWEEN_BLOCKS.length;
    end = start + text.length;
    return { start, end, from, to };
  });
  return {
    markdown: joinBlocks(written),
    blocks,
    placeholders: conversion.placeholders,
  };
}

/**
 * Rich text as Markdown.
 *
 * @param value - the stored Lexical document
 * @returns the Markdown with no line ending after it, `""` for a document
 *   with nothing in it, or `null` for a value that is not a rich text document
 */
export function convertRichTextToMarkdown(value: unknown): string | null {
  return writeRichTextMarkdown(value)?.markdown ?? null;
}
