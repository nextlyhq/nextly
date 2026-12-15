/**
 * `core/heading` — a section title.
 *
 * The level is STORED, never derived from the node's depth in the tree. A
 * builder that computes it from nesting produces a document whose outline
 * changes when a block is dragged, which is precisely the accessibility failure
 * headings exist to prevent: the level describes the content's structure, not
 * the editor's.
 *
 * Every heading with words carries an id, its anchor in the page outline
 * (`../outline`): unique on the whole page, so a link to a section lands on
 * the right one. A heading an author leaves out of the table of contents
 * (`tocExclude`) keeps its anchor; only the contents list skips it. A heading
 * with no words draws nothing on a published page or a preview
 * (`./empty-words`).
 *
 * ## What it stores
 *
 * Its words, with bold, italic, links and line breaks on some of them, as ONE
 * paragraph: the value a Text stores, held to the same restriction
 * (`toOneParagraph`) when it is read and when the editor writes it. A heading
 * stored as plain text, as every heading was before it could hold formatting,
 * is read as its words without formatting, each `\n` a line break, so it
 * draws as it did. Nothing rewrites it: the block keeps its version, and a
 * heading's words change shape only when its author edits them.
 *
 * Everything that reads a heading's words as one line (its anchor, the table
 * of contents, Layers, a linked card's name) reads them through the engine's
 * `oneParagraphLines`, which gives a plain string back as it is and a
 * formatted value's words without their formatting.
 *
 * @module blocks/heading
 */
import {
  type BlockDefinition,
  defineBlock,
  LINE_BREAKS_OPTION,
  ONE_PARAGRAPH_OPTION,
  oneParagraphLines,
  type RichTextValue,
  toOneParagraph,
} from "@nextlyhq/blocks-engine";
import { createElement } from "react";
import type { ReactElement, ReactNode } from "react";

import type { BlockRenderArgs, PageContext } from "../context";
import { headingAnchors } from "../outline";
import { drawsInteractive, RichTextParagraphContent } from "../rich-text";

import { CONTENT } from "./categories";
import { leftOutEmpty } from "./empty-words";
import { rankOfTag } from "./heading-anchors";
import {
  addressLinkFor,
  boundText,
  canLink,
  LINK_PROPS,
  linkFor,
  linksToEntry,
  readClaimOf,
  text,
  type LinkAttributes,
  type LinkProps,
} from "./props";
import { HEADING_CONVERTERS, withoutLinks } from "./text-conversions";

/** The levels a heading may render. */
export const HEADING_LEVELS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

export type HeadingLevel = (typeof HEADING_LEVELS)[number];

/**
 * A heading's props. Its optional link is the shared one every linking block
 * declares (an address or an entry, and how it opens), wrapped INSIDE the
 * heading, not around it.
 */
export interface HeadingProps extends LinkProps {
  /**
   * The heading's words: one paragraph with bold, italic, links and line
   * breaks, as a Text holds it. A string, as every heading stored before it
   * could hold formatting and as a binding fills it, is read as its words,
   * each `\n` a line break.
   */
  text?: string | RichTextValue;
  /** Which heading level to render. */
  level?: HeadingLevel;
  /**
   * Left out of a table of contents. The heading keeps its anchor, so a link
   * written by hand still reaches it.
   */
  tocExclude?: boolean;
}

/**
 * Render a heading, linked where its props say. Only a link to an entry
 * waits, for the entry's path; a heading linking by address, or not at all,
 * renders at once, as it always did.
 */
export function renderHeading(
  args: BlockRenderArgs<HeadingProps>
): ReactElement | Promise<ReactElement> | null {
  const { props, ctx, node } = args;
  // A heading with no words is no heading on the page: a screen reader would
  // announce an empty one. Judged before its link, so it waits on no entry.
  // The canvas still draws it, for its author to type in.
  if (leftOutEmpty(oneParagraphLines(props.text), ctx)) return null;
  if (linksToEntry(props)) {
    // Claimed as this block's, as every linking block's entry read is.
    return linkFor(props, (collection, id) =>
      ctx.resolveEntryPath(collection, id, readClaimOf(node))
    ).then(link => drawHeading(args, link));
  }
  return drawHeading(args, addressLinkFor(props));
}

/** The heading element, with its words inside the link where it has one. */
function drawHeading(
  {
    props,
    className,
    markProp,
    bound,
    ctx,
    node,
  }: BlockRenderArgs<HeadingProps>,
  link: LinkAttributes | undefined
): ReactElement {
  // Drawn at the level the page outline lists it at: `h1` to `h6`, else `h2`.
  const level: HeadingLevel = `h${rankOfTag(props.level)}`;
  // Its anchor in the page outline. An author's own CSS id is that anchor,
  // and the boundary draws it on the same element.
  // Read from its words alone, so formatting never changes where a link to
  // the section lands.
  const [anchor] = headingAnchors(ctx, node, oneParagraphLines(props.text));
  // A bound date keeps its machine-readable value, inside the anchor or the
  // heading itself. A bound field's words are drawn as they always were, a
  // newline in them a space; the author's own words are drawn with their
  // formatting and each line break they typed, inside the heading's own link
  // as words alone where it has one.
  const label =
    bound?.text === undefined
      ? ownWords(props.text, link !== undefined)
      : boundText(text(props.text), bound.text);

  // The text moves between two elements, which is why the block marks it rather
  // than an editor inferring it: linked, the words live inside the anchor;
  // unlinked, they are the heading's own child.
  const mark = markProp?.("text") ?? {};

  // The anchor goes INSIDE the heading. Wrapping the heading in a link instead
  // would put a block-level element in a phrasing context and, more usefully,
  // would make a screen reader announce the whole heading as a link even when
  // only part of it is meant to be one.
  const content =
    link === undefined
      ? label
      : createElement("a", { ...link, ...mark }, label);

  return createElement(
    level,
    {
      className,
      ...(anchor === undefined ? {} : { id: anchor }),
      ...(link === undefined ? mark : {}),
    },
    content
  );
}

