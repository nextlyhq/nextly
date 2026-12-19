/**
 * The blocks of a page a visitor can scroll, marked in the class each wears.
 *
 * A linked Box, Card or Column lets presses through its blocks to its own
 * link (`blocks/stretched-link`), and one that scrolls has to keep them, or no
 * wheel or finger could scroll it. CSS cannot ask whether a block scrolls, so
 * its root says so in a class.
 *
 * Read as the page is drawn rather than written by its compile: a compiled
 * sheet is stored with its page, so a rule added to it would have every page
 * of every site compiled again. The mark itself styles nothing.
 *
 * @module scrolling-blocks
 */
import {
  BASE_BREAKPOINT,
  orderedNamedClasses,
  usableNamedClasses,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";

/** The class a block that scrolls wears beside its own. */
export const SCROLLS_CLASS = "nx-pb-scrolls";

/** A stored `overflow` that scrolls on either axis, read as a keyword is. */
function overflowScrolls(overflow: unknown): boolean {
  return (
    typeof overflow === "string" &&
    overflow
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .some(axis => axis === "auto" || axis === "scroll")
  );
}

/** What one source of styles says of scrolling, in the Normal state. */
function saysOfScrolling(
  styles: NodeStyles | undefined
): "scrolls" | "doesn't" | "nothing" {
  const devices = styles?.base ?? {};
  if (Object.values(devices).some(each => overflowScrolls(each?.overflow))) {
    return "scrolls";
  }
  // Said for every device only at the base one: a value on a phone alone
  // leaves the rest to the sources below.
  return devices[BASE_BREAKPOINT]?.overflow === undefined
    ? "nothing"
    : "doesn't";
}

/**
 * How to ask whether a block scrolls on a site with these shared styles: by
 * its own styles, else by the shared styles it wears, the last in the site's
 * order first, as the page's cascade reads them. A value that doesn't scroll
 * so hides one beneath it that does. At any device, so a block that scrolls
 * on a phone alone is one that scrolls.
 *
 * The one reading of the question: the page marks its blocks by it, and the
 * editor says under a linked card's Link which one keeps its clicks.
 *
 * @experimental Settles with linked containers.
 */
export function scrollingOn(
  shared: readonly NamedClass[] | undefined
): (node: BlockNode) => boolean {
  // Stored JSON, so what is no list, or no style in it, names nothing.
  const library = orderedNamedClasses(
    usableNamedClasses(Array.isArray(shared) ? shared : [])
  ).reverse();
  return node => {
    const worn = Array.isArray(node.classes) ? node.classes : [];
    const sources = [
      node.styles,
      ...library.filter(({ id }) => worn.includes(id)).map(each => each.styles),
    ];
    const said = sources.map(saysOfScrolling).find(each => each !== "nothing");
    return said === "scrolls";
  };
}

/**
 * Every block of a tree. A list worked through rather than a recursion, so a
 * deep page cannot exhaust the stack, and a stored slot that is no list holds
 * nothing.
 */
function* everyBlock(nodes: readonly BlockNode[]): Generator<BlockNode> {
  const left = [...nodes];
  for (let node = left.pop(); node !== undefined; node = left.pop()) {
    yield node;
    for (const held of Object.values(node.slots ?? {})) {
      if (Array.isArray(held)) left.push(...held);
    }
  }
}

/**
 * The page's generated classes with the mark on each block that scrolls. The
 * same record where none does, which is nearly every page.
 */
export function withScrollingMarked(
  classes: Record<string, string>,
  nodes: readonly BlockNode[],
  /** What the page is compiled with, for the shared styles its blocks wear. */
  site: { readonly namedClasses?: readonly NamedClass[] } | undefined
): Record<string, string> {
  const scrolls = scrollingOn(site?.namedClasses);
  const marked: Record<string, string> = {};
  for (const node of everyBlock(nodes)) {
    if (!scrolls(node)) continue;
    const own = classes[node.id];
    marked[node.id] =
      own === undefined ? SCROLLS_CLASS : `${own} ${SCROLLS_CLASS}`;
  }
  return Object.keys(marked).length === 0 ? classes : { ...classes, ...marked };
}
