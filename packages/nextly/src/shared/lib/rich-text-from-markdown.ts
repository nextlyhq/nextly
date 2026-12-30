/**
 * Markdown as stored rich text: the way back from `rich-text-markdown.ts`.
 *
 * What the converter writes is read back as the document it came from, and
 * CommonMark with GitHub's tables, task lists, strikethrough and bare
 * addresses is read as an author means it. What the stored format has no
 * place for is refused with its line, and nothing is left out in silence.
 *
 * A link or an image needs an address the converters may write
 * (`rich-text-address.ts`), and of HTML only the converter's own tags are
 * read, so Markdown puts nothing into a document that the editor could not.
 *
 * @module lib/rich-text-from-markdown
 */

import type { RichTextNode, RichTextValue } from "@nextlyhq/blocks-engine";
import type {
  AlignType,
  Blockquote,
  Code,
  Definition,
  Html,
  Image,
  ImageReference,
  Link,
  LinkReference,
  List,
  ListItem,
  Nodes,
  Paragraph,
  PhrasingContent,
  RootContent,
  Table,
  TableRow,
} from "mdast";

import { isUrlSafe } from "./rich-text-address";
import {
  count,
  createMarkdownBudget,
  MARKDOWN_LIMITS,
  type MarkdownBudget,
  type MarkdownProblem,
  type MarkdownProblemCode,
  parseMarkdown,
  TOO_MANY_CELLS,
} from "./rich-text-from-markdown-parse";
import {
  type StoredPlaceholder,
  TEXT_FORMAT,
} from "./rich-text-markdown-inline";
import {
  autolinkNode,
  blockQuoteNode,
  codeNode,
  headingNode,
  imageNode,
  lineBreakNode,
  linkNode,
  listItemNode,
  listNode,
  paragraphNode,
  quoteNode,
  ruleNode,
  tableCellNode,
  tableNode,
  tableRowNode,
  textNodes,
} from "./rich-text-nodes";

/** How many problems one answer lists. */
const MAX_PROBLEMS = 20;

interface Reading {
  readonly markdown: string;
  readonly problems: MarkdownProblem[];
  readonly budget: MarkdownBudget;
  readonly placeholders: ReadonlyMap<number, StoredPlaceholder>;
  /**
   * The nodes the placeholders stand for. The document holds the stored nodes
   * themselves, so none of them is written to or joined with another.
   */
  readonly kept: ReadonlySet<unknown>;
  /** The placeholders the text has put somewhere, and where. */
  readonly placed: Map<number, number>;
  /** Addresses defined apart from the links that use them. */
  readonly definitions: ReadonlyMap<string, Definition>;
  readonly usedDefinitions: Set<string>;
}

/** Where a block stands: how deep, and in how many lists. */
interface Position {
  readonly depth: number;
  readonly lists: number;
}

const lineOf = (node: Nodes): number => node.position?.start.line ?? 1;

/** The Markdown a node was read from. */
function sourceOf(node: Nodes, { markdown }: Reading): string {
  return markdown.slice(
    node.position?.start.offset ?? 0,
    node.position?.end.offset ?? 0
  );
}

function refuse(
  reading: Reading,
  node: Nodes,
  code: MarkdownProblemCode,
  message: string
): void {
  if (reading.problems.length < MAX_PROBLEMS) {
    reading.problems.push({ line: lineOf(node), code, message });
  }
}

/**
 * Takes what is stored more often than it is written off what one call may
 * have, before it is built. A text that asks for more is refused, once.
 */
function spend(
  reading: Reading,
  kind: keyof MarkdownBudget,
  amount: number,
  node: Nodes,
  message: string
): boolean {
  const { budget, problems } = reading;
  budget[kind] -= amount;
  if (budget[kind] >= 0) return true;
  if (!problems.some(problem => problem.message === message)) {
    refuse(reading, node, "limit", message);
  }
  return false;
}

