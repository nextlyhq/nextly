/**
 * A linked Box, Card or Column as a stretched link: the container keeps its
 * own tag, and one real link, first inside it, is stretched over the whole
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
import { asOneLine, type BlockNode } from "@nextlyhq/blocks-engine";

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
 * stretched area so it keeps its own destination: links and buttons (an
 * enlarging picture is a button), form controls, a disclosure's summary,
 * frames and players, anything made focusable, and an inner linked
 * container, whose own stretched link then covers only it.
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
 * - The container is the box the link's area fills. `:where()` keeps that at
 *   no weight, so a Position an author sets on the block still wins.
 * - The link itself stays in the flow (`static`), so its area is measured
 *   from the container, whatever a site's own CSS says of links.
 * - Its area is a pseudo-element covering the container, under every
 *   control inside it. The controls are lifted at no weight too.
 * - Its focus ring is drawn on that area, so it runs round the whole
 *   container, inset so a card that clips its corners still shows it. On
 *   the area rather than through `:has()`, which older browsers lack.
 * - Its name is drawn for screen readers only, in the usual way.
 */
export const STRETCHED_LINK_CSS: string = [
  `:where(${LINKED}){position:relative}`,
  `${LINK}{position:static}`,
  `${LINK}::after{content:"";position:absolute;inset:0;z-index:1}`,
  `:where(${LINKED} :is(${CONTROLS}):not(${LINK})){position:relative;z-index:2}`,
  `${LINK}:focus-visible{outline:none}`,
  `${LINK}:focus-visible::after{outline:2px solid currentColor;outline-offset:-2px}`,
  `${LINK}>span{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}`,
].join("");

const HEADING_BLOCK = "core/heading";

/**
 * Whether a heading's words are filled by the Collection list it sits in,
 * after this container is drawn: its stored words are then the template's,
 * not the entry's, so they would misname the link.
 */
function filledByList(node: BlockNode): boolean {
  const binding = node.bindings?.text as { source?: unknown } | undefined;
  return binding?.source === "item";
}

/**
 * The words of the first heading inside `node`, depth first in page order,
 * as one line; `undefined` where none holds words this container can read.
 * The same order the editor's empty "Screen reader label" shows, so the name
 * an author is told is the one the page gives.
 */
function firstHeadingWords(node: BlockNode): string | undefined {
  for (const children of Object.values(node.slots ?? {})) {
    for (const child of children) {
      if (child.type === HEADING_BLOCK && !filledByList(child)) {
        const words = asOneLine(text(child.props.text));
        if (words !== "") return words;
      }
      const inner = firstHeadingWords(child);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

/**
 * What names a container's link from what the author wrote: its "Screen
 * reader label" where set, else the first heading inside it; `undefined`
 * where neither does, and the link would be named by its entry's title or
 * its address. Page checks and the editor's Link section ask this too, so
 * the container they call unnamed is the one the page names by its address.
 *
 * @experimental Settles with linked containers.
 */
export function writtenLinkName(
  node: BlockNode,
  label: unknown
): string | undefined {
  const own = asOneLine(text(label));
  return own !== "" ? own : firstHeadingWords(node);
}

/** What names a container's link, in the order they are asked. */
export interface StretchedLinkNaming {
  /** The container, for the headings inside it. */
  readonly node: BlockNode;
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
  const written = writtenLinkName(naming.node, naming.label);
  if (written !== undefined) return written;
  const title = asOneLine(naming.title ?? "");
  return title !== "" ? title : naming.address;
}
