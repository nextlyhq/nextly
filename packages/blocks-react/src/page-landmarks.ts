/**
 * The page's main landmark and the skip link to it, for the published route
 * and the site frame alike.
 *
 * With `main` on, the content a visitor came for is drawn inside one
 * `<main id="main-content" tabindex="-1">`, and a skip link to it is the first
 * thing a keyboard reaches, before the header's links. The tab index lets the
 * link move focus there, not only scroll. A page whose own blocks draw a
 * `main` (a Section or Container set to `as: "main"`) gets no second one: two
 * main landmarks on one page tell a screen reader two different things are
 * the page. With `main` off, both are left to the site's own layout.
 *
 * @module page-landmarks
 */
import {
  COLLECTION_LIST_TYPE,
  componentIdsIn,
  renderedDomId,
  walkNodes,
  type BlockDocument,
  type BlockNode,
  type DefinitionsById,
} from "@nextlyhq/blocks-engine";
import { createElement, Fragment, type ReactElement } from "react";

import type { PreparedDocument } from "./prepare-document";

/** The id the skip link points at, on the `<main>` it draws. */
const MAIN_CONTENT_ID = "main-content";

/** The skip link's words where the site gives none. */
const DEFAULT_SKIP_LINK_LABEL = "Skip to content";

/**
 * The skip link's words: one string, or one per language with the page's
 * language looked up first and English, then the first given, after it.
 *
 * @experimental
 */
export type SkipLinkLabel = string | Readonly<Record<string, string>>;

/** The words for `locale` from `label`, as {@link SkipLinkLabel} says. */
export function skipLinkWords(
  label: SkipLinkLabel | undefined,
  locale: string | undefined
): string {
  if (label === undefined) return DEFAULT_SKIP_LINK_LABEL;
  if (typeof label === "string") return label;
  const own = locale === undefined ? undefined : label[locale];
  // A region tag (`de-AT`) falls back to its language (`de`).
  const language = locale?.split("-")[0];
  return (
    own ??
    (language === undefined ? undefined : label[language]) ??
    label.en ??
    Object.values(label)[0] ??
    DEFAULT_SKIP_LINK_LABEL
  );
}

/**
 * Whether a drawn document holds a `main` of its own: a block anywhere in it
 * whose `as` is `"main"`, as the Section and Container blocks offer. Asked of
 * the composed tree where there is one; else of the stored nodes and the
 * component definitions they place (and those place, in turn), so a `main`
 * inside a placed component is found either way, and one in a definition the
 * page never places is not.
 */
export function holdsOwnMain(
  document: BlockDocument,
  prepared: PreparedDocument | null | undefined,
  definitions?: DefinitionsById
): boolean {
  return ownMainOf(document, prepared, definitions) !== undefined;
}

/**
 * The id the skip link targets on a page whose own blocks draw its `main`
 * ({@link holdsOwnMain}), or `undefined` where they draw none: the id an
 * author gave that block, which is the one it renders with, else
 * {@link MAIN_CONTENT_ID}, which the block then takes.
 */
export function ownMainTarget(
  document: BlockDocument,
  prepared: PreparedDocument | null | undefined,
  definitions?: DefinitionsById
): string | undefined {
  const main = ownMainOf(document, prepared, definitions);
  if (main === undefined) return undefined;
  return renderedDomId(main) ?? MAIN_CONTENT_ID;
}

/** The first block the page draws whose `as` is `"main"`, if any. */
function ownMainOf(
  document: BlockDocument,
  prepared: PreparedDocument | null | undefined,
  definitions: DefinitionsById | undefined
): BlockNode | undefined {
  const trees =
    prepared != null
      ? [prepared.presented.nodes]
      : placedTrees(document.nodes, definitions);
  let found: BlockNode | undefined;
  // A collection loop draws its item template once per entry and its empty
  // slot only with none, so a `main` inside one is not sure to be drawn
  // exactly once: it is never the page's own.
  const inLoop = new Set<BlockNode>();
  for (const nodes of trees) {
    walkNodes(nodes, (node, parent) => {
      if (
        parent !== undefined &&
        (parent.type === COLLECTION_LIST_TYPE || inLoop.has(parent))
      ) {
        inLoop.add(node);
        return;
      }
      if (found === undefined && node.props.as === "main") found = node;
    });
  }
  return found;
}

/**
 * The stored nodes, and the nodes of each definition they place, followed
 * through definitions that place others, each once.
 */
function placedTrees(
  nodes: BlockNode[],
  definitions: DefinitionsById | undefined
): BlockNode[][] {
  const trees = [nodes];
  const seen = new Set<string>();
  for (let index = 0; index < trees.length; index += 1) {
    for (const id of componentIdsIn(trees[index] ?? [])) {
      const definition = definitions?.get(id);
      if (seen.has(id) || definition === undefined) continue;
      seen.add(id);
      trees.push(definition.nodes);
    }
  }
  return trees;
}

/**
 * The skip link's rule: out of sight until it has focus, then drawn at the
 * top left above everything, so a sighted keyboard user sees where it goes.
 * Hoisted and deduped to one copy per page, as the sticky header's is.
 */
const SKIP_LINK_CSS = [
  // Out of sight, still read and reachable: the standard visually hidden
  // rule, which no positioned wrapper or clipped parent can show by mistake.
  ".nx-skip-link:not(:focus):not(:focus-visible){position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}",
  // Focused, drawn at the top left above everything, so a sighted keyboard
  // user sees where it goes.
  ".nx-skip-link:focus,.nx-skip-link:focus-visible{position:fixed;left:0.5rem;top:0.5rem;z-index:2147483647;padding:0.5rem 1rem;background:Canvas;color:LinkText}",
].join("");

/** The skip link to `target`, first of what the page draws. */
function skipLink(words: string, target: string): ReactElement {
  return createElement(
    Fragment,
    { key: "skip-link" },
    createElement(
      "style",
      { href: "nx-skip-link", precedence: "default" },
      SKIP_LINK_CSS
    ),
    createElement("a", { className: "nx-skip-link", href: `#${target}` }, words)
  );
}

/** How the content is drawn: inside the main landmark with its skip link, or as it is. */
export interface MainLandmark {
  /** The words the skip link says. */
  readonly skipLinkWords: string;
  /**
   * Where the page's own blocks draw its `main`, that main's id
   * ({@link ownMainTarget}): the skip link points at it, and no second
   * `<main>` is drawn around the content.
   */
  readonly ownMainId?: string;
}

/**
 * `parts`, the page's header, content and footer in drawing order, with the
 * content (at `contentIndex`) inside the main landmark and the skip link put
 * first, where `main` is given. Without it, `parts` as they are.
 */
export function withMainLandmark(
  parts: readonly ReactElement[],
  contentIndex: number,
  main: MainLandmark | undefined
): ReactElement[] {
  if (main === undefined) return [...parts];
  if (main.ownMainId !== undefined) {
    return [skipLink(main.skipLinkWords, main.ownMainId), ...parts];
  }
  return [
    skipLink(main.skipLinkWords, MAIN_CONTENT_ID),
    ...parts.map((part, index) =>
      index === contentIndex
        ? createElement(
            "main",
            { key: "main", id: MAIN_CONTENT_ID, tabIndex: -1 },
            part
          )
        : part
    ),
  ];
}