/** A piece of the text in a message, short enough to read. */
function quoted(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57)}...` : line;
}

// ============================================================
// Inline content
// ============================================================

const FORMAT_TAGS: ReadonlyMap<string, number> = new Map([
  ["u", TEXT_FORMAT.UNDERLINE],
  ["mark", TEXT_FORMAT.HIGHLIGHT],
  ["sup", TEXT_FORMAT.SUPERSCRIPT],
  ["sub", TEXT_FORMAT.SUBSCRIPT],
]);

const LINE_BREAK = /^<br ?\/?>$/i;
const PLACEHOLDER_NUMBER = /^<nextly-block number="(\d{1,9})"/;
const PLACEHOLDER_START = /^<nextly-block\b/i;

/** Where inline content stands. */
type Line = "block" | "cell";

/** A format's tag that is open, and the format it gives. */
interface OpenFormat {
  readonly name: string;
  readonly bit: number;
  readonly node: Html;
}

/** Inline nodes as stored ones, with the formats around them. */
function readInline(
  nodes: readonly PhrasingContent[],
  reading: Reading,
  format = 0,
  line: Line = "block"
): RichTextNode[] {
  const out: RichTextNode[] = [];
  const open: OpenFormat[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node === undefined) continue;
    if (node.type !== "html") {
      const bits = open.reduce((all, { bit }) => all | bit, format);
      append(out, readPhrasing(node, reading, bits, line), reading);
    } else if (node.value === "<figcaption>") {
      i = readCaption(node, { nodes, start: i + 1 }, out, reading);
    } else if (!readFormatTag(node, open, reading)) {
      out.push(...readTag(node, reading, line));
    }
  }
  refuseUnclosed(open, reading);
  return out;
}

/** Opens or closes the format a tag stands for, or answers that it stands for none. */
function readFormatTag(
  node: Html,
  open: OpenFormat[],
  reading: Reading
): boolean {
  const [, slash, name = ""] = /^<(\/?)([a-z]+)>$/.exec(node.value) ?? [];
  const bit = FORMAT_TAGS.get(name);
  if (bit === undefined) return false;
  if (!slash) open.push({ name, bit, node });
  else if (open.at(-1)?.name === name) open.pop();
  else refuse(reading, node, "tag", `${node.value} closes nothing here.`);
  return true;
}

function refuseUnclosed(open: readonly OpenFormat[], reading: Reading): void {
  for (const { name, node } of open) {
    refuse(
      reading,
      node,
      "tag",
      `<${name}> has no </${name}> in the same piece of text. Close it before a line, a cell or another format ends.`
    );
  }
}

/** Adds nodes, joining a text to the one before it in the same format. */
function append(
  out: RichTextNode[],
  nodes: readonly RichTextNode[],
  { kept }: Reading
): void {
  for (const node of nodes) {
    const last = out.at(-1);
    if (last && isOneText(last, node) && !kept.has(node) && !kept.has(last)) {
      out[out.length - 1] = {
        ...last,
        text: (last.text ?? "") + (node.text ?? ""),
      };
    } else out.push(node);
  }
}

/** Whether two nodes that follow each other are texts in the same format. */
const isOneText = (last: RichTextNode, node: RichTextNode): boolean =>
  node.type === "text" && last.type === "text" && last.format === node.format;

/** The format each kind of marked text gives. */
const MARKED = {
  strong: TEXT_FORMAT.BOLD,
  emphasis: TEXT_FORMAT.ITALIC,
  delete: TEXT_FORMAT.STRIKETHROUGH,
} as const;

function readPhrasing(
  node: Exclude<PhrasingContent, Html>,
  reading: Reading,
  format: number,
  line: Line
): RichTextNode[] {
  switch (node.type) {
    case "text":
      // A line that goes on below is one line with a space in it.
      return textNodes(node.value.replace(/\r\n?|\n/g, " "), format);
    case "inlineCode":
      return textNodes(node.value, format | TEXT_FORMAT.CODE);
    case "strong":
    case "emphasis":
    case "delete":
      return readInline(
        node.children,
        reading,
        format | MARKED[node.type],
        line
      );
    case "break":
      return [lineBreakNode()];
    default:
      return readAddressed(node, reading, format, line);
  }
}

/** A link or an image, its address beside it or on a line of its own. */
function readAddressed(
  node: PhrasingContent,
  reading: Reading,
  format: number,
  line: Line
): RichTextNode[] {
  switch (node.type) {
    case "link":
      return readLink(node, node.url, node.title, reading, format, line);
    case "image":
      return readImage(node, node.url, node.title, reading);
    case "linkReference":
    case "imageReference":
      return readReference(node, reading, format, line);
    default:
      refuse(
        reading,
        node,
        "unsupported",
        `${quoted(sourceOf(node, reading))} can't be stored in this field.`
      );
      return [];
  }
}

