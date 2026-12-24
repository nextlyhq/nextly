"use client";

/**
 * `@nextlyhq/blocks-react/soft-link` — the soft link that prefetches on
 * intent: `next/link` with its own prefetch off, asking the router to
 * prefetch the page whenever a visitor points at the link or moves focus to
 * it. Next.js's `prefetch={false}` turns off its hover prefetch too, so the
 * intent is asked for here. The router keeps what it fetched and fetches
 * again only once that has gone stale, so asking on every intent costs
 * nothing, and a link that stays on screen (a header's) is fresh when used.
 *
 * Its own entry, and a client one: it reads the router, which lives in the
 * browser, and the `/next` routes hand it to the blocks by its published
 * name so a host's bundler honors its directive.
 *
 * @module soft-link
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createElement,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
} from "react";

import type { LinkComponentProps } from "./link-element";

/**
 * A link to another page of the site that prefetches it whenever a visitor
 * points at it or moves focus to it.
 *
 * @experimental
 */
export function IntentLink(props: LinkComponentProps): ReactElement {
  const router = useRouter();
  const prefetch = (): void => {
    router.prefetch(props.href);
  };
  return createElement(Link, {
    ...props,
    prefetch: false,
    onPointerEnter: (event: PointerEvent<HTMLAnchorElement>) => {
      props.onPointerEnter?.(event);
      prefetch();
    },
    onFocus: (event: FocusEvent<HTMLAnchorElement>) => {
      props.onFocus?.(event);
      prefetch();
    },
  });
}
