/**
 * A Sticky block at the top of the site header, holding at the top of the
 * window on the published page.
 *
 * Sticky keeps a block inside its parent's box. The header's landmark
 * (`<header data-nextly-region>`) and its page root are only as tall as the
 * header's blocks, so a Sticky block there could never move and scrolled away
 * with the page. A header whose top-level blocks include a Sticky one is drawn
 * with its landmark and page root taking no box of their own
 * (`display: contents`), so the block's parent is the page around them and it
 * sticks for the whole page, at the screen sizes and states its style says.
 * Both elements stay in the markup: the landmark is still the page's banner,
 * and the page root still scopes the header's rules.
 *
 * Every other header is drawn exactly as before. A host's own rule on
 * `header[data-nextly-region]` (a padding, a background) draws nothing on a
 * header that holds a Sticky block, since the landmark has no box.
 *
 * @module region-sticky
 */
import { PAGE_ROOT_CLASS, type BlockDocument } from "@nextlyhq/blocks-engine";
import { createElement, type ReactElement } from "react";

import type { PreparedDocument } from "./prepare-document";

/** The landmark's mark for a header holding a Sticky block. */
export const STICKY_REGION_ATTRIBUTE = "data-nextly-sticky";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a block's own styles make it Sticky at any screen size or state. */
function stylesSticky(styles: unknown): boolean {
  if (!isRecord(styles)) return false;
  for (const states of Object.values(styles)) {
    if (!isRecord(states)) continue;
    for (const values of Object.values(states)) {
      if (!isRecord(values)) continue;
      const position = values.position;
      if (isRecord(position) && position.type === "sticky") return true;
    }
  }
  return false;
}

/**
 * Whether a header's top-level blocks include a Sticky one, read as the page
 * draws them: from the region's prepared tree, where the header component
 * the region places is already drawn as its own blocks, under the renderer's
 * budget and cycle checks. Unprepared, only the document's own top level is
 * read, and nothing is expanded here. A Sticky block deeper down sticks
 * inside its own top-level block, as CSS says, and leaves the header as it
 * was.
 */
export function holdsStickyBlock(
  document: BlockDocument,
  prepared: PreparedDocument | null | undefined
): boolean {
  const nodes = prepared?.presented.nodes ?? document.nodes;
  return nodes.some(node => stylesSticky(node.styles));
}

/**
 * The rules that let the header's Sticky block stick against the page:
 * - the landmark and its page root take no box;
 * - the header's top-level blocks take the page root's sideways overflow,
 *   at no weight. A sheet that slides a block in clips its page root's
 *   sideways overflow (`overflow-x: clip`), so a block waiting to come in
 *   never widens the page; with no box the page root clips nothing, so the
 *   blocks clip in its place, and only where it would have. An author's own
 *   overflow on a block still wins.
 */
const STICKY_REGION_CSS = [
  `[${STICKY_REGION_ATTRIBUTE}],[${STICKY_REGION_ATTRIBUTE}]>.${PAGE_ROOT_CLASS}{display:contents}`,
  `:where([${STICKY_REGION_ATTRIBUTE}]>.${PAGE_ROOT_CLASS}>:not(style)){overflow-x:inherit}`,
].join("");

/** That rule, hoisted and deduped to one copy per page. */
export function StickyRegionRule(): ReactElement {
  return createElement(
    "style",
    { href: "nx-sticky-region", precedence: "default" },
    STICKY_REGION_CSS
  );
}
