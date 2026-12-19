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
import type {
  BlockNode,
  NamedClass,
  NodeStyles,
} from "@nextlyhq/blocks-engine";

/** The class a block that scrolls wears beside its own. */
export const SCROLLS_CLASS = "nx-pb-scrolls";

/**
 * Whether these styles let a visitor scroll what wears them, on either axis
 * and at any device, in its Normal state. Read of a stored value as the
 * compiler reads a keyword: in any case, trimmed.
 *
 * @experimental Settles with linked containers.
 */
export function stylesScroll(styles: NodeStyles | undefined): boolean {
  return Object.values(styles?.base ?? {}).some(
    values =>
      typeof values?.overflow === "string" &&
      values.overflow
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .some(axis => axis === "auto" || axis === "scroll")
  );
}

/** The shared styles that make what wears them scroll, by id. */
function scrollingStyles(shared: unknown): ReadonlySet<string> {
  // Stored JSON, so what is no list names nothing.
  const library = Array.isArray(shared) ? (shared as NamedClass[]) : [];
  return new Set(
    library.flatMap(entry => (stylesScroll(entry?.styles) ? [entry.id] : []))
  );
}

/** Whether a block scrolls, by its own styles or by a shared style it wears. */
function blockScrolls(node: BlockNode, shared: ReadonlySet<string>): boolean {
  if (stylesScroll(node.styles)) return true;
  return Array.isArray(node.classes) && node.classes.some(id => shared.has(id));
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
  const shared = scrollingStyles(site?.namedClasses);
  const marked: Record<string, string> = {};
  for (const node of everyBlock(nodes)) {
    if (!blockScrolls(node, shared)) continue;
    const own = classes[node.id];
    marked[node.id] =
      own === undefined ? SCROLLS_CLASS : `${own} ${SCROLLS_CLASS}`;
  }
  return Object.keys(marked).length === 0 ? classes : { ...classes, ...marked };
}
