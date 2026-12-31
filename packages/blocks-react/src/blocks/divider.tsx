/**
 * `core/divider` — a thematic break.
 *
 * An `<hr>` rather than a styled empty div, because the break is part of the
 * content's meaning: it separates one topic from the next, and the element says
 * so to a reader who cannot see the line. A divider used purely for decoration
 * should be a `core/spacer` with a border instead.
 *
 * @module blocks/divider
 */
import { type BlockDefinition, defineBlock } from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";

import type { BlockRenderArgs, PageContext } from "../context";

import { LAYOUT } from "./categories";

export type DividerProps = Record<string, never>;

export function renderDivider({
  className,
}: BlockRenderArgs<DividerProps>): ReactElement {
  return <hr className={className} />;
}

/**
 * The rule itself, and the air around it.
 *
 * A user agent draws `<hr>` with an inset 3D border that no design system wants
 * and a reset removes entirely — so the element is either wrong or invisible
 * depending on the host. All four sides are stated so neither outcome survives:
 * three at zero, one hairline in the border token, which is a token because it
 * is a COLOUR and a literal would be wrong in one of the two themes.
 *
 * The line fills its parent's content width unless it sets a width of its
 * own. An `<hr>` has no content to size it, so under a parent that doesn't
 * stretch its blocks (a Stack centered, a Grid placing its items) an
 * automatic width is nothing at all and the line disappears. `100%` rather
 * than a self-alignment: a set width replaces it and keeps the parent's
 * place, where `stretch` with a set width sends the block to the start.
 */
const DIVIDER_BASE_STYLES = {
  base: {
    base: {
      // No outer margin: the rule is spaced from its neighbours by the gap of
      // whatever holds it, like every other block.
      margin: { blockStart: "0", blockEnd: "0" },
      width: "100%",
      // In a Row the full width is only a start: the line gives way before
      // anything beside it, so they keep their own width and it takes what
      // is left. A Row shares a shortfall by each item's size times its
      // shrink, so the line's must dwarf a neighbour's: at 999 a word beside
      // it still lost a few hundredths of a pixel, enough to wrap. Only a
      // flex item shrinks, so elsewhere it does nothing.
      flexShrink: 1_000_000,
      border: {
        width: {
          blockStart: "1px",
          blockEnd: "0",
          inlineStart: "0",
          inlineEnd: "0",
        },
        style: "solid",
        color: { $token: "color.border" },
      },
    },
  },
} as const;

// Defined against the ENGINE's `defineBlock`, not the plugin SDK's: the engine
// declares the contract and the SDK re-exports it for third parties. The
// context is named rather than augmented, so a block compiled against the
// published types is typed the same as one compiled here. See `./index.ts`.
export const divider: BlockDefinition<DividerProps, PageContext> = defineBlock({
  name: "core/divider",
  version: 1,
  // What an author reads, in the Add panel and the block card: one plain line.
  // What the block does, for whoever maintains it: A thematic break between
  // sections, announced as a separator rather than drawn as a decorative line.
  description: "A line between parts of a page.",
  // Palette metadata. The category is imported rather than spelled here so
  // nineteen blocks cannot drift into nineteen headings; keywords are what
  // let a search for a word the description never uses still find this.
  editor: {
    label: "Divider",
    icon: "divider",
    category: LAYOUT,
    keywords: ["hr", "rule", "separator", "break"],
  },
  props: {},
  defaultProps: {},
  example: { props: {} },
  // No colour group: a divider has no text to colour. Its line is its top
  // border, coloured in Style › Border.
  supports: {
    border: true,
    spacing: true,
    dimensions: true,
    effects: true,
    // Pinned or offset like any block; only the Spacer, which is empty
    // space, keeps none.
    position: true,
  },
  baseStyles: DIVIDER_BASE_STYLES,
  render: renderDivider,
});
