/**
 * `core/rich-text` — a passage with formatting inside it.
 *
 * The counterpart to `core/text`, which holds a plain string. Bold inside a
 * sentence, a link mid-paragraph, a list, a heading between two paragraphs: all
 * of those are one value here rather than a block each, because they are one
 * passage to the person who wrote them.
 *
 * ## It draws the value, it does not define how
 *
 * The stored shape, the format bits and the walk that turns a tree into
 * elements all live outside this file — the shape in the engine, the walk in
 * {@link module:rich-text}. This block is the registration that puts them on a
 * page, and it deliberately holds no reading rules of its own: a second reader
 * of one format is how two surfaces come to disagree about what a node means,
 * and the disagreement is silent on both.
 *
 * That is also why the value reaches the renderer unnarrowed. `RichText` takes
 * `unknown` and draws nothing for a value that is not rich text, so a prop
 * holding a string left by an older document, or a null, renders empty instead
 * of throwing on a live page.
 *
 * @module blocks/rich-text
 */
import {
  type BlockDefinition,
  blockTypeClassName,
  defineBlock,
  PAGE_ROOT_CLASS,
  isRichTextValue,
  RICH_TEXT_PROP_TYPE,
  richTextToPlainText,
  type RichTextValue,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";

import type { BlockRenderArgs, PageContext } from "../context";
import { passageAnchors } from "../outline";
import { drawsInteractive, RichText } from "../rich-text";

import { CONTENT } from "./categories";
import { RICH_TEXT_CONVERTERS } from "./text-conversions";

export interface RichTextBlockProps {
  /** The passage, as the editor serialized it. */
  content?: RichTextValue;
}

/**
 * This block's EMPTY value, in the same sense `core/text` holds `""`.
 *
 * One empty paragraph rather than no children, because that is what an editor
 * hands back for an empty passage and because a root with nothing in it renders
 * to nothing at all.
 *
 * It is not what a newly inserted block holds. The palette overlays a
 * definition's `example` on top of its defaults, and this block declares one —
 * so an inserted passage carries the worked instance, exactly as inserting
 * `core/text` yields its example sentence rather than an empty string. Nothing
 * is shared between insertions either way: each one deep-clones the props it
 * was given.
 */
const EMPTY_PASSAGE: RichTextValue = {
  root: {
    type: "root" as const,
    children: [{ type: "paragraph", children: [] }],
  },
};

/** The class every Rich text's root wears, its block type's. */
const RICH_TEXT_CLASS = blockTypeClassName("core/rich-text");

/**
 * What a passage's lists and quotes draw, whatever the host's own reset.
 *
 * Tailwind's Preflight, which the scaffold imports, sets `list-style: none`
 * on every list, so a bulleted list in a passage would be lines with no
 * bullets: a list to a screen reader and not to the eye. The markers come
 * back with `revert` (discs for one, numerals for the other, circles for a
 * list inside one, from one rule), with the room a browser itself reserves
 * for them, as the List block does.
 *
 * A quote in a passage is set apart by a line and an indent, in the text's
 * own colour faded, so it reads on any section. Its inline margin is taken
 * off, so the indent is this one on every host rather than the browser's
 * 40px where there is no reset. Only inside a Rich text: the Quote block
 * draws its quotation its own way and is not reached.
 *
 * Under the page root and the block's class, so it outweighs a bare reset
 * and stays below anything an author sets on the block. The canvas draws the
 * same block while a passage is edited, so the rule holds there too.
 * Hoisted and deduped by React, one per page.
 */
const RICH_TEXT_CSS = [
  `.${PAGE_ROOT_CLASS} .${RICH_TEXT_CLASS} :where(ul, ol){list-style-type:revert;padding-inline-start:2.5em}`,
  `.${PAGE_ROOT_CLASS} .${RICH_TEXT_CLASS} :where(blockquote){margin-inline:0;padding-inline-start:1em;border-inline-start-width:0.25em;border-inline-start-style:solid;border-inline-start-color:color-mix(in srgb, currentColor 35%, transparent)}`,
].join("");

/** The key the passage's list and quote rule is hoisted under. */
const RICH_TEXT_STYLE_KEY = "nx-rich-text-lists";

export function renderRichText({
  props,
  className,
  markProp,
  hostPolicy,
  ctx,
  node,
}: BlockRenderArgs<RichTextBlockProps>): ReactElement {
  /*
   * The wrapper carries both the class and the mark, so the element an author
   * puts a caret into is the element the block's styles apply to. Marking an
   * inner element instead would edit a passage whose padding and colour sit on
   * a parent the editor never told anyone about.
   */
  return (
    <div className={className} {...markProp?.("content")}>
      {isRichTextValue(props.content) ? (
        <style href={RICH_TEXT_STYLE_KEY} precedence="default">
          {RICH_TEXT_CSS}
        </style>
      ) : null}
      {/*
       * Every heading carries its anchor from the page outline, unique on
       * the whole page: a heading this passage shares with another, or with
       * a Heading block, is numbered rather than repeated. Inside a list's
       * entry the passage may be the entry's own, so its anchors are made
       * from the passage drawn (`passageAnchors`).
       */}
      <RichText
        value={props.content}
        hostPolicy={hostPolicy}
        anchors={passageAnchors(ctx, node.id, props.content)}
      />
    </div>
  );
}

// Defined against the ENGINE's `defineBlock`, not the plugin SDK's: the engine
// declares the contract and the SDK re-exports it for third parties. The
// context is named rather than augmented, so a block compiled against the
// published types is typed the same as one compiled here. See `./index.ts`.
export const richText: BlockDefinition<RichTextBlockProps, PageContext> =
  defineBlock({
    name: "core/rich-text",
    version: 1,
    // What an author reads, in the Add panel and the block card: one plain
    // line. What the block does, for whoever maintains it: A passage of
    // formatted text: bold and links within a sentence, lists, and headings
    // between paragraphs, all held as one value.
    description: "Text with bold, links, lists and headings.",
    // Palette metadata. The category is imported rather than spelled here so
    // nineteen blocks cannot drift into nineteen headings; keywords are what
    // let a search for a word the description never uses still find this.
    editor: {
      label: "Rich text",
      // Its own mark, so a passage is told from plain Text at a glance.
      icon: "rich-text",
      category: CONTENT,
      keywords: ["rich text", "formatted", "prose", "wysiwyg", "editor"],
    },
    props: {
      content: {
        label: "Text",
        role: "content",
        type: RICH_TEXT_PROP_TYPE,
        inline: true,
      },
    },
    defaultProps: { content: EMPTY_PASSAGE },
    /*
     * The words, with the formatting dropped. Taken from the engine's own
     * flattener rather than a walk written here: a description that disagreed
     * with the page would be the one a crawler quotes, and nothing on the page
     * would show the disagreement.
     *
     * Guarded because `props` is whatever the document stored, and the flattener
     * takes a value already known to be rich text.
     */
    seo: props =>
      isRichTextValue(props.content)
        ? { description: richTextToPlainText(props.content) }
        : undefined,
    example: {
      props: {
        content: {
          root: {
            type: "root",
            children: [
              {
                type: "paragraph",
                children: [
                  {
                    type: "text",
                    text: "A passage of formatted text.",
                    format: 0,
                  },
                ],
              },
            ],
          },
        },
      },
    },
    // The space between this block's own paragraphs, headings and lists:
    // inside the block, from the second element on, so none of it reaches the
    // block's outer edge. `1em` follows the size of the element it spaces.
    childGap: { $token: "space.paragraph" },
    supports: {
      typography: true,
      color: true,
      spacing: true,
      dimensions: true,
      background: true,
      border: true,
      // A box casts a shadow, as a container's or a button's does.
      shadow: true,
      effects: true,
      position: true,
    },
    // A passage drawing a link or a button is interactive while it does,
    // decided the way the renderer decides what it draws.
    contentModel: props =>
      isRichTextValue(props.content) &&
      drawsInteractive(props.content.root.children)
        ? { is: ["flow", "interactive"] }
        : { is: ["flow"] },
    // "Turn into" Text or Heading, while it is one paragraph or one heading.
    converters: RICH_TEXT_CONVERTERS,
    render: renderRichText,
  });
