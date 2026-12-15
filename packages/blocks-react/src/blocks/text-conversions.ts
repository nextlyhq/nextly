/**
 * "Turn into" between the three blocks that hold words: Text, Rich text and
 * Heading.
 *
 * Each block declares its converters (`BlockDefinition.converters`); they are
 * written here, side by side, because each pair is one rule read from both
 * ends: what a Text's marks become in a Rich text, and what a Rich text must
 * be to become a Text. The engine's "Turn into" carries what every block keeps
 * whatever its type (its name, styles, block style, visibility, conditions);
 * these say only what the words become, and what is lost.
 *
 * - Text → Rich text keeps the words, bold, italic and links.
 * - Text or Rich text → Heading keeps the words, their bold, italic and
 *   links, and their line breaks: a heading holds what a Text holds, one
 *   paragraph restricted by the same rule (`toOneParagraph`).
 * - Rich text → Text or Heading only when it is one paragraph or one heading,
 *   and otherwise says why. A heading's level is kept; what one paragraph
 *   cannot hold is removed, and said.
 * - Heading → Text or Rich text keeps the words and their formatting, and a
 *   link to an address around them, as the heading draws it: a word's own
 *   link inside that one is kept as its words. A link to an entry cannot be
 *   held there and is removed, and said.
 *
 * @module blocks/text-conversions
 */
import {
  type BlockConversion,
  type BlockConverter,
  type OneParagraph,
  isRichTextNode,
  isRichTextValue,
  type RichTextNode,
  type RichTextValue,
  toOneParagraph,
} from "@nextlyhq/blocks-engine";

import type { HeadingProps } from "./heading";
import type { ParagraphProps } from "./paragraph";
import { linksToEntry, text, url } from "./props";
import type { RichTextBlockProps } from "./rich-text";

/** The three blocks, by name. */
export const TEXT_BLOCK = "core/text";
export const RICH_TEXT_BLOCK = "core/rich-text";
export const HEADING_BLOCK = "core/heading";

/** What a turn says it loses, or why it refuses. */
export const TURN_INTO_WORDS = {
  onlyLightMarks: "Only bold, italic and links are kept",
  linkRemoved: "The link is removed",
  relRemoved: "The link's relationship is removed",
  notOneBlockToText:
    "Only a Rich text with one paragraph or one heading can become Text.",
  notOneBlockToHeading:
    "Only a Rich text with one paragraph or one heading can become a Heading.",
  notWordsToText: "It holds a button or something else a Text can't hold.",
  notWordsToHeading:
    "It holds a button or something else a Heading can't hold.",
} as const;

/** The inline nodes a Text or a Heading can take the words of. */
const WORD_NODES: ReadonlySet<string> = new Set([
  "text",
  "linebreak",
  "tab",
  "link",
  "autolink",
]);

/** The level a heading is given when nothing says which. */
const DEFAULT_LEVEL = "h2";

/** A level a heading may have, as Rich text and Heading both store it. */
const LEVEL = /^h[1-6]$/;

/** A value of one block, rooted. */
function rooted(children: RichTextNode[]): RichTextValue {
  return { root: { type: "root", children } };
}

/**
 * Every node under these, walked with a stack, as every reader of stored rich
 * text is, since a value can nest deep.
 */
function everyNode(nodes: readonly unknown[]): RichTextNode[] {
  const out: RichTextNode[] = [];
  const stack = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isRichTextNode(node)) continue;
    out.push(node);
    if (Array.isArray(node.children)) stack.push(...node.children);
  }
  return out;
}

/** Whether a block holds only words, line breaks and links. */
function holdsOnlyWords(block: RichTextNode): boolean {
  return everyNode(block.children ?? []).every(node =>
    WORD_NODES.has(node.type)
  );
}

/** A paragraph's inline nodes, as a one-paragraph value holds them. */
function paragraphChildren(value: RichTextValue): RichTextNode[] {
  return value.root.children[0]?.children ?? [];
}

/** A list of nodes still to be copied, and the copy it goes into. */
interface ToCopy {
  readonly from: readonly unknown[];
  readonly into: RichTextNode[];
}

/**
 * Pushes nodes onto a stack back to front, one by one, so they pop in their
 * own order. Never spread as a call's arguments: a stored list can be longer
 * than a call can take.
 */
function pushReversed(stack: unknown[], nodes: readonly unknown[]): void {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    stack.push(nodes[index]);
  }
}

/**
 * Nodes with every link in them replaced by its children: what a heading
 * with a link of its own draws inside that link, since a link inside a link
 * is not HTML (a browser takes the outer one apart). Walked with a stack and
 * copied, as every reader of stored rich text is, since a value can nest
 * deep; the input is not changed.
 */
function withoutLinks(nodes: readonly RichTextNode[]): RichTextNode[] {
  const out: RichTextNode[] = [];
  const pending: ToCopy[] = [{ from: nodes, into: out }];
  while (pending.length > 0) {
    const next = pending.pop();
    if (next !== undefined) copyWithoutLinks(next, pending);
  }
  return out;
}

