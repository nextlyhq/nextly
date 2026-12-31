/**
 * How the Markdown converter reads a stored node's fields and writes a stored
 * text, so that nothing an author typed is read as Markdown.
 *
 * @module lib/rich-text-markdown-text
 */

import { isPlainRecord } from "@nextlyhq/blocks-engine/format";

// ============================================================
// Reading stored nodes
// ============================================================

/** A stored node, read as the JSON it is: no field of it is trusted. */
export type StoredNode = Record<string, unknown>;

/**
 * A node's children. A stored `children` that is not a list is one malformed
 * child, so it is reported by a placeholder and not lost.
 */
export function childrenOf(node: StoredNode): readonly unknown[] {
  const { children } = node;
  if (children === undefined || children === null) return [];
  return Array.isArray(children) ? (children as unknown[]) : [children];
}

export function typeOf(node: unknown): string | undefined {
  return isPlainRecord(node) && typeof node.type === "string"
    ? node.type
    : undefined;
}

/** A stored text, or `undefined` when what is stored is not one. */
export function textOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : undefined;
}

/** The nodes whose words run on into the words beside them. */
export const RUNNING_TEXT: ReadonlySet<string | undefined> = new Set([
  "text",
  "tab",
  "code-highlight",
  "link",
  "autolink",
]);

/** The fields a node or a list entry of one keeps words in, as it shows them. */
const WORD_FIELDS = ["text", "altText", "alt", "title", "caption"] as const;

/** The fields a node keeps further words in, in lists of entries. */
const WORD_LISTS = ["buttons", "images", "children"] as const;

/**
 * Every word a node shows, on one line. It keeps a stack of its own, because
 * it is what reads a value nested too deep to be converted.
 */
export function wordsOf(node: unknown): string {
  const words: string[] = [];
  const stack: unknown[] = [node];
  while (stack.length > 0) {
    const item = stack.pop();
    if (isPlainRecord(item)) takeWords(item, words, stack);
    else if (Array.isArray(item)) pushAll(stack, item as unknown[]);
    else words.push(textOf(item) ?? "");
  }
  return words.join("").replace(/\s+/g, " ").trim();
}

/** Takes the words of one node, and puts what it holds on the stack. */
function takeWords(node: StoredNode, words: string[], stack: unknown[]): void {
  const runsOn = RUNNING_TEXT.has(typeOf(node));
  const fields = runsOn ? (["text"] as const) : WORD_FIELDS;
  const own = fields
    .map(field => textOf(node[field]) ?? "")
    .filter(Boolean)
    .join(" ");
  // A node that does not run on is set apart from the words on both sides.
  words.push(runsOn ? own : ` ${own}`);
  if (!runsOn) stack.push(" ");
  pushAll(
    stack,
    WORD_LISTS.map(field => node[field])
  );
}

/** Puts `items` on the stack so that the first of them is taken next. */
function pushAll(stack: unknown[], items: readonly unknown[]): void {
  for (let i = items.length - 1; i >= 0; i--) stack.push(items[i]);
}

// ============================================================
// Escaping
// ============================================================

/** A character as the numeric reference every Markdown reader decodes. */
export function reference(character: string): string {
  return `&#${character.codePointAt(0) ?? 0xfffd};`;
}

/** What Markdown reads as a character reference, matched where it starts. */
const REFERENCE = /&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][\dA-Za-z]*);/y;

function startsReference(text: string, at: number): boolean {
  REFERENCE.lastIndex = at;
  return REFERENCE.test(text);
}

/**
 * The first characters of a line that would start a block: a heading, a
 * quote, a list item, a rule, the line under a heading, or a table's rows.
 */
const BLOCK_START = /^(?:#{1,6}(?:\s|$)|[>|]|\+(?:\s|$)|[-=](?![A-Za-z\d])|:-)/;
const ORDERED_START = /^\d{1,9}(?=[.)](?:\s|$))/;

