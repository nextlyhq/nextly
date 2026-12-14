/**
 * The one rule for what counts as a canonical address, read by every output
 * that names one: the page's head, the sitemap and structured data.
 *
 * A canonical is a path from the site's root, or an http(s) address. A
 * person may type one in place of the page's own address, and it is taken
 * only where it is on the site itself (one of its production addresses), or
 * where the person has said the page first appeared elsewhere: a typo must
 * never send search engines off the site.
 *
 * @module canonical
 */

import type { PluginSiteView } from "@nextlyhq/plugin-sdk";
// The one spelling of an address in a URL, through the SDK's routing entry.
import { addressSegment } from "@nextlyhq/plugin-sdk/routing";

import { originOf } from "./origin";

/**
 * `value`, trimmed, where search engines can follow it as a canonical: a
 * path from the site's root, or an http(s) address. Nothing for blank text,
 * another scheme (`mailto:`, `javascript:`) or stray text.
 */
export function usableCanonical(
  value: string | null | undefined
): string | undefined {
  const typed = value?.trim();
  if (typed === undefined || typed === "") return undefined;
  if (typed.startsWith("/")) {
    return onTheSite(typed) ? spelledPath(typed) : undefined;
  }
  return originOf(typed) === undefined ? undefined : typed;
}

/**
 * A path from the root as every address is written: each segment by core's
 * one serialiser (composed and percent-encoded), whether it was typed plainly
 * or already escaped, so a canonical names a page exactly as its links and
 * the sitemap do. A query or fragment is kept as typed. Nothing where the
 * text holds what no URL can (a lone surrogate).
 */
function spelledPath(path: string): string | undefined {
  const end = path.search(/[?#]/);
  const pathname = end === -1 ? path : path.slice(0, end);
  const rest = end === -1 ? "" : path.slice(end);
  try {
    const segments = pathname.split("/").map(segment => {
      let plain = segment;
      try {
        plain = decodeURIComponent(segment);
      } catch {
        // A stray `%` that is no escape: written as the text it is.
      }
      return addressSegment(plain);
    });
    return `${segments.join("/")}${rest}`;
  } catch {
    return undefined;
  }
}

/**
 * Whether a path from the root stays on the site as a URL reads it: a
 * backslash reads as a slash there, so `/\host` names another site and `/\`
 * no address at all.
 */
function onTheSite(path: string): boolean {
  const base = "https://site.invalid";
  try {
    return new URL(path, base).origin === base;
  } catch {
    return false;
  }
}

/**
 * A canonical a person typed for a page, where it may stand: usable, and on
 * one of `productionAddresses` unless `elsewhere` says the page first
 * appeared on another site. A path from the root is always on the site.
 */
export function typedCanonical(
  value: string | null | undefined,
  site: { productionAddresses: readonly string[]; elsewhere: boolean }
): string | undefined {
  const usable = usableCanonical(value);
  if (usable === undefined || usable.startsWith("/")) return usable;
  if (site.elsewhere) return usable;
  const origin = originOf(usable);
  const own = new Set(
    site.productionAddresses.flatMap(address => originOf(address) ?? [])
  );
  return origin !== undefined && own.has(origin) ? usable : undefined;
}

/**
 * The origins of `addresses`, in order, each once; unusable ones left out.
 * What every output reads the site's production addresses through: the
 * rules' list (`SeoRules.productionAddresses`), which already holds core's
 * where core names any ({@link siteProductionAddresses}).
 */
export function productionAddressesOf(
  addresses: readonly string[] | undefined
): string[] {
  return [
    ...new Set(
      (addresses ?? []).flatMap(address => originOf(address.trim()) ?? [])
    ),
  ];
}

/**
 * Where the site itself is served: the production addresses core names for
 * the deploy (`ctx.site.productionAddresses`, from
 * `NEXTLY_PRODUCTION_ADDRESSES`), which win, or else those the SEO settings
 * hold. The one rule the site's rules, the canonical rule and the staging
 * guard all read; the plugin never reads the variable itself.
 */
export function siteProductionAddresses(
  site: Pick<PluginSiteView, "productionAddresses">,
  fromSettings: readonly string[] | undefined
): string[] {
  const fromCore = site.productionAddresses;
  return productionAddressesOf(fromCore.length > 0 ? fromCore : fromSettings);
}
