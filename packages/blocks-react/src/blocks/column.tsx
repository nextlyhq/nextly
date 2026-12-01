/**
 * `core/column` — one column of a row.
 *
 * A preset over the same implementation `core/box` uses, and the child half of
 * the only nesting rule in the catalogue. It exists to give a column an
 * IDENTITY — a node id, and therefore a scoped class, a selection target and a
 * drop target — not to give it a capability a box lacks. See `columns.tsx` for
 * why that distinction is the one Elementor V3 got wrong.
 *
 * **It carries no width prop, and a width STYLE will not widen it either.**
 * The row is a grid, so its track list allocates the width; a `width` here
 * resizes the item inside its track and leaves the track unchanged. Unequal
 * columns are made by editing the ROW's `grid-template-columns` (e.g. `7fr
 * 3fr`). Worth knowing because the opposite is the natural assumption.
 *
 * **This module owns both halves' names and the column's own defaults**, so
 * `columns.tsx` imports from here and never the reverse. A cycle between the
 * two would be avoidable only by restating a value, which is the thing the
 * arrangement exists to prevent.
 *
 * @module blocks/library/column
 */
import { type BlockDefinition, defineBlock } from "@nextlyhq/blocks-engine";

import type { PageContext } from "../context";

import { LAYOUT } from "./categories";
import {
  CONTAINER_CHILD_GAP,
  containerLinkProps,
  CONTAINER_SUPPORTS,
  CONTENT_WIDTH_PROPS,
  linkableContainer,
  linkableContentModel,
  renderLinkableContainer,
} from "./container";
import type { ContainerProps } from "./container";
import { htmlTagProp } from "./html-tags";

/** The block name a `core/columns` slot accepts, in one place. */
export const COLUMN_BLOCK = "core/column";

/** The block name a `core/column` may sit inside, in one place. */
export const COLUMNS_BLOCK = "core/columns";

/**
 * The column's schema version, named so a row's slot template cannot drift
 * from it. A template that seeds nodes at a version the block no longer
 * declares makes row-seeded columns start in a different schema state from
 * columns inserted directly, and nothing would report it.
 */
export const COLUMN_VERSION = 1;

/** What a column starts as, wherever it is created from. */
export const COLUMN_DEFAULT_PROPS: ContainerProps = {
  as: "div",
  contained: false,
};

/**
 * What a column needs to stop its content forcing the row wider.
 *
 * A grid item defaults to `min-width: auto`, which floors its track at the
 * widest unbreakable content — one long URL then pushes the whole row into
 * horizontal overflow. `min-width: 0` lets the track shrink as the row asks.
 *
 * **Sizing lives on the ROW, not here.** `columns.tsx` uses
 * `grid-template-columns`, so equal sizing is a property of the track list and
 * each column needs no width of its own. That also keeps the pair honest about
 * differing in relationships rather than capabilities: a column declares no
 * dimension a box could not.
 *
 * Every property here is in `STYLE_CATALOG`. The compiler REJECTS unknown
 * properties rather than passing them through, so a declaration naming one is
 * silently dropped — and the catalog has flex CONTAINER properties but **no
 * flex ITEM properties at all** (no `flex`, `flexGrow`, `flexShrink`,
 * `flexBasis`), which is why this is a grid rather than the flex layout the
 * PoC column uses.
 */
export const COLUMN_BASE_STYLES = {
  base: { base: { minWidth: 0 } },
} as const;

// Marked as a linkable preset, so the page's compile and the editor know its
// link is stretched over it (`linkableContainer`).
export const column: BlockDefinition<ContainerProps, PageContext> =
  linkableContainer(
    defineBlock({
      name: COLUMN_BLOCK,
      version: COLUMN_VERSION,
      // What an author reads, in the Add panel and the block card: one plain
      // line. What the block does, for whoever maintains it: One column of a
      // core/columns row. A container with an identity, so it can be selected,
      // styled and dropped into.
      description: "One column inside Columns.",
      // Palette metadata. The category is imported rather than spelled here so
      // nineteen blocks cannot drift into nineteen headings; keywords are what
      // let a search for a word the description never uses still find this.
      editor: {
        label: "Column",
        icon: "column",
        category: LAYOUT,
        keywords: ["cell", "track"],
      },
      props: {
        // Narrower than a box's list: a column is a layout child, and `aside` or
        // `article` inside a row is nearly always a mistake the author meant to
        // make one level up. Anything genuinely semantic belongs in the column
        // rather than as the column.
        as: htmlTagProp(["div"]),
        ...CONTENT_WIDTH_PROPS,
        // A whole-column link, the same setting and the same stored values as
        // a Box's and a Card's, drawn as theirs are.
        ...containerLinkProps("column"),
      },
      defaultProps: COLUMN_DEFAULT_PROPS,
      example: { props: { as: "div" } },
      /**
       * The CHILD half of the nesting rule, stated here rather than inferred from
       * `core/columns`' allow-list.
       *
       * `block.ts` is explicit that neither half implies the other, and this is the
       * direction that matters for the editor: without it a column is insertable
       * anywhere, and an author who drops one onto the page root gets a container
       * that looks like a box, is styled like a box, and is silently governed by a
       * row that is not there.
       */
      parent: [COLUMNS_BLOCK],
      // An unrestricted slot: a column holds anything a page holds. The row
      // restricts what may be a COLUMN; it says nothing about what a column holds.
      slots: {
        // No declared starting children, for the same reason the slot is
        // unrestricted: a column holds anything, so no starting block is more
        // correct than none.
        children: {},
      },
      baseStyles: COLUMN_BASE_STYLES,
      childGap: CONTAINER_CHILD_GAP,
      supports: CONTAINER_SUPPORTS,
      // What it is as HTML follows the tag it renders, and its link.
      contentModel: linkableContentModel,
      render: renderLinkableContainer,
    })
  );
