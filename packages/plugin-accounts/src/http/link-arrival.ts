/**
 * The pages a link from an email lands on, and what the site's Proxy does
 * when a visitor arrives at one: the link's token moves out of the page's
 * address into a short-lived cookie of that page's own, and the visitor is
 * sent on to the address without it. The page, its scripts and everything
 * it loads then never see the token in an address; only the one request
 * that opened the link carried it. Nothing is spent or looked up on
 * arrival, so a mail scanner that opens the link spends nothing either.
 * Only on a site that asked for it with `linkTokens: "cookie"`: by default
 * the token stays in the address, where a site's own pages read it.
 *
 * Imports nothing from Next.js: the plugin's root entry contributes the
 * handler, and the Next.js entry reads the same names and paths.
 *
 * @module http/link-arrival
 */
import type { PluginProxyHandler, ProxyAnswer } from "@nextlyhq/plugin-sdk";

import type { AccountsSettings } from "../settings";

import { isHttps, serializeCookie, siteCookieName } from "./cookies";
import type { CookieWrite } from "./cookies";

/**
 * One of the pages a link from an email lands on, each carrying the link's
 * token in its address until the Proxy, or the visitor's confirmation,
 * takes it out. Picked from the site's pages, so each is one of them.
 */
export type LinkPage = keyof Pick<
  AccountsSettings["pages"],
  | "verify"
  | "notMe"
  | "reset"
  | "confirmAddress"
  | "cancelAddressChange"
  | "acceptInvitation"
>;

/**
 * What such a page tells any site it asks for something, its own included:
 * the site's address only, never the page's, which may carry the token.
 *
 * Not `no-referrer`: under it a browser posts a form with `Origin: null`
 * until the page's JavaScript runs, and Next.js refuses that server action,
 * so the visitor's press fails. Not `same-origin` either: it would send the
 * whole address, token included, with every request to the site itself, and
 * so into the site's own logs.
 */
export const LINK_PAGE_REFERRER = "strict-origin";

/**
 * How long the cookie keeps a link's token: long enough to read the page
 * and confirm, short enough that a shared computer holds it briefly. The
 * link itself works far longer, so a visitor who waits opens it again.
 */
const LINK_TOKEN_KEPT_SECONDS = 600;

/**
 * Each link page's cookie name, before the site's prefix: one per page, so
 * two different kinds of link opened together never replace or clear each
 * other's. A second link of the same kind replaces the first's: the later
 * link wins.
 */
const LINK_COOKIE_BASES: Readonly<Record<LinkPage, string>> = {
  verify: "nx-account-link-verify",
  notMe: "nx-account-link-not-me",
  reset: "nx-account-link-reset",
  confirmAddress: "nx-account-link-address",
  cancelAddressChange: "nx-account-link-address-cancel",
  acceptInvitation: "nx-account-link-invitation",
};

/**
 * Every link page, in one order, read from the cookie names above: the
 * record's type holds every page, so the list can miss none.
 */
export const LINK_PAGES: readonly LinkPage[] =
  Object.keys(LINK_COOKIE_BASES).filter(isLinkPage);

function isLinkPage(name: string): name is LinkPage {
  return Object.hasOwn(LINK_COOKIE_BASES, name);
}

/** The name of the cookie that keeps a link page's token on this site. */
export function linkCookieName(
  settings: Pick<AccountsSettings, "origin">,
  page: LinkPage
): string {
  return siteCookieName(settings, LINK_COOKIE_BASES[page]);
}

/**
 * The cookie that keeps a link page's token: HTTP-only, so no script on
 * the page reads it, `SameSite=Lax`, so it arrives with the redirect from a
 * link opened in a mail app (`Strict` would not), and `Secure` whenever the
 * site or the request is on HTTPS.
 */
function linkCookieWrite(
  settings: Pick<AccountsSettings, "origin">,
  page: LinkPage,
  token: string,
  overHttps: boolean
): CookieWrite {
  return {
    name: linkCookieName(settings, page),
    value: token,
    options: {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: isHttps(settings) || overHttps,
      maxAge: token === "" ? 0 : LINK_TOKEN_KEPT_SECONDS,
    },
  };
}

/**
 * The write that removes a link page's cookie once its confirmation went
 * through: the same name and the same `Secure` as the arrival set it, by
 * the same rule, so a browser matches and drops it.
 */
export function linkCookieClear(
  settings: Pick<AccountsSettings, "origin">,
  page: LinkPage,
  overHttps: boolean
): CookieWrite {
  return linkCookieWrite(settings, page, "", overHttps);
}

/**
 * Whether a request came over HTTPS, as Next.js reads it: the protocol of
 * the address it hands the Proxy, which it takes from the socket or a
 * balancer's `X-Forwarded-Proto`, and the `X-Forwarded-Proto` it sets on
 * the request a page or an action reads. The one rule both the arrival's
 * cookie and its clear are marked `Secure` by.
 */
export function cameOverHttps(headers: Headers, address?: URL): boolean {
  return (
    address?.protocol === "https:" ||
    (headers.get("x-forwarded-proto") ?? "").includes("https")
  );
}

/**
 * The Proxy's answer to `request`. A GET (or HEAD) to a link page whose
 * address carries a token: a `303` to the same address without it, every
 * other part of the query kept, and the token in that page's cookie. The
 * page itself, once the token is out of its address: the referrer rule.
 * Any other request: nothing.
 *
 * Pages are matched at the paths the links are built on, as the site's
 * options give them, so a site with a base path names it in those paths and
 * the request's own path, which holds it too, is compared with them.
 */
export function linkArrival(
  settings: Pick<AccountsSettings, "origin" | "pages" | "linkTokens">,
  request: Request
): ProxyAnswer | undefined {
  // A site that keeps the token in the address, as by default, has pages
  // that read it there: nothing is answered, as before the option.
  if (settings.linkTokens !== "cookie") return undefined;
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  const address = new URL(request.url);
  const page = LINK_PAGES.find(
    candidate => settings.pages[candidate] === address.pathname
  );
  if (page === undefined) return undefined;

  const headers = { "Referrer-Policy": LINK_PAGE_REFERRER };
  const token = address.searchParams.get("token") ?? "";
  if (token === "") return { headers };

  address.searchParams.delete("token");
  const response = new Response(null, {
    status: 303,
    headers: {
      // The same page on the site's configured origin, where the email's
      // link took the visitor and so where the cookie is set. Whole, since
      // Next.js's Proxy reads a redirect's Location as a URL and fails the
      // request on a bare path. Never the request's own host: behind a load
      // balancer Next.js hands the Proxy the server's own address
      // (`localhost:3000`), and a forwarded host is the visitor's to send.
      location: `${new URL(settings.origin).origin}${address.pathname}${address.search}`,
      // The answer sets a cookie bound to this visitor and holding the
      // token: no shared cache may keep it, nor replay it to another host.
      "cache-control": "private, no-store",
      // `Secure` on an HTTPS origin, or when the request came over HTTPS.
      "set-cookie": serializeCookie(
        linkCookieWrite(
          settings,
          page,
          token,
          cameOverHttps(request.headers, address)
        )
      ),
    },
  });

  return { response, headers };
}

/**
 * The plugin's Proxy handler for link pages. It answers from the settings
 * and the request alone, so it answers from a server's first request on,
 * before Nextly has started as after.
 */
export function linkArrivalHandler(
  settings: Pick<AccountsSettings, "origin" | "pages" | "linkTokens">
): PluginProxyHandler {
  return {
    name: "link-arrival",
    answerBeforeStart: request => linkArrival(settings, request),
    handle: request => linkArrival(settings, request),
  };
}