function refuseAddress(
  node: Nodes,
  url: string,
  what: string,
  reading: Reading
): void {
  refuse(
    reading,
    node,
    "address",
    `${what} can't point at ${url ? `"${quoted(url)}"` : "nothing"}. Use a web address (https://...), a path on this site (/...), or mailto: or tel:.`
  );
}

function readLink(
  node: Link | LinkReference,
  url: string,
  title: string | null | undefined,
  reading: Reading,
  format: number,
  line: Line
): RichTextNode[] {
  if (!isUrlSafe(url)) {
    refuseAddress(node, url, "A link", reading);
    return [];
  }
  const children = readInline(node.children, reading, format, line);
  const isTyped = !sourceOf(node, reading).startsWith("[");
  if (!isTyped) return [linkNode(children, url, title ?? null)];
  // An address typed without its scheme is a secure one, as in the editor.
  const isBareHost = /^www\./i.test(sourceOf(node, reading));
  return [
    autolinkNode(children, isBareHost ? url.replace(/^http:/, "https:") : url),
  ];
}

function readImage(
  node: Image | ImageReference,
  url: string,
  title: string | null | undefined,
  reading: Reading
): RichTextNode[] {
  if (!isUrlSafe(url)) {
    refuseAddress(node, url, "An image", reading);
    return [];
  }
  return [imageNode(url, node.alt ?? "", title)];
}

/** `[words][name]`, whose address stands on a line of its own. */
function readReference(
  node: LinkReference | ImageReference,
  reading: Reading,
  format: number,
  line: Line
): RichTextNode[] {
  if (node.identifier.startsWith("^")) {
    refuse(
      reading,
      node,
      "unsupported",
      "Footnotes can't be stored. Put the note into the text."
    );
    return [];
  }
  const definition = reading.definitions.get(node.identifier);
  if (!definition) return [];
  reading.usedDefinitions.add(node.identifier);
  const { url, title } = definition;
  const isPaid = spend(
    reading,
    "characters",
    url.length + (title?.length ?? 0),
    node,
    `The addresses that are used by name here, counted each time, make the text longer than ${count(MARKDOWN_LIMITS.callCharacters)} characters. Use shorter ones, or use them less often.`
  );
  if (!isPaid) return [];
  return node.type === "imageReference"
    ? readImage(node, url, title, reading)
    : readLink(node, url, title, reading, format, line);
}

/** The inline nodes a caption is read from, and where it starts among them. */
interface CaptionPlace {
  readonly nodes: readonly PhrasingContent[];
  readonly start: number;
}

/** The plain text at a place, the index it ends before, and whether a closing tag stands there. */
function captionAt({ nodes, start }: CaptionPlace): {
  caption: string;
  end: number;
  isClosed: boolean;
} {
  let end = start;
  let caption = "";
  let next = nodes[end];
  while (next?.type === "text") {
    caption += next.value;
    end += 1;
    next = nodes[end];
  }
  const isClosed = next?.type === "html" && next.value === "</figcaption>";
  return { caption, end, isClosed };
}

/**
 * Gives the image that `out` ends with the caption that `tag` opens, and
 * answers the index of the last node it took.
 */
function readCaption(
  tag: Html,
  place: CaptionPlace,
  out: RichTextNode[],
  reading: Reading
): number {
  const { caption, end, isClosed } = captionAt(place);
  const image = out.at(-1);
  if (image?.type === "image" && reading.kept.has(image)) {
    refuse(
      reading,
      tag,
      "placeholder",
      "The image before this <figcaption> is kept as it is, and its caption can't be changed here. Take the <figcaption> out."
    );
  } else if (!isClosed || image?.type !== "image" || image.caption) {
    refuse(
      reading,
      tag,
      "tag",
      "A <figcaption> goes straight after its image, holds plain text, and ends with </figcaption>."
    );
  } else out[out.length - 1] = { ...image, caption };
  return isClosed ? end : end - 1;
}

