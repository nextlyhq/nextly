/**
 * The route segment config the playground's public catch-all pages export:
 * `instant = false` with Cache Components on, which a site writes in its page
 * file as `export const instant = false;`.
 *
 * A public route renders its page with no boundary above it, so a page's
 * content is in the first HTML and a missing address can answer a real 404.
 * The page waits for its address, so the route's shell, which Next.js sends
 * for an address the build didn't list, is empty. Next.js accepts an empty
 * shell while `next build` makes it, but draws it again on a visit after a
 * write expires something it read (the root layout's site code, on a
 * database seeded after the build), and refuses it there, answering 500,
 * unless the route says it may wait: `instant = false`. It changes neither
 * how the page renders nor what is kept.
 *
 * Next.js refuses an `instant` export with Cache Components off, which the
 * browser suite's other leg builds (`NEXTLY_PLAYGROUND_CACHE_COMPONENTS=0`),
 * so the playground's pages export what this gives rather than the literal:
 * nothing with it off. Read from the value Next.js inlines into code it
 * bundles, so it follows the build.
 *
 * @module lib/public-page-segment
 */
import { cacheComponentsEnabled } from "nextly/runtime";

/** What a public catch-all page exports beside its route. */
export interface PublicPageSegment {
  /** False: the route may wait for its page, so its shell may be empty. */
  readonly instant?: false;
}

/** The segment config for `cacheComponents`, as Next.js inlines it. */
export function publicPageSegment(cacheComponents: unknown): PublicPageSegment {
  return cacheComponentsEnabled(cacheComponents) ? { instant: false } : {};
}