/**
 * A heading's own words, drawn as a Text's are: its runs with their bold and
 * italic, its links, and a line break for each one typed. Inside the
 * heading's own link a word's link is drawn as its words, since a link inside
 * a link is not HTML. A heading stored as plain text is read as its words,
 * each newline a break, and draws the markup it always did.
 */
function ownWords(value: unknown, insideLink: boolean): ReactNode {
  const words = toOneParagraph(value).value;
  return createElement(RichTextParagraphContent, {
    value: insideLink ? linksAsWords(words) : words,
  });
}

/**
 * A one-paragraph value with every link in it drawn as its words: through
 * the restriction again, so the link's words join the runs beside them that
 * share their marks, as one paragraph stores them.
 */
function linksAsWords(value: RichTextValue): RichTextValue {
  return toOneParagraph({
    root: {
      ...value.root,
      children: value.root.children.map(block => ({
        ...block,
        children: withoutLinks(block.children ?? []),
      })),
    },
  }).value;
}

// Defined against the ENGINE's `defineBlock`, not the plugin SDK's: the engine
// declares the contract and the SDK re-exports it for third parties. The
// context is named rather than augmented, so a block compiled against the
// published types is typed the same as one compiled here. See `./index.ts`.
export const heading: BlockDefinition<HeadingProps, PageContext> = defineBlock({
  name: "core/heading",
  version: 1,
  // What an author reads, in the Add panel and the block card: one plain line.
  // What the block does, for whoever maintains it: A section title. The level
  // is chosen by the author, so the page outline stays stable when blocks move.
  description: "A title for a page or section.",
  // Palette metadata. The category is imported rather than spelled here so
  // nineteen blocks cannot drift into nineteen headings; keywords are what
  // let a search for a word the description never uses still find this.
  editor: {
    label: "Heading",
    icon: "heading",
    category: CONTENT,
    keywords: ["title", "headline", "h1", "h2"],
  },
  props: {
    // Shown on the canvas while it is empty, so a new Heading is placed with
    // no words of its own (the example below is for previews).
    text: {
      label: "Text",
      role: "content",
      // Still a line of text to a binding and a component, which fill it
      // with words; the option below is what says it may carry formatting.
      type: "text",
      inline: true,
      // Bold, italic and links on some of its words, edited with the same
      // toolbar as a Text and held to the same one paragraph.
      [ONE_PARAGRAPH_OPTION]: true,
      // Shift+Enter breaks the heading's line, on the canvas and in the
      // panel, kept as a line break in its one paragraph; Enter still ends
      // the edit. Drawn as a line break, read as a space wherever the
      // heading is read as one line.
      [LINE_BREAKS_OPTION]: true,
      placeholder: "Type a heading…",
    },
    level: {
      label: "Level",
      hint: "Use Heading 1 once per page.",
      optionLabels: {
        h1: "Heading 1",
        h2: "Heading 2",
        h3: "Heading 3",
        h4: "Heading 4",
        h5: "Heading 5",
        h6: "Heading 6",
      },
      type: "select",
      options: [...HEADING_LEVELS],
    },
    // The shared link, in its own Content › Link section as a Box's is: a
    // page, an entry or an address, and "Open in a new tab". The stored names
    // are the ones the heading always used; the relationship is in Advanced.
    href: { ...LINK_PROPS.href, section: "Link" },
    entryCollection: { ...LINK_PROPS.entryCollection, section: "Link" },
    entryId: { ...LINK_PROPS.entryId, section: "Link" },
    target: { ...LINK_PROPS.target, section: "Link" },
    rel: LINK_PROPS.rel,
    // Off by default: every heading is listed until its author says not.
    tocExclude: {
      label: "Leave out of table of contents",
      type: "checkbox",
      group: "advanced",
      section: "Visibility",
    },
  },
  defaultProps: { text: "", level: "h2" },
  // No `seo` offer: a heading never sets the page's title. The browser tab and
  // a search result read the page's SEO title, else its title in the content
  // type's pattern; a heading's wording is written for the reader of the
  // page, and the first one on it is often a slogan, not a name.
  example: { props: { text: "A section title", level: "h2" } },
  supports: {
    typography: true,
    color: true,
    background: true,
    spacing: true,
    dimensions: true,
    border: true,
    // A box casts a shadow, as a container's or a button's does.
    shadow: true,
    effects: true,
    position: true,
  },
  // A heading with a destination renders an `<a>` inside it, so it is
  // interactive while linked, to an address or an entry, and a linked
  // heading, which a linked Box, Card or Column refuses inside it.
  // Unlinked, it is interactive while a word in it links, decided the way the
  // renderer decides what it draws, as a Text's is.
  contentModel: props => {
    if (canLink(props))
      return { is: ["flow", "interactive", "linked-heading"] };
    return drawsInteractive(toOneParagraph(props.text).value.root.children)
      ? { is: ["flow", "interactive"] }
      : { is: ["flow"] };
  },
  // "Turn into" Text or Rich text: the words, and a link to an address.
  converters: HEADING_CONVERTERS,
  render: renderHeading,
});