/** A tag that stands for something by itself: a line break or a placeholder. */
function readTag(node: Html, reading: Reading, line: Line): RichTextNode[] {
  if (LINE_BREAK.test(node.value)) return [lineBreakNode()];
  if (!PLACEHOLDER_START.test(node.value)) {
    refuse(
      reading,
      node,
      "tag",
      `HTML can't be stored, and this is a tag: \`${quoted(node.value)}\`. Write Markdown, or a backslash before the \`<\` to show the tag as text.`
    );
    return [];
  }
  const stored = placeholderAt(node, reading);
  if (!stored) return [];
  if (stored.isBlock && !canStandInLine(stored)) {
    refuse(
      reading,
      node,
      "placeholder",
      line === "cell"
        ? `Block ${stored.number} (${stored.kind}) can't stand in a table.`
        : `Block ${stored.number} (${stored.kind}) needs a line of its own, with an empty line before and after it.`
    );
    return [];
  }
  return [stored.node as RichTextNode];
}

// ============================================================
// Placeholders
// ============================================================

/** The kinds the editor puts into a line of text as well as between blocks. */
const INSERTED: ReadonlySet<string> = new Set([
  "image",
  "video",
  "button-link",
  "button-group",
  "gallery",
]);

const canStandInLine = ({ kind }: StoredPlaceholder): boolean =>
  INSERTED.has(kind);

/** The stored block a placeholder stands for, once and unchanged. */
function placeholderAt(
  node: Html,
  reading: Reading
): StoredPlaceholder | undefined {
  const number = Number(PLACEHOLDER_NUMBER.exec(node.value)?.[1] ?? 0);
  const stored = reading.placeholders.get(number);
  if (!stored) {
    refuse(
      reading,
      node,
      "placeholder",
      `There is no stored block for \`${quoted(node.value)}\`. A placeholder stands for a block the text already has; it can't make a new one.`
    );
    return undefined;
  }
  if (stored.tag !== node.value) {
    refuse(
      reading,
      node,
      "placeholder",
      `The line of block ${number} was changed. A placeholder can be moved, not edited. It is: ${stored.tag}`
    );
    return undefined;
  }
  const earlier = reading.placed.get(number);
  if (earlier !== undefined) {
    refuse(
      reading,
      node,
      "placeholder",
      `Block ${number} (${stored.kind}) is already on line ${earlier}. A placeholder can be moved, not copied.`
    );
    return undefined;
  }
  reading.placed.set(number, lineOf(node));
  return stored;
}

// ============================================================
// Blocks
// ============================================================

/** What a container holds directly: a line of text, or a block. */
type Content =
  | { kind: "line"; nodes: RichTextNode[]; source: RootContent }
  | { kind: "block"; node: RichTextNode; source: RootContent };

function readContents(
  nodes: readonly RootContent[],
  reading: Reading,
  position: Position
): Content[] {
  return nodes.flatMap((source): Content[] => {
    if (source.type === "paragraph") {
      return [
        { kind: "line", nodes: readInline(source.children, reading), source },
      ];
    }
    if (source.type === "html") return readFlowTag(source, reading, position);
    const node = readBlock(source, reading, position);
    return node ? [{ kind: "block", node, source }] : [];
  });
}

/** A tag alone on its line, which Markdown reads as a block. */
function readFlowTag(
  source: Html,
  reading: Reading,
  { depth }: Position
): Content[] {
  const { value } = source;
  const end = value.indexOf("\n");
  if (end !== -1 && /^<(?:nextly-block|br)\b/i.test(value)) {
    refuse(
      reading,
      source,
      "tag",
      `Leave an empty line after ${quoted(value.slice(0, end))}: without one, the text below it isn't read as Markdown.`
    );
    return [];
  }
  if (!PLACEHOLDER_START.test(value)) {
    if (/^<\/?(?:u|mark|sup|sub|figcaption)>/.test(value)) {
      refuse(
        reading,
        source,
        "tag",
        `${quoted(value)} needs to stand on the same line as its text.`
      );
      return [];
    }
    return [{ kind: "line", nodes: readTag(source, reading, "block"), source }];
  }
  const stored = placeholderAt(source, reading);
  if (!stored) return [];
  const node = stored.node as RichTextNode;
  // In a list item or a quote it is a line of it, as the editor stores it; at
  // the top it goes back to standing in a paragraph or not, as it was.
  const isLine = canStandInLine(stored)
    ? depth > 0 || !stored.isBlock
    : !stored.isBlock;
  return isLine
    ? [{ kind: "line", nodes: [node], source }]
    : [{ kind: "block", node, source }];
}