/**
 * One list's nodes copied into its copy, in order: a link's children in the
 * link's place among its siblings, and a container's children queued to be
 * copied into the container's copy in turn.
 */
function copyWithoutLinks(list: ToCopy, pending: ToCopy[]): void {
  const queue: unknown[] = [];
  pushReversed(queue, list.from);
  while (queue.length > 0) {
    const node = queue.pop();
    if (!isRichTextNode(node)) continue;
    const children = Array.isArray(node.children) ? node.children : undefined;
    if (node.type === "link" || node.type === "autolink") {
      pushReversed(queue, children ?? []);
    } else if (children === undefined) {
      list.into.push({ ...node });
    } else {
      const kids: RichTextNode[] = [];
      list.into.push({ ...node, children: kids });
      pending.push({ from: children, into: kids });
    }
  }
}

/**
 * A heading's stored words with every link in them replaced by its words,
 * before the one restriction reads them: what the heading draws inside a
 * link of its own, and holds inside it once turned. Taken out first, so the
 * restriction joins each link's words to the runs beside them as it reads
 * the value, rather than a second walk over words already restricted, whose
 * budget would cut the last lines of a very long heading. An older string
 * holds no links and is returned as it is.
 */
export function linksTakenOut(value: unknown): unknown {
  if (!isRichTextValue(value)) return value;
  return {
    root: { ...value.root, children: withoutLinks(value.root.children) },
  };
}

