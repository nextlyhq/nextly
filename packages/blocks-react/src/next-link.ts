/**
 * The link component the `/next` routes hand the blocks when a site turns on
 * `links: "soft"`: `next/link`, so following a link to another page of the
 * site moves without a full reload (`link-element` decides which links are
 * such pages; every other link stays a plain `<a>`).
 *
 * In the `/next` entry alone: the package root never imports `next/*`.
 *
 * @module next-link
 */
import Link from "next/link";
import { createElement, type ReactNode } from "react";

import type { LinkComponent, LinkComponentProps } from "./link-element";

/**
 * How a soft link prefetches the page it leads to: `"auto"`, Next.js's
 * default (with Cache Components and Partial Prefetching, the route's App
 * Shell, one per route however many links lead into it), or `false`, none.
 *
 * @experimental
 */
export type LinkPrefetch = "auto" | false;

/** The link components already made, one per prefetch choice. */
const made = new Map<LinkPrefetch, LinkComponent>();

/** `next/link`, prefetching as `prefetch` says. */
export function nextLinkFor(prefetch: LinkPrefetch): LinkComponent {
  let link = made.get(prefetch);
  if (link === undefined) {
    link = function NextlyLink(props: LinkComponentProps): ReactNode {
      return createElement(Link, { ...props, prefetch });
    };
    made.set(prefetch, link);
  }
  return link;
}
