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
  blockDefaultsOf,
  isLook,
  orderedNamedClasses,
  overlaidStyles,
  starredLooksOf,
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

/** What a site draws its blocks by, beside each block's own styles. */
export interface ScrollingSources {
  /** The site's shared styles and block styles. */
  readonly namedClasses?: readonly NamedClass[] | null | undefined;
  /**
   * The looks a host states for the block types, instead of the blocks' own:
   * a type it leaves out then has none, as its page is compiled.
   */
  readonly blockBases?: Readonly<Record<string, NodeStyles>> | null | undefined;
  /** The blocks, for the look each type is drawn with before a site's. */
  readonly blocks: {
    get(type: string): { readonly baseStyles?: NodeStyles } | undefined;
  };
}

/**
 * How to ask whether a block scrolls on this site: by its own styles; else by
 * the shared styles and block style it wears, the last in the site's order
 * first; else by the block style its type has as the default; else by the
 * type's own look, with the site's edit of it. That is the page's cascade
 * from the top, so a value that doesn't scroll hides
 * one beneath it that does. At any device: a block that scrolls on a phone
 * alone is one that scrolls.
 *
 * The one reading of the question: the page marks its blocks by it, and the
 * editor says under a linked card's Link which one keeps its clicks.
 *
 * @experimental Settles with linked containers.
 */
export function scrollingOn({
  namedClasses,
  blockBases,
  blocks,
}: ScrollingSources): (node: BlockNode) => boolean {
  // Stored JSON, so what is no list, or no style in it, names nothing.
  const stored = Array.isArray(namedClasses) ? namedClasses : [];
  const library = orderedNamedClasses(usableNamedClasses(stored)).reverse();
  const starred = starredLooksOf(library);
  const edited = blockDefaultsOf(stored);
  const codeLook = (type: string): NodeStyles | undefined => {
    if (blockBases == null) return blocks.get(type)?.baseStyles;
    return Object.hasOwn(blockBases, type) ? blockBases[type] : undefined;
  };
  // The type's own look as the page compiles it: the site's edit laid over
  // the code's, value by value, so what the edit leaves alone still counts.
  const ownLook = (type: string): NodeStyles | undefined => {
    const base = codeLook(type);
    const edit = edited[type];
    return edit === undefined ? base : overlaidStyles(base, edit);
  };
  return node => {
    const ids = Array.isArray(node.classes) ? node.classes : [];
    const worn = library.filter(({ id }) => ids.includes(id));
    const sources = [
      node.styles,
      ...worn.map(each => each.styles),
      // Drawn for a block of the type that wears no block style of its own.
      worn.some(isLook) ? undefined : starred.get(node.type)?.styles,
      ownLook(node.type),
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
  page: { readonly nodes: readonly BlockNode[] },
  /** The site's styles as both its sheets read them, whoever stated them. */
  site: Omit<ScrollingSources, "blocks">,
  blocks: ScrollingSources["blocks"]
): Record<string, string> {
  const { namedClasses, blockBases } = site;
  const scrolls = scrollingOn({ namedClasses, blockBases, blocks });
  const marked: Record<string, string> = {};
  for (const node of everyBlock(page.nodes)) {
    if (!scrolls(node)) continue;
    const own = classes[node.id];
    marked[node.id] =
      own === undefined ? SCROLLS_CLASS : `${own} ${SCROLLS_CLASS}`;
  }
  return Object.keys(marked).length === 0 ? classes : { ...classes, ...marked };
}
