/**
 * What the SEO plugin's optional connections and its admin screens agree on:
 * where their routes are, and what those routes answer. Plain data only,
 * importing nothing, so the admin's client bundle reads it without bringing
 * any server code along.
 *
 * @module connections/contract
 */

/** Where the Connections tab reads the state of every connection. */
export const CONNECTIONS_ROUTE_PATH = "/connections";

/** Where a person starts connecting Search Console. */
export const SEARCH_CONSOLE_CONNECT_PATH =
  "/connections/search-console/connect";

/** Where Google sends a person back after they approve, or refuse, access. */
export const SEARCH_CONSOLE_CALLBACK_PATH =
  "/connections/search-console/callback";

/** Where a person disconnects Search Console. */
export const SEARCH_CONSOLE_DISCONNECT_PATH =
  "/connections/search-console/disconnect";

/** Where the Connections tab reads what Search Console says about the site. */
export const SEARCH_CONSOLE_REPORT_PATH = "/connections/search-console/report";

/**
 * Where the Connections tab checks that the site serves its IndexNow key at
 * its root, making the key first where there is none yet.
 */
export const INDEXNOW_KEY_CHECK_PATH = "/connections/indexnow/key-check";

/**
 * How the last attempt to reach an optional service went. `accepted` is
 * IndexNow's 202: the notice was received, and the search engines will
 * check the site's key before they act on it.
 */
export type ConnectionResult =
  | "sent"
  | "accepted"
  | "refused-key"
  | "rate-limited"
  | "no-address"
  | "refused"
  | "failed";

/** The last attempt, as the screen shows it. */
export interface ConnectionAttempt {
  /** When, as an ISO 8601 time. */
  at: string;
  result: ConnectionResult;
  /** How many addresses it named, where it named any. */
  urls?: number;
}

/**
 * What the last check of the IndexNow key file found, read at the site's
 * production address: the file answers with the key, it does not, or the
 * site has no address to read it at. Never the key itself.
 */
export interface IndexNowKeyCheck {
  /** When, as an ISO 8601 time. */
  at: string;
  result: "answering" | "not-answering" | "no-address";
  /** The origin the file was read at, where there was one. */
  origin?: string;
}

/** How long a key check stands before the Connections tab checks again. */
export const KEY_CHECK_STANDS_MS: number = 24 * 60 * 60 * 1000;

/** Search Console, as the Connections tab shows it. Never a credential. */
export interface SearchConsoleState {
  /** Whether the site's configuration names a Google sign-in to connect with. */
  configured: boolean;
  /** The Google account and the Search Console property, once connected. */
  connected?: { email?: string; property?: string };
  /** The last attempt that failed, where the last one did. */
  failed?: ConnectionAttempt & { message: string };
}

/**
 * Whether this site sends search pings (IndexNow's notices): only a
 * production site does, and not while it is held. `local` and `staging` send
 * none, and the changes they note are dropped; a held site's wait, unsent,
 * and are told once it isn't.
 */
export type SearchPings = "sent" | "local" | "staging" | "held";

/**
 * Whether a site with `site`'s environment and held state sends search
 * pings: the one rule IndexNow's notices and the Overview both read.
 */
export function searchPingsOf(site: {
  readonly environment: "local" | "staging" | "production";
  readonly held: boolean;
}): SearchPings {
  if (site.environment !== "production") return site.environment;
  return site.held ? "held" : "sent";
}

/**
 * What the Overview says about search pings on a site that sends none, in
 * plain words; nothing where they are sent.
 */
export function searchPingsLine(pings: SearchPings): string | undefined {
  switch (pings) {
    case "sent":
      return undefined;
    case "held":
      return "This site is held, so its search pings wait until it isn't.";
    case "local":
      return "This is a local site, so no search pings are sent from it.";
    case "staging":
      return "This is a staging site, so no search pings are sent from it.";
  }
}

