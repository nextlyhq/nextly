/**
 * One way every block draws a link: a plain `<a>`, or, where the page's
 * context carries a link component (`PageContext.link`, set by the
 * `@nextlyhq/blocks-react/next` routes when a site turns on `links: "soft"`),
 * that component for a link to another page of the same site, so following it
 * moves without a full reload.
 *
 * This module imports nothing from Next.js: the package root stays usable
 * outside it, and a context with no link component (the standalone renderer,
 * the builder's canvas, a test) draws `<a>` as it always has.
 *
 * @module link-element
 */
import {
  createElement,
  type AnchorHTMLAttributes,
  type Key,
  type ReactElement,
  type ReactNode,
} from "react";

/**
 * What a link component is handed: the attributes the `<a>` would have had.
 *
 * @experimental
 */
export type LinkComponentProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  readonly href: string;
  readonly children?: ReactNode;
};

/**
 * A component that draws a link to another page of the site, such as one
 * wrapping `next/link`. `basePath`, where the app is served under one, is
 * the prefix that component adds to every address itself: an address that
 * already carries it is handed over without it, and judged without it.
 *
 * @experimental
 */
export type LinkComponent = ((props: LinkComponentProps) => ReactNode) & {
  readonly basePath?: string;
};

/**
 * Path prefixes that name no page: the API, the admin, uploaded and served
 * media files and Next.js's own assets. A soft navigation to one would ask a
 * route handler for a page, or run it while prefetching.
 */
const NOT_PAGES = ["/api", "/admin", "/uploads", "/media", "/_next"] as const;

/**
 * Whether a link goes to another page of this site, and so may move without
 * a reload: a path from the site's root (`/about`), opened in the same tab,
 * not downloaded, and not a file (a last segment with an extension, such as
 * `/feed.xml` or a PDF) or an address under {@link NOT_PAGES}. Anything else
 * (another site, `//host`, a hash on this page, `mailto:` or `tel:`) is a
 * plain link.
 */
export function softNavigable(link: {
  readonly href?: unknown;
  readonly target?: unknown;
  readonly download?: unknown;
}): boolean {
  const { href, target, download } = link;
  if (
    typeof href !== "string" ||
    !href.startsWith("/") ||
    href.startsWith("//")
  ) {
    return false;
  }
  if (download !== undefined && download !== false) return false;
  if (target !== undefined && target !== "_self") return false;
  const path = href.split(/[?#]/, 1)[0] ?? "";
  if (
    NOT_PAGES.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
  ) {
    return false;
  }
  const last = path.split("/").pop() ?? "";
  return !/\.[A-Za-z0-9]+$/.test(last);
}

/**
 * The link a block draws: `link`'s component for a page of the site where the
 * context gives one, a plain `<a>` otherwise. `attributes` are what the `<a>`
 * would carry; `key` keeps a link in a list told apart.
 */
export function drawLink(
  link: LinkComponent | undefined,
  attributes: LinkComponentProps & { readonly key?: Key },
  children?: ReactNode
): ReactElement {
  if (link !== undefined) {
    // Judged, and handed over, as the component sees it: without the base
    // path it adds itself, so `/site/api/x` under `/site` stays a plain link
    // and `/site/about` never becomes `/site/site/about`.
    const local = {
      ...attributes,
      href: withoutBasePath(attributes.href, link.basePath),
    };
    if (softNavigable(local)) return createElement(link, local, children);
  }
  return createElement("a", attributes, children);
}

/**
 * `href` without a leading `basePath`, where it carries one; as it is
 * otherwise. `/site`, `/site/`, `/site?x` and `/site#y` under `/site` are
 * the root.
 */
function withoutBasePath(href: string, basePath: string | undefined): string {
  if (basePath === undefined || basePath === "" || basePath === "/") {
    return href;
  }
  if (href === basePath) return "/";
  const rest = href.slice(basePath.length);
  if (!href.startsWith(basePath) || !/^[/?#]/.test(rest)) return href;
  return rest.startsWith("/") ? rest : `/${rest}`;
}