/** Where a line's text would start a block, or -1. */
function blockStartIn(text: string): number {
  if (BLOCK_START.test(text)) return 0;
  return ORDERED_START.exec(text)?.[0].length ?? -1;
}

const SPECIAL = /[\\`*~[\]<_&@:.#>|+\-=)]/g;
const ALPHANUMERIC = /[A-Za-z\d]/;

/**
 * Whether one of the `SPECIAL` characters is syntax where it stands. A
 * character at the end of the text is judged as if anything could follow it.
 */
function isSyntax(text: string, at: number, inLabel: boolean): boolean {
  const before = text[at - 1] ?? "";
  const after = text[at + 1] ?? "";
  switch (text[at]) {
    case "\\":
    case "`":
    case "*":
    case "~":
    case "[":
      return true;
    case "]":
      return inLabel;
    case "_":
      // Between two letters or digits it can neither open nor close emphasis.
      return !(ALPHANUMERIC.test(before) && ALPHANUMERIC.test(after));
    case "<":
      return after === "" || /[A-Za-z/!?]/.test(after);
    case "&":
      return startsReference(text, at);
    default:
      // GitHub's readers link a bare address, except inside a link.
      return !inLabel && isInBareAddress(text, at);
  }
}

/**
 * Whether a character makes the text around it a bare address: the `@` of an
 * email, the `:` of a web address, or the first dot of one from `www`.
 */
function isInBareAddress(text: string, at: number): boolean {
  switch (text[at]) {
    case "@":
      return (
        /[\w.+-]/.test(text[at - 1] ?? "") && /[\w-]/.test(text[at + 1] ?? "")
      );
    case ":":
      return (
        text.startsWith("//", at + 1) &&
        /(?:https?|ftp)$/i.test(text.slice(Math.max(0, at - 5), at))
      );
    case ".":
      return /(?:^|[^A-Za-z\d])www$/i.test(text.slice(Math.max(0, at - 4), at));
    default:
      return false;
  }
}

/** A stored text as Markdown that reads back as that text and nothing else. */
export function escapeText(
  text: string,
  { inLabel = false, startsBlock = false } = {}
): string {
  const blockStart = startsBlock ? blockStartIn(text) : -1;
  return text.replace(SPECIAL, (character, at: number) =>
    at === blockStart || isSyntax(text, at, inLabel)
      ? `\\${character}`
      : character
  );
}

/** A text that must stay on one line and has no line breaks of its own. */
export function escapeOneLine(
  text: string,
  options?: { inLabel: boolean }
): string {
  return escapeText(text, options).replace(/[\r\n]/g, reference);
}

/** Control characters, line endings among them. */
export const CONTROL = /\p{Cc}/u;
export const CONTROLS = /\p{Cc}/gu;

/** The `(address "title")` of a link or an image. */
export function writeTarget(url: string, title: unknown): string {
  // Between `<` and `>` an address may hold spaces and parentheses, so none
  // of them can end it. A line ending may not stand in either form.
  const escaped = escapeQuoted(url, /[\\<>`]/g);
  const address = /[\s()<>]/.test(url) || CONTROL.test(url);
  const written = address ? `<${escaped}>` : escaped;
  const name = textOf(title);
  return name
    ? `(${written} "${escapeQuoted(name, /[\\"`]/g)}")`
    : `(${written})`;
}

/** An address or a title: `syntax`, references and control characters escaped. */
function escapeQuoted(text: string, syntax: RegExp): string {
  return text
    .replace(syntax, "\\$&")
    .replace(/&/g, (character, at: number, whole: string) =>
      startsReference(whole, at) ? "\\&" : character
    )
    .replace(CONTROLS, reference);
}

const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/**
 * A value inside a placeholder's quotes. A line ending would end the tag's
 * block, and a table reads `|` and the backslash before one first.
 */
export function escapeAttribute(value: string): string {
  return value
    .replace(/[&<>"]/g, character => ATTRIBUTE_NAMES[character] ?? character)
    .replace(/[\\|]/g, reference)
    .replace(CONTROLS, reference);
}