const toBlock = (content: Content): RichTextNode =>
  content.kind === "block" ? content.node : paragraphNode(content.nodes);

/** Refuses a block that the converter would only write as a placeholder. */
function refuseTooDeep(
  source: Nodes,
  reading: Reading,
  { depth }: Position
): boolean {
  if (depth < MARKDOWN_LIMITS.depth) return false;
  refuse(
    reading,
    source,
    "limit",
    `Lists and quotes are more than ${MARKDOWN_LIMITS.depth - 1} levels deep here.`
  );
  return true;
}

function readBlock(
  source: Exclude<RootContent, Paragraph | Html>,
  reading: Reading,
  position: Position
): RichTextNode | undefined {
  if (refuseTooDeep(source, reading, position)) return undefined;
  const inside = { ...position, depth: position.depth + 1 };
  switch (source.type) {
    case "heading":
      return headingNode(source.depth, readInline(source.children, reading));
    case "thematicBreak":
      return ruleNode();
    case "blockquote":
      return readQuote(source, reading, inside);
    case "list":
      return readList(source, reading, inside);
    case "code":
      return readCode(source, reading);
    case "table":
      return readTable(source, reading);
    case "definition":
      return undefined;
    default:
      refuse(
        reading,
        source,
        "unsupported",
        `${quoted(sourceOf(source, reading))} can't be stored in this field.`
      );
      return undefined;
  }
}

/** A quote: one line of text by itself, or the blocks it holds. */
function readQuote(
  source: Blockquote,
  reading: Reading,
  inside: Position
): RichTextNode {
  const contents = readContents(source.children, reading, inside);
  const [only, ...others] = contents;
  if (!only) return quoteNode([]);
  if (only.kind === "line" && others.length === 0) {
    return quoteNode(only.nodes);
  }
  refuseTooDeep(source, reading, inside);
  return blockQuoteNode(contents.map(toBlock));
}

function readCode(source: Code, reading: Reading): RichTextNode {
  if (source.meta) {
    refuse(
      reading,
      source,
      "unsupported",
      `A code block keeps its language and nothing after it. Take out "${quoted(source.meta)}".`
    );
  }
  return codeNode(
    source.value
      .split("\n")
      .flatMap((line, i) => [
        ...(i > 0 ? [lineBreakNode()] : []),
        ...textNodes(line, 0, "code-highlight"),
      ]),
    source.lang ?? undefined
  );
}

// ============================================================
// Lists
// ============================================================

/** An item's box, and what is left of the item without it. */
function boxOf(
  item: ListItem,
  reading: Reading
): { checked: boolean | undefined; children: ListItem["children"] } {
  const { children } = item;
  if (typeof item.checked === "boolean") {
    return { checked: item.checked, children };
  }
  // A box with nothing after it is plain text to GitHub's rule. A text that
  // only looks like one has a backslash in it.
  const [first, ...rest] = children;
  const box =
    first?.type === "paragraph"
      ? /^\[([ xX])\]$/.exec(sourceOf(first, reading).trim())
      : null;
  return box
    ? { checked: box[1] !== " ", children: rest }
    : { checked: undefined, children };
}

function readList(
  source: List,
  reading: Reading,
  position: Position
): RichTextNode {
  const items = source.children.map(item => ({
    item,
    ...boxOf(item, reading),
  }));
  const isCheck = items.some(({ checked }) => checked !== undefined);
  const { listType, start } = startOf(source, isCheck);
  const out: RichTextNode[] = [];
  let value = start;
  const add = (children: RichTextNode[], checked: boolean): void => {
    const box = listType === "check" ? { checked } : {};
    out.push(listItemNode(children, { value, indent: position.lists, ...box }));
  };
  for (const { item, checked, children } of items) {
    const { own, nested } = readItem(children, reading, position);
    const isOnlyNested =
      own.length === 0 && nested.length > 0 && checked === undefined;
    refuseBox(item, { checked, isCheck, isOnlyNested }, source, reading);
    if (!isOnlyNested || out.length > 0) {
      add(own.flatMap(itemNodes), checked === true);
      value += 1;
    }
    for (const list of nested) add([list], false);
  }
  return listNode(listType, start, out);
}

