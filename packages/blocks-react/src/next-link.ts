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

// The package's own client entry, by its published name, so the bundle keeps
// it a module of its own whose `"use client"` a host's bundler honors.
import { IntentLink } from "@nextlyhq/blocks-react/soft-link";

import type { LinkComponent, LinkComponentProps } from "./link-element";

/**
 * How a soft link prefetches the page it leads to:
 * - `"auto"`: Next.js's default (with Cache Components and Partial
 *   Prefetching, the route's App Shell, one per route however many links
 *   lead into it);
 * - `"intent"`: only once a visitor points at the link or moves focus to it
 *   (`IntentLink`);
 * - `false`: none.
 *
 * @experimental
 */
export type LinkPrefetch = "auto" | "intent" | false;

/**
 * The base path the app is served under, as Next.js builds it into the
 * app (`basePath` in `next.config`); empty where there is none. `next/link`
 * adds it to every address itself (`LinkComponent.basePath`).
 */
const BASE_PATH = process.env.__NEXT_ROUTER_BASEPATH ?? "";

/**
 * `path`, from the site's root, with the app's base path before it: for an
 * address the page draws itself, such as a stylesheet's, which Next.js does
 * not prefix as it does a `next/link`'s.
 */
export function withBasePath(path: string): string {
  return path.startsWith("/") ? `${BASE_PATH}${path}` : path;
}

/** The link components already made, one per prefetch choice. */
const made = new Map<LinkPrefetch, LinkComponent>();

/** `next/link`, prefetching as `prefetch` says. */
export function nextLinkFor(prefetch: LinkPrefetch): LinkComponent {
  let link = made.get(prefetch);
  if (link === undefined) {
    const draw =
      prefetch === "intent"
        ? function NextlyIntentLink(props: LinkComponentProps): ReactNode {
            return createElement(IntentLink, props);
          }
        : function NextlyLink(props: LinkComponentProps): ReactNode {
            return createElement(Link, { ...props, prefetch });
          };
    link = Object.assign(draw, { basePath: BASE_PATH });
    made.set(prefetch, link);
  }
  return link;
}
