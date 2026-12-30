/**
 * Rich text nodes in the shape the editor stores them, with the settings a
 * new node starts from. A document read from Markdown is made of these, so it
 * is the same JSON the editor would have saved for it.
 *
 * @module lib/rich-text-nodes
 */

import type { RichTextNode } from "@nextlyhq/blocks-engine";

type Fields = Record<string, unknown>;

/** A node that holds others. */
function container(
  type: string,
  children: RichTextNode[],
  fields: Fields = {}
): RichTextNode {
  return {
    type,
    version: 1,
    direction: null,
    format: "",
    indent: 0,
    ...fields,
    children,
    // A block's `format` is its alignment, a keyword; the engine's node type
    // declares the number a text has.
  } as unknown as RichTextNode;
}

/** A paragraph, which also keeps the look of its first text. */
export function paragraphNode(
  children: RichTextNode[],
  alignment = ""
): RichTextNode {
  const first = children.find(({ type }) => type === "text" || type === "tab");
  return container("paragraph", children, {
    format: alignment,
    textFormat: first?.format ?? 0,
    textStyle: first?.style ?? "",
  });
}

export const headingNode = (
  level: number,
  children: RichTextNode[]
): RichTextNode => container("heading", children, { tag: `h${level}` });

export const quoteNode = (children: RichTextNode[]): RichTextNode =>
  container("quote", children);

/** A quote that holds blocks, which the editor marks as one. */
export const blockQuoteNode = (children: RichTextNode[]): RichTextNode =>
  container("quote", children, { shadowRoot: true });

export type ListType = "bullet" | "number" | "check";

export const listNode = (
  listType: ListType,
  start: number,
  children: RichTextNode[]
): RichTextNode =>
  container("list", children, {
    listType,
    start,
    tag: listType === "number" ? "ol" : "ul",
  });

export const listItemNode = (
  children: RichTextNode[],
  fields: { value: number; indent: number; checked?: boolean }
): RichTextNode => container("listitem", children, fields);

export const codeNode = (
  children: RichTextNode[],
  language: string | undefined
): RichTextNode =>
  container("code", children, language === undefined ? {} : { language });

export const linkNode = (
  children: RichTextNode[],
  url: string,
  title: string | null
): RichTextNode =>
  container("link", children, { url, title, rel: null, target: null });

/** An address linked because it was typed, not by the link dialog. */
export const autolinkNode = (
  children: RichTextNode[],
  url: string
): RichTextNode =>
  container("autolink", children, {
    url,
    title: null,
    rel: null,
    target: null,
    isUnlinked: false,
  });

export const tableNode = (rows: RichTextNode[]): RichTextNode =>
  container("table", rows);

export const tableRowNode = (cells: RichTextNode[]): RichTextNode =>
  container("tablerow", cells);

export const tableCellNode = (
  children: RichTextNode[],
  isHeader: boolean
): RichTextNode =>
  container("tablecell", children, {
    headerState: isHeader ? 1 : 0,
    colSpan: 1,
    rowSpan: 1,
    backgroundColor: null,
  });

export const ruleNode = (): RichTextNode => ({
  type: "horizontalrule",
  version: 1,
});

export const lineBreakNode = (): RichTextNode => ({
  type: "linebreak",
  version: 1,
});

export const imageNode = (
  src: string,
  altText: string,
  title: string | null | undefined
): RichTextNode => ({
  type: "image",
  version: 1,
  src,
  altText,
  ...(title ? { title } : {}),
});

/** One line of text as nodes. The editor keeps each tab as a node of its own. */
export function textNodes(
  text: string,
  format = 0,
  type: "text" | "code-highlight" = "text"
): RichTextNode[] {
  return text
    .split(/(\t)/)
    .filter(part => part !== "")
    .map(part => ({
      type: part === "\t" ? "tab" : type,
      version: 1,
      text: part,
      format,
      style: "",
      mode: "normal",
      detail: part === "\t" ? 2 : 0,
    }));
}