/** What kind of list it is, and the number its first item has. */
function startOf(
  { ordered, start }: List,
  isCheck: boolean
): { listType: "number" | "check" | "bullet"; start: number } {
  if (ordered) return { listType: "number", start: start ?? 1 };
  return { listType: isCheck ? "check" : "bullet", start: 1 };
}

/**
 * What an item holds itself, and the lists that end it: the editor keeps a
 * nested list in an item of its own, after the item it belongs under.
 */
function readItem(
  children: ListItem["children"],
  reading: Reading,
  position: Position
): { own: readonly Content[]; nested: readonly RichTextNode[] } {
  const contents = readContents(children, reading, {
    ...position,
    lists: position.lists + 1,
  });
  refuseJoinedLines(contents, reading);
  let own = contents.length;
  while (own > 0 && isList(contents[own - 1])) own -= 1;
  return {
    own: contents.slice(0, own),
    nested: contents.slice(own).map(toBlock),
  };
}

const isList = (content: Content | undefined): boolean =>
  content?.kind === "block" && content.node.type === "list";

const itemNodes = (content: Content): RichTextNode[] =>
  content.kind === "line" ? content.nodes : [content.node];

/** The editor joins two lines of text in one item, so they are refused. */
function refuseJoinedLines(
  contents: readonly Content[],
  reading: Reading
): void {
  contents.forEach((content, i) => {
    if (content.kind === "line" && contents[i - 1]?.kind === "line") {
      refuse(
        reading,
        content.source,
        "item",
        "A list item holds one paragraph. Break its line with a backslash at the end, or make this an item of its own."
      );
    }
  });
}

function refuseBox(
  item: ListItem,
  state: {
    checked: boolean | undefined;
    isCheck: boolean;
    isOnlyNested: boolean;
  },
  list: List,
  reading: Reading
): void {
  if (list.ordered && state.checked !== undefined) {
    refuse(
      reading,
      item,
      "item",
      "A numbered list can't have check boxes. Use `- [ ]`."
    );
  } else if (
    state.isCheck &&
    state.checked === undefined &&
    !state.isOnlyNested
  ) {
    refuse(
      reading,
      item,
      "item",
      "Every item of a check list has a box. Start this one with `[ ]`, or put it into a list of its own."
    );
  }
}

// ============================================================
// Tables
// ============================================================

function readTable(source: Table, reading: Reading): RichTextNode | undefined {
  const [header, ...body] = source.children;
  const width = header?.children.length ?? 0;
  // Every row is stored as wide as the first, however few cells it has here.
  const cells = width * source.children.length;
  if (!spend(reading, "cells", cells, source, TOO_MANY_CELLS)) return undefined;
  for (const row of body) {
    if (row.children.length > width) {
      refuse(
        reading,
        row,
        "unsupported",
        `This row has ${row.children.length} cells and the table's first row has ${width}. Give the first row as many, or take cells out here.`
      );
    }
  }
  // A table without a header row is written with an empty one.
  const isHeaderless =
    body.length > 0 &&
    header?.children.every(cell => cell.children.length === 0) === true;
  const rows = isHeaderless || !header ? body : [header, ...body];
  return tableNode(
    rows.map(row => {
      const isHeader = row === header;
      return tableRowNode(
        Array.from({ length: width }, (_, column) =>
          tableCellNode(
            readCell(row, column, source.align?.[column], reading),
            isHeader
          )
        )
      );
    })
  );
}

/** A cell's paragraphs, each aligned as its column is. */
function readCell(
  row: TableRow,
  column: number,
  align: AlignType | undefined,
  reading: Reading
): RichTextNode[] {
  const nodes = readInline(
    row.children[column]?.children ?? [],
    reading,
    0,
    "cell"
  );
  return paragraphsOf(nodes).map(children =>
    paragraphNode(children, align ?? "")
  );
}

/**
 * The paragraphs of a cell's content, which stand apart by two line breaks.
 * Breaks with nothing before or after them are only breaks.
 */
function paragraphsOf(nodes: readonly RichTextNode[]): RichTextNode[][] {
  const before: RichTextNode[][] = [];
  let paragraph: RichTextNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node === undefined) continue;
    if (paragraph.length > 0 && partsAt(nodes, i)) {
      before.push(paragraph);
      paragraph = [];
      i += 1;
    } else paragraph.push(node);
  }
  return [...before, paragraph];
}

