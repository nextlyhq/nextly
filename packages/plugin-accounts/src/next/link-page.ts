import type { Metadata } from "next";

import {
  LINK_PAGE_REFERRER,
  LINK_PAGES,
  linkCookieName,
  type LinkPage,
} from "../http/link-arrival";
import { resolveAccountsSettings, type AccountsOptions } from "../settings";

import { requestCookies } from "./request";

/**
 * The metadata for a page a link from an email lands on, with the same rule
 * as `linkPageHeaders`: `export const metadata = linkPageMetadata` on each
 * such page. The tag alone makes the form work, but the page's first loads
 * can still carry its full address, token included, to the site's own
 * server: set the header as well.
 *
 * @experimental
 */
export const linkPageMetadata: {
  readonly referrer: "strict-origin";
} = {
  referrer: LINK_PAGE_REFERRER,
} as const satisfies Metadata;

/**
 * The `Referrer-Policy: strict-origin` header for every page a link from an
 * email lands on, at the paths the plugin's options give them, for
 * `headers()` in `next.config`: `async headers() { return
 * linkPageHeaders(accountsOptions); }`, with the options the site passes to
 * `accounts()`. The header is what keeps the token in the page's address out
 * of what the page loads, from the site itself or another. A site whose
 * Proxy hands requests to Nextly gets the same header from the plugin's
 * handler, with the token taken out of the address too.
 *
 * @experimental
 * @throws `ACCOUNTS_INVALID_OPTIONS` for an option outside its bounds
 */
export function linkPageHeaders(options: AccountsOptions): Array<{
  source: string;
  headers: Array<{ key: string; value: string }>;
}> {
  const { pages } = resolveAccountsSettings(options);

  return LINK_PAGES.map(page => ({
    source: pages[page],
    headers: [{ key: "Referrer-Policy", value: LINK_PAGE_REFERRER }],
  }));
}

/**
 * What a link page shows when it has no token: the browser refused the
 * cookie the Proxy moved the token into, or the page was opened without a
 * link.
 */
const LINK_NOT_KEPT =
  "Your browser didn't keep this link. Allow cookies for this site, or open the link from your email again.";

/**
 * A link page's token, for its form to send in a hidden `token` field, or
 * the sentence to show in place of the form when there is none. The token
 * is empty when the page's cookie holds it: the action reads it from there,
 * so the page never holds it.
 *
 * @experimental
 */
export type LinkPageToken =
  | { readonly token: string }
  | { readonly token: null; readonly message: string };

/**
 * What a link page's form sends as its `token`, read in the page's server
 * component. On a site with `linkTokens: "cookie"`, where the site's Proxy
 * moved the token into the page's cookie on arrival, the empty string: the
 * action reads the cookie, and the page, its HTML and its scripts never
 * hold the token. Otherwise (the default, or a site without the Proxy),
 * the token in the page's address (`query`, the page's awaited
 * `searchParams`). With neither, `message` says what the visitor can do.
 *
 * @experimental
 * @throws `ACCOUNTS_INVALID_OPTIONS` for an option outside its bounds
 */
export async function linkPageToken(
  options: AccountsOptions,
  page: LinkPage,
  query: Readonly<Record<string, string | readonly string[] | undefined>>
): Promise<LinkPageToken> {
  const settings = resolveAccountsSettings(options);
  if (settings.linkTokens === "cookie") {
    const kept = (await requestCookies()).get(linkCookieName(settings, page));
    if (kept !== undefined && kept.value !== "") return { token: "" };
  }

  const sent = query.token;
  const inAddress = typeof sent === "string" ? sent : sent?.[0];
  if (inAddress !== undefined && inAddress !== "") return { token: inAddress };

  return { token: null, message: LINK_NOT_KEPT };
}
