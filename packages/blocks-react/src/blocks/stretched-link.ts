/**
 * A linked Box, Card or Column as a stretched link: the container keeps its
 * own tag, and one real link, first inside it, is laid over the whole
 * container by the page's stylesheet. A visitor clicks anywhere on the card to
 * follow it, while a Button, a link in its text, an enlarging picture or an
 * inner linked box each keep their own destination, drawn above that area.
 *
 * Why its own element rather than the heading's words wrapped in the link:
 * it works with no heading, with a heading whose words a field fills, and
 * without restyling the heading. Its name is text a screen reader reads and
 * the eye does not see, which every screen reader reads, where an empty link
 * named by an attribute is read less reliably.
 *
 * No script: the stretch is CSS alone, so a page with scripts off links the
 * same, and nothing forwards clicks.
 *
 * @module blocks/stretched-link
 */
import { asOneLine, walkNodes, type BlockNode } from "@nextlyhq/blocks-engine";

import type { PageContext } from "../context";

import { fillItemBindings } from "./list-batch";
import { text } from "./props";

/** The marker on a container drawn as a stretched link. */
export const LINKED_ATTRIBUTE = "data-nx-linked";

/** The marker on the container's own link, the one stretched over it. */
export const STRETCHED_LINK_ATTRIBUTE = "data-nx-stretched-link";

/** The key the rules below are hoisted under, so a page carries one copy. */
export const STRETCHED_LINK_STYLE_KEY = "nx-stretched-link";

const LINKED = `[${LINKED_ATTRIBUTE}]`;
const LINK = `[${STRETCHED_LINK_ATTRIBUTE}]`;

/**
 * What a visitor can press inside a linked container, each drawn above the
 * link so it keeps its own destination: links and buttons (an enlarging
 * picture is a button), form controls, a disclosure's summary, frames and
 * players, anything made focusable, and an inner linked container, whose own
 * link then covers only it.
 */
const CONTROLS = [
  "a[href]",
  "button",
  "summary",
  "input",
  "select",
  "textarea",
  "label",
  "iframe",
  "video[controls]",
  "audio[controls]",
  "[tabindex]",
  LINKED,
].join(",");

/**
 * The rules, hoisted and deduped to one copy per page (`<style href>` with
 * `precedence`), carried by every linked container so none reaches a page
 * without them.
 *
 * - The container is the box the link fills, and a stacking context of its
 *   own, so nothing in it is drawn over the page around it. Its position is
 *   at no weight (`:where()`), so a Position an author sets still wins.
 * - The link itself is laid over the whole container, out of the flow, so
 *   a flex row or a grid lays the container's blocks out as it did. It is
 *   drawn over the words and pictures inside (a click there follows it) and
 *   under every control, which is lifted above it at no weight. A block in
 *   between with an effect that makes a stacking context of its own (an
 *   opacity, a transform) is drawn over it too: its own controls still
 *   work, and only its area stops following the link.
 * - Its focus ring is its own outline, inset so a card that clips its
 *   corners still shows it, and rounded as the container is.
 * - Its name is drawn for screen readers only, in the usual way.
 * - The block after it starts as the container's first block does: the
 *   space a container puts between its blocks (a top margin on each after
 *   the first) is not put before it. Weighed just above that rule's, so a
 *   margin the author gives the block still wins.
 */
export const STRETCHED_LINK_CSS: string = [
  `:where(${LINKED}){position:relative}`,
  `${LINKED}{isolation:isolate}`,
  `${LINK}{position:absolute;inset:0;z-index:0;border-radius:inherit}`,
  `:where(${LINKED} :is(${CONTROLS}):not(${LINK})){position:relative;z-index:1}`,
  `${LINK}:focus-visible{outline:2px solid currentColor;outline-offset:-2px}`,
  `${LINK}>span{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}`,
  `.nx-pb-page :where(${LINKED})>a:where(${LINK})+*{margin-block-start:0}`,
].join("");

const HEADING_BLOCK = "core/heading";

/**
 * How a heading inside a Collection list's entry reads its words: its
 * list-item bindings filled as the list draws it (`fillItemBindings`, the
 * pass `BlockBoundary` renders it through), since the container is drawn
 * before them. Absent outside a list, where the page's own bindings are
 * already filled.
 */
export type HeadingFill = (node: BlockNode) => BlockNode["props"];

/** The fill a container drawn in `ctx` reads its headings through. */
export function headingFillOf(ctx: PageContext): HeadingFill | undefined {
  const run = ctx.itemBindingRun;
  if (run === undefined || ctx.item === undefined) return undefined;
  return node => fillItemBindings(node, ctx, run).props;
}

/**
 * The words of the first heading inside `node`, depth first in page order,
 * as one line; `undefined` where none holds words. The same order the
 * editor's empty "Screen reader label" shows, so the name an author is told
 * is the one the page gives.
 */
function firstHeadingWords(
  node: BlockNode,
  fill: HeadingFill | undefined
): string | undefined {
  let found: string | undefined;
  walkNodes(Object.values(node.slots ?? {}).flat(), child => {
    if (found !== undefined || child.type !== HEADING_BLOCK) return;
    const words = asOneLine(text((fill?.(child) ?? child.props).text));
    if (words !== "") found = words;
  });
  return found;
}

/**
 * What names a container's link from what the author wrote: its "Screen
 * reader label" where set, else the first heading inside it; `undefined`
 * where neither does, and the link would be named by its entry's title or
 * its address. Page checks and the editor's Link section ask this too, so
 * the container they call unnamed is the one the page names by its address.
 *
 * @param fill - how a heading inside a Collection list's entry reads its
 *   words (`headingFillOf`); absent, as stored.
 * @experimental Settles with linked containers.
 */
export function writtenLinkName(
  node: BlockNode,
  label: unknown,
  fill?: HeadingFill
): string | undefined {
  const own = asOneLine(text(label));
  return own !== "" ? own : firstHeadingWords(node, fill);
}

/** What names a container's link, in the order they are asked. */
export interface StretchedLinkNaming {
  /** The container, for the headings inside it. */
  readonly node: BlockNode;
  /** How a heading inside a list's entry reads its words, where it does. */
  readonly fill?: HeadingFill;
  /** Its "Screen reader label", as stored. */
  readonly label: unknown;
  /** The linked entry's title, where one was read. */
  readonly title: string | undefined;
  /** The address the link goes to, as drawn. */
  readonly address: string;
}

/**
 * The name a screen reader reads for a container's link: its "Screen reader
 * label" where set, else the first heading inside it, else the linked
 * entry's title, else the address itself. The editor shows the same name in
 * the empty label field.
 *
 * @experimental Settles with linked containers.
 */
export function stretchedLinkName(naming: StretchedLinkNaming): string {
  const written = writtenLinkName(naming.node, naming.label, naming.fill);
  if (written !== undefined) return written;
  const title = asOneLine(naming.title ?? "");
  return title !== "" ? title : naming.address;
}
