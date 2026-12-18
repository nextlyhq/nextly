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
import {
  asOneLine,
  oneParagraphLines,
  COLLECTION_LIST_TYPE,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

import type { PageContext } from "../context";
import { conditionAllows } from "../visibility";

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
 *   a flex row or a grid lays the container's blocks out as it did.
 * - A press goes through the container's blocks to the link, whatever is
 *   drawn over it: a block with a Position, an overlap order, an opacity or
 *   a transform is, and no order given to the link could pass them all and
 *   still leave a button inside one above it. Said once, on the container's
 *   own blocks, since what is inside them inherits it.
 * - Every control takes its presses back, for itself and all it holds, and
 *   is lifted above the link. So does a popover or a dialog (an enlarged
 *   picture, a menu's panel), which is drawn over the whole page wherever it
 *   is written; that one is not lifted, as it keeps a Position of its own.
 *   All at no weight, so a block's own rule for either still wins.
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
  `:where(${LINKED}>:not(${LINK})){pointer-events:none}`,
  `:where(${LINKED} :is(${CONTROLS}):not(${LINK})){position:relative;z-index:1;pointer-events:auto}`,
  `:where(${LINKED} :is([popover],dialog)){pointer-events:auto}`,
  `${LINK}:focus-visible{outline:2px solid currentColor;outline-offset:-2px}`,
  `${LINK}>span{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}`,
  `.nx-pb-page :where(${LINKED})>a:where(${LINK})+*{margin-block-start:0}`,
].join("");

const HEADING_BLOCK = "core/heading";

/**
 * How the blocks inside a container are read for its link's name inside a
 * Collection list's entry, where the container is drawn before them: a
 * heading's words with its list-item bindings filled (`fillItemBindings`,
 * the pass `BlockBoundary` draws it through), and whether a block's
 * conditions show it for this entry (`conditionAllows`, the gate the list
 * draws by), so a heading the entry hides names nothing. Outside a list the
 * page's bindings are already filled and its hidden blocks already gone.
 */
export interface HeadingReading {
  /** Its props as drawn, or `undefined` where its words can't be known. */
  readonly fill: (node: BlockNode) => BlockNode["props"] | undefined;
  readonly shown: (node: BlockNode) => boolean;
}

/** Whether a block's words are filled by the list entry it is drawn for. */
function filledByEntry(node: BlockNode): boolean {
  const binding = node.bindings?.text as { source?: unknown } | undefined;
  return binding?.source === "item";
}

/** How a container drawn in `ctx` reads the blocks inside it. */
export function headingReadingOf(ctx: PageContext): HeadingReading | undefined {
  const run = ctx.itemBindingRun;
  if (ctx.item === undefined) return undefined;
  const held = ctx.heldConditions;
  return {
    // With no pass to fill them (a render the route did not prepare), words
    // the entry fills are not known here: such a heading names nothing,
    // rather than by the template's words the visitor never sees.
    fill: node => {
      if (run !== undefined) return fillItemBindings(node, ctx, run).props;
      return filledByEntry(node) ? undefined : node.props;
    },
    shown: node =>
      conditionAllows(node, ctx, held === undefined ? {} : { held }),
  };
}

/**
 * The words of the first heading among `nodes` and inside them, depth first
 * in page order, as one line; `undefined` where none holds words. A block
 * the reading does not show is passed over with everything inside it, and so
 * is a Collection list, which draws per entry what it holds. The
 * same order the editor's empty "Screen reader label" shows, so the name an
 * author is told is the one the page gives.
 */
function firstHeadingWords(
  nodes: readonly BlockNode[],
  reading: HeadingReading | undefined
): string | undefined {
  for (const node of nodes) {
    const words = headingWordsIn(node, reading);
    if (words !== undefined) return words;
  }
  return undefined;
}

/** The first heading's words in `node`, itself included. */
function headingWordsIn(
  node: BlockNode,
  reading: HeadingReading | undefined
): string | undefined {
  if (reading !== undefined && !reading.shown(node)) return undefined;
  // A Collection list draws its blocks per entry, or its empty state, as its
  // data decides, never as stored: what it holds names nothing here.
  if (node.type === COLLECTION_LIST_TYPE) return undefined;
  if (node.type === HEADING_BLOCK) {
    const props = reading === undefined ? node.props : reading.fill(node);
    const words = asOneLine(oneParagraphLines(props?.text));
    if (words !== "") return words;
  }
  return firstHeadingWords(Object.values(node.slots ?? {}).flat(), reading);
}

/**
 * What names a container's link from what the author wrote: its "Screen
 * reader label" where set, else the first heading inside it; `undefined`
 * where neither does, and the link would be named by its entry's title or
 * its address. Page checks and the editor's Link section ask this too, so
 * the container they call unnamed is the one the page names by its address.
 *
 * @param reading - how the blocks inside a Collection list's entry are read
 *   (`headingReadingOf`); absent, as stored.
 * @experimental Settles with linked containers.
 */
export function writtenLinkName(
  node: BlockNode,
  label: unknown,
  reading?: HeadingReading
): string | undefined {
  const own = asOneLine(text(label));
  if (own !== "") return own;
  return firstHeadingWords(Object.values(node.slots ?? {}).flat(), reading);
}

/** What names a container's link, in the order they are asked. */
export interface StretchedLinkNaming {
  /** The container, for the headings inside it. */
  readonly node: BlockNode;
  /** How the blocks inside a list's entry are read, where it is in one. */
  readonly reading?: HeadingReading;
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
  const written = writtenLinkName(naming.node, naming.label, naming.reading);
  if (written !== undefined) return written;
  const title = asOneLine(naming.title ?? "");
  return title !== "" ? title : naming.address;
}
