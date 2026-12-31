/**
 * When a block's words say nothing, and what a page then draws of it.
 *
 * A Heading, List item or Quote left empty publishes as empty markup: an
 * empty `<h2>` a screen reader announces as a heading with nothing in it, a
 * bare bullet, an empty quotation. On a page a visitor is served, and in a
 * preview, such words are left out, as an Image with no picture is. Where an
 * author is looking (`diagnostics`, the editor's canvas) they are drawn as
 * stored, so the empty block is still there to click and type in, with the
 * placeholder the canvas draws in it.
 *
 * A bound value reaches the block already filled, so one that came to
 * nothing is judged here the same way.
 *
 * @module blocks/empty-words
 */
import type { PageContext } from "../context";

/**
 * Whether an author is looking at the page, on the editor's canvas: the
 * renderer's one signal for it, the one an Image's empty box reads too.
 */
export function authorLooking(
  ctx: Pick<PageContext, "diagnostics"> | undefined
): boolean {
  return ctx?.diagnostics === true;
}

/**
 * Whether these words are left off the page: they say nothing (empty, or
 * only spaces, as the page outline reads a heading's words) and no author is
 * looking. Never on the canvas, which draws every block as stored.
 */
export function leftOutEmpty(
  words: string,
  ctx: Pick<PageContext, "diagnostics"> | undefined
): boolean {
  return words.trim() === "" && !authorLooking(ctx);
}
