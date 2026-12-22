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
import { walkNodes, type BlockDocument } from "@nextlyhq/blocks-engine";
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
 * whose `as` is `"main"`, as the Section and Container blocks offer.
 */
export function holdsOwnMain(
  document: BlockDocument,
  prepared: PreparedDocument | null | undefined
): boolean {
  let found = false;
  walkNodes(prepared?.presented.nodes ?? document.nodes, node => {
    if (node.props.as === "main") found = true;
  });
  return found;
}

/**
 * The skip link's rule: out of sight until it has focus, then drawn at the
 * top left above everything, so a sighted keyboard user sees where it goes.
 * Hoisted and deduped to one copy per page, as the sticky header's is.
 */
const SKIP_LINK_CSS = [
  ".nx-skip-link{position:absolute;left:0.5rem;top:0.5rem;z-index:2147483647;padding:0.5rem 1rem;background:Canvas;color:LinkText;transform:translateY(-200%)}",
  ".nx-skip-link:focus{transform:none}",
].join("");

/** The skip link, first of what the page draws. */
function skipLink(words: string): ReactElement {
  return createElement(
    Fragment,
    { key: "skip-link" },
    createElement(
      "style",
      { href: "nx-skip-link", precedence: "default" },
      SKIP_LINK_CSS
    ),
    createElement(
      "a",
      { className: "nx-skip-link", href: `#${MAIN_CONTENT_ID}` },
      words
    )
  );
}

/** How the content is drawn: inside the main landmark with its skip link, or as it is. */
export interface MainLandmark {
  /** The words the skip link says. */
  readonly skipLinkWords: string;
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
  return [
    skipLink(main.skipLinkWords),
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