/** Words as a heading at a level, with what one paragraph could not hold said. */
function asHeading(kept: OneParagraph, level: string): BlockConversion {
  return {
    props: { text: kept.value, level },
    ...(kept.dropped ? { dropped: TURN_INTO_WORDS.onlyLightMarks } : {}),
  };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** Text → Rich text: the paragraph as it is, marks and links included. */
const textToRichText: BlockConverter<ParagraphProps> = {
  carries: { text: "content" },
  convert: props => ({ props: { content: toOneParagraph(props.text).value } }),
};

/**
 * Text → Heading: the paragraph as it is, words, marks, links and line
 * breaks: a heading holds one paragraph as a Text does.
 */
const textToHeading: BlockConverter<ParagraphProps> = {
  carries: { text: "text" },
  convert: props => asHeading(toOneParagraph(props.text), DEFAULT_LEVEL),
};

/** What a Text can be turned into. */
export const TEXT_CONVERTERS: Readonly<
  Record<string, BlockConverter<ParagraphProps>>
> = {
  [RICH_TEXT_BLOCK]: textToRichText,
  [HEADING_BLOCK]: textToHeading,
};

// ---------------------------------------------------------------------------
// Rich text
// ---------------------------------------------------------------------------

/**
 * The passage's one paragraph or one heading, or `null` when it holds more
 * (two paragraphs, a list, a quote). An empty passage is one empty paragraph,
 * and a value that is not rich text is read as its words.
 */
function oneBlockOf(content: unknown): RichTextNode | null {
  if (!isRichTextValue(content)) {
    return toOneParagraph(content).value.root.children[0] ?? null;
  }
  const blocks = content.root.children;
  if (blocks.length === 0) return { type: "paragraph", children: [] };
  const [only] = blocks;
  if (blocks.length > 1 || !isRichTextNode(only)) return null;
  return only.type === "paragraph" || only.type === "heading" ? only : null;
}

/** Rich text → Text: its one block as a paragraph, light marks kept. */
const richTextToText: BlockConverter<RichTextBlockProps> = {
  carries: { content: "text" },
  convert: props => {
    const block = oneBlockOf(props.content);
    if (block === null) return { refused: TURN_INTO_WORDS.notOneBlockToText };
    if (!holdsOnlyWords(block)) {
      return { refused: TURN_INTO_WORDS.notWordsToText };
    }
    const kept = toOneParagraph(rooted([{ ...block, type: "paragraph" }]));
    return {
      props: { text: kept.value },
      ...(kept.dropped ? { dropped: TURN_INTO_WORDS.onlyLightMarks } : {}),
    };
  },
};

/**
 * A node with each tab in it read as the space it shows: one paragraph
 * holds no tab, and a tab between two words would otherwise be dropped,
 * joining them.
 */
function tabsAsSpaces(node: RichTextNode): RichTextNode {
  // A copy made with a stack rather than by recursing: stored text may nest
  // deeper than a call stack runs.
  const copyOf = (each: RichTextNode): RichTextNode =>
    each.type === "tab" ? { type: "text", text: " ", format: 0 } : { ...each };
  const top = copyOf(node);
  const pending: RichTextNode[] = [top];
  while (pending.length > 0) {
    const each = pending.pop();
    if (each === undefined || !Array.isArray(each.children)) continue;
    const children = each.children.map(child => {
      const copy = copyOf(child);
      pending.push(copy);
      return copy;
    });
    (each as { children: RichTextNode[] }).children = children;
  }
  return top;
}

/** Rich text → Heading: its one block's words, a heading's level kept. */
const richTextToHeading: BlockConverter<RichTextBlockProps> = {
  carries: { content: "text" },
  convert: props => {
    const block = oneBlockOf(props.content);
    if (block === null) {
      return { refused: TURN_INTO_WORDS.notOneBlockToHeading };
    }
    if (!holdsOnlyWords(block)) {
      return { refused: TURN_INTO_WORDS.notWordsToHeading };
    }
    const tag = block.type === "heading" ? block.tag : undefined;
    // Its one block as one paragraph, light marks, links and breaks kept.
    return asHeading(
      toOneParagraph(rooted([tabsAsSpaces({ ...block, type: "paragraph" })])),
      typeof tag === "string" && LEVEL.test(tag) ? tag : DEFAULT_LEVEL
    );
  },
};

/** What a Rich text can be turned into. */
export const RICH_TEXT_CONVERTERS: Readonly<
  Record<string, BlockConverter<RichTextBlockProps>>
> = {
  [TEXT_BLOCK]: richTextToText,
  [HEADING_BLOCK]: richTextToHeading,
};

// ---------------------------------------------------------------------------
// Heading
// ---------------------------------------------------------------------------

/**
 * A heading's words as one paragraph's nodes, their formatting kept: inside a
 * link where the heading links to an address, and what is lost said where it
 * links to an entry, which a link in a passage cannot hold, or has a
 * relationship a passage's link cannot hold.
 */
function headingInline(
  props: HeadingProps,
  bound: readonly string[] = []
): {
  readonly inline: RichTextNode[];
  readonly dropped?: string;
} {
  // An entry link a passage cannot hold, or any link around words a field
  // fills: the field replaces the whole value, link and all.
  const fieldWords = bound.includes("text") && url(props.href) !== undefined;
  // An older heading's string is read as its words, as the heading draws it.
  const words = paragraphChildren(toOneParagraph(props.text).value);
  if (linksToEntry(props) || fieldWords) {
    return { inline: words, dropped: TURN_INTO_WORDS.linkRemoved };
  }
  const href = url(props.href);
  if (href === undefined) return { inline: words };
  return linkedInline(
    href,
    props,
    paragraphChildren(toOneParagraph(linksTakenOut(props.text)).value)
  );
}

/**
 * A heading's words, already restricted, inside its link to an address: the
 * link through the one restriction, so it is one a Text can hold; a
 * relationship that cannot come along is said.
 */
function linkedInline(
  href: string,
  props: HeadingProps,
  words: RichTextNode[]
): { readonly inline: RichTextNode[]; readonly dropped?: string } {
  // As the Heading draws it: its words, however spaced, and in the lowercase
  // a link's relationships are read in.
  const rel = [
    ...new Set(text(props.rel).toLowerCase().split(/\s+/).filter(Boolean)),
  ].join(" ");
  // The link alone is restricted, around one word, for its address, target
  // and relationships; the words go in after, so they are not walked a
  // second time, where the restriction's budget would cut the last lines of
  // a very long heading.
  const link: RichTextNode = {
    type: "link",
    url: href,
    ...(props.target === "_blank" ? { target: "_blank" } : {}),
    ...(rel === "" ? {} : { rel }),
    children: [{ type: "text", text: "link", format: 0 }],
  };
  const [kept] = paragraphChildren(
    toOneParagraph(rooted([{ type: "paragraph", children: [link] }])).value
  );
  const inline =
    kept?.type === "link" && words.length > 0
      ? [{ ...kept, children: words }]
      : words;
  const relKept = inline.some(node => node.type === "link" && node.rel === rel);
  return rel === "" || relKept
    ? { inline }
    : { inline, dropped: TURN_INTO_WORDS.relRemoved };
}

/** Heading → Text: the words, and a link to an address around them. */
const headingToText: BlockConverter<HeadingProps> = {
  carries: { text: "text" },
  convert: (props, context) => {
    const { inline, dropped } = headingInline(props, context?.bound);
    return {
      props: { text: rooted([{ type: "paragraph", children: inline }]) },
      ...(dropped === undefined ? {} : { dropped }),
    };
  },
};

/** Heading → Rich text: a heading of the same level inside the passage. */
const headingToRichText: BlockConverter<HeadingProps> = {
  carries: { text: "content" },
  convert: (props, context) => {
    const { inline, dropped } = headingInline(props, context?.bound);
    const tag =
      typeof props.level === "string" && LEVEL.test(props.level)
        ? props.level
        : DEFAULT_LEVEL;
    return {
      props: {
        content: rooted([{ type: "heading", tag, children: inline }]),
      },
      ...(dropped === undefined ? {} : { dropped }),
    };
  },
};

/** What a Heading can be turned into. */
export const HEADING_CONVERTERS: Readonly<
  Record<string, BlockConverter<HeadingProps>>
> = {
  [TEXT_BLOCK]: headingToText,
  [RICH_TEXT_BLOCK]: headingToRichText,
};
