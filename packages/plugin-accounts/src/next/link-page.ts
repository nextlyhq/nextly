import type { Metadata } from "next";

import {
  resolveAccountsSettings,
  type AccountsOptions,
  type AccountsSettings,
} from "../settings";

/**
 * The pages a link from an email lands on, each carrying the link's token
 * in its address until the visitor confirms.
 */
const LINK_PAGES = [
  "verify",
  "notMe",
  "reset",
  "confirmAddress",
  "cancelAddressChange",
  "acceptInvitation",
] as const satisfies readonly (keyof AccountsSettings["pages"])[];

/**
 * What such a page tells any site it asks for something, its own included:
 * the site's address only, never the page's, which carries the token.
 *
 * Not `no-referrer`: under it a browser posts a form with `Origin: null`
 * until the page's JavaScript runs, and Next.js refuses that server action,
 * so the visitor's press fails. Not `same-origin` either: it would send the
 * whole address, token included, with every request to the site itself, and
 * so into the site's own logs.
 */
const LINK_PAGE_REFERRER = "strict-origin";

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
 * of what the page loads, from the site itself or another.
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