/** Whether two line breaks stand at `i`, with something after them. */
const partsAt = (nodes: readonly RichTextNode[], i: number): boolean =>
  i + 2 < nodes.length &&
  nodes[i]?.type === "linebreak" &&
  nodes[i + 1]?.type === "linebreak";

// ============================================================
// Public API
// ============================================================

export interface ReadMarkdownOptions {
  /**
   * What the text's placeholders stand for, from `writeRichTextMarkdown` of
   * the document the text was written from. Without it a placeholder is
   * refused.
   */
  placeholders?: readonly StoredPlaceholder[];
  /** Shared by the texts of one call, which have a bound together. */
  budget?: MarkdownBudget;
}

export type MarkdownReading =
  | {
      readonly ok: true;
      readonly value: RichTextValue;
      /** Where each of the document's children stands in the text. */
      readonly places: readonly {
        readonly start: number;
        readonly end: number;
      }[];
      /** The placeholders the text leaves out, whose blocks it would remove. */
      readonly missing: readonly StoredPlaceholder[];
    }
  | { readonly ok: false; readonly problems: readonly MarkdownProblem[] };

/** The lines of a text that give a link its address, by name. */
function definitionsIn(nodes: readonly Nodes[]): {
  definitions: ReadonlyMap<string, Definition>;
  repeated: readonly Definition[];
} {
  const definitions = new Map<string, Definition>();
  const repeated: Definition[] = [];
  const queue = [...nodes].reverse();
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (node.type === "definition") {
      if (definitions.has(node.identifier)) repeated.push(node);
      else definitions.set(node.identifier, node);
    } else if (
      node.type === "blockquote" ||
      node.type === "list" ||
      node.type === "listItem"
    ) {
      for (const child of [...node.children].reverse()) queue.push(child);
    }
  }
  return { definitions, repeated };
}

/** Refuses the address lines that nothing in the document would show. */
function refuseUnused(reading: Reading, repeated: readonly Definition[]): void {
  const refuseLine = (node: Definition, message: string): void =>
    refuse(reading, node, "unsupported", message);
  for (const node of repeated) {
    refuseLine(
      node,
      `"[${quoted(node.label ?? node.identifier)}]:" has an address already. Take this line out, or give it another name.`
    );
  }
  for (const [name, node] of reading.definitions) {
    if (reading.usedDefinitions.has(name)) continue;
    refuseLine(
      node,
      name.startsWith("^")
        ? "Footnotes can't be stored. Put the note into the text."
        : `No link uses the address of "[${quoted(node.label ?? name)}]:". Take the line out, or use it.`
    );
  }
}

/**
 * Markdown as stored rich text.
 *
 * @param source - the text
 * @returns the document, or every problem found with its line
 */
export async function readRichTextMarkdown(
  source: string,
  options: ReadMarkdownOptions = {}
): Promise<MarkdownReading> {
  // One kind of line ending, as the stored code and the captions have.
  const markdown = source.replace(/\r\n?/g, "\n");
  const budget = options.budget ?? createMarkdownBudget();
  const parsed = await parseMarkdown(markdown, budget);
  if ("problem" in parsed) return { ok: false, problems: [parsed.problem] };
  const { children } = parsed.tree;
  const stored = options.placeholders ?? [];
  const { definitions, repeated } = definitionsIn(children);
  const reading: Reading = {
    markdown,
    problems: [],
    budget,
    placeholders: new Map(stored.map(block => [block.number, block])),
    kept: new Set(stored.map(({ node }) => node)),
    placed: new Map(),
    definitions,
    usedDefinitions: new Set(),
  };
  const contents = readContents(children, reading, { depth: 0, lists: 0 });
  refuseUnused(reading, repeated);
  if (reading.problems.length > 0) {
    const { problems } = reading;
    return { ok: false, problems: problems.sort((a, b) => a.line - b.line) };
  }
  return {
    ok: true,
    value: {
      root: {
        type: "root",
        version: 1,
        direction: null,
        format: "",
        indent: 0,
        children: contents.map(toBlock),
      },
    },
    places: contents.map(({ source: { position } }) => ({
      start: position?.start.offset ?? 0,
      end: position?.end.offset ?? 0,
    })),
    missing: stored.filter(block => !reading.placed.has(block.number)),
  };
}