/** What the connections route answers. */
export interface ConnectionsBody {
  /** Whether this site sends search pings, by its environment and held state. */
  searchPings: SearchPings;
  searchConsole: SearchConsoleState;
  /**
   * IndexNow: whether the settings switch it on, its last attempt to tell
   * search engines, and the last check of its key file, where there were
   * any.
   */
  indexNow: {
    switchedOn?: boolean;
    last?: ConnectionAttempt;
    keyCheck?: IndexNowKeyCheck;
  };
}

/** What the connect route answers: where to send the person to sign in. */
export interface SearchConsoleConnectBody {
  url: string;
}

/** One page, as Search Console counts it. */
export interface SearchConsolePageRow {
  page: string;
  clicks: number;
  impressions: number;
}

/** One search, as Search Console counts it. */
export interface SearchConsoleQueryRow {
  query: string;
  clicks: number;
  impressions: number;
}

/** A page where Google chose another official address than the page names. */
export interface SearchConsoleCanonicalRow {
  page: string;
  /** The official address the page names. */
  declared?: string;
  /** The one Google chose. */
  chosen: string;
}

/** What the report route answers: the last 28 days, as Google counts them. */
export interface SearchConsoleReportBody {
  /** The first and last day counted, as `YYYY-MM-DD`. */
  from: string;
  to: string;
  clicks: number;
  pages: SearchConsolePageRow[];
  queries: SearchConsoleQueryRow[];
  /** Of the pages checked (the most clicked), those Google gave another address. */
  otherAddress: SearchConsoleCanonicalRow[];
  /** How many pages were checked for another address. */
  checked: number;
  /** When Google was read for this report, as an ISO time. */
  readAt: string;
}

/**
 * What IndexNow's last notice said, in plain words, `when` naming the time
 * where the reader shows one; nothing before the first notice. `ok` where
 * nothing needs doing.
 */
export function indexNowLine(
  last: ConnectionAttempt | undefined,
  when?: string
): { ok: boolean; text: string } | undefined {
  if (last === undefined) return undefined;
  const at = when === undefined ? "" : ` ${when}`;
  switch (last.result) {
    case "sent": {
      const pages =
        last.urls === undefined
          ? ""
          : `, about ${last.urls} ${last.urls === 1 ? "page" : "pages"}`;
      return { ok: true, text: `Last told search engines${at}${pages}.` };
    }
    case "accepted": {
      const pages =
        last.urls === undefined
          ? ""
          : `, about ${last.urls} ${last.urls === 1 ? "page" : "pages"}`;
      return {
        ok: true,
        text: `Search engines received the last notice${at}${pages}. They read the site's key before acting on it.`,
      };
    }
    case "refused-key":
      return {
        ok: false,
        text: `Search engines refused the site's IndexNow key${at}. Check that the site serves it at its own address, then save a page to try again.`,
      };
    case "rate-limited":
      return {
        ok: false,
        text: `IndexNow asked the site to slow down${at}. Pages are still found as usual; later changes are sent again.`,
      };
    case "no-address":
      return {
        ok: false,
        text: "No production address is saved, so IndexNow can't name pages. Save it on General.",
      };
    default:
      return {
        ok: false,
        text: `IndexNow could not be reached${at}. Pages are not affected; later changes are sent again.`,
      };
  }
}

/**
 * What the last key check says, in plain words, for the IndexNow row: `ok`
 * where the key file answers. Names the file's address with `[key]` for the
 * key, which the admin is never told.
 */
export function keyCheckLine(check: IndexNowKeyCheck): {
  ok: boolean;
  text: string;
} {
  switch (check.result) {
    case "answering":
      return { ok: true, text: "Key file: answering ✓" };
    case "no-address":
      return {
        ok: false,
        text: "No production address is saved, so the key file can't be checked. Save it on General, then check again.",
      };
    default:
      return {
        ok: false,
        text: `Bing can't read your key at ${check.origin ?? "the site"}/[key].txt, so it would refuse every notice. Add withNextly() to next.config, then check again.`,
      };
  }
}
