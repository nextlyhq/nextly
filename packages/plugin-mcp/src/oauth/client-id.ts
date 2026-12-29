/**
 * Reading the client ID an AI app sends: an app this site added by hand, an
 * app that publishes a client metadata document at the address the ID is, or
 * neither, refused with the reason.
 *
 * A document address follows the client ID metadata document draft, with
 * every SHOULD NOT it lists refused outright: https, on https's own port (the
 * site fetches a document from 443 and no other), a path other than `/`, no
 * fragment, user name, query, or `.` or `..` segment, and nothing a parse
 * would rewrite (`url-text.ts`). Its host must be a public name: no IP
 * address, no single-label name such as `localhost`, no trailing dot,
 * nothing under a name kept for local networks or testing (`.local`,
 * `.internal`, `.home.arpa` and the rest), and a registrable domain that can
 * be worked out (`registrable-domain.ts`). The fetcher refuses private
 * addresses whatever the name; refusing the names too keeps a split-horizon
 * name, one that resolves only inside a network, from being asked at all.
 * And it must not be on this site: a client ID on the site's own host, or a host
 * under it, would let a file someone uploaded there read as an app this site
 * published.
 *
 * Nothing here reaches the network. Whether the document exists, and what it
 * says, is `document-fetch.ts`'s question, asked only after a person signs in.
 *
 * @module oauth/client-id
 */
import { randomBytes } from "node:crypto";

import { MAX_CLIENT_ID_LENGTH } from "./limits";
import { registrableDomainOf } from "./registrable-domain";
import {
  hasAddressCharacters,
  isWrittenAsParsed,
  namesAUser,
  parsedUrl,
} from "./url-text";

/** What every client ID this site gives an app added by hand starts with. */
const BY_HAND_CLIENT_ID_PREFIX = "nextly-app-";

/** How many letters and digits follow the prefix in such an ID. */
const BY_HAND_CLIENT_ID_RANDOM_LENGTH = 22;

/** The letters and digits the random part is drawn from. */
const ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * A new client ID for an app added by hand: 22 characters drawn uniformly
 * from 62, about 131 bits. A byte is used only below 248, the largest
 * multiple of 62 that fits, so no character is likelier than another.
 */
export function newByHandClientId(): string {
  let random = "";
  while (random.length < BY_HAND_CLIENT_ID_RANDOM_LENGTH) {
    for (const byte of randomBytes(BY_HAND_CLIENT_ID_RANDOM_LENGTH * 2)) {
      if (byte >= 248) continue;
      random += ALPHABET[byte % 62];
      if (random.length === BY_HAND_CLIENT_ID_RANDOM_LENGTH) break;
    }
  }
  return `${BY_HAND_CLIENT_ID_PREFIX}${random}`;
}

/** The whole shape of a client ID given to an app added by hand. */
const BY_HAND_CLIENT_ID = new RegExp(
  `^${BY_HAND_CLIENT_ID_PREFIX}[0-9A-Za-z]{${BY_HAND_CLIENT_ID_RANDOM_LENGTH}}$`
);

/** Why a client ID was refused. Named, so a test asserts the rule that fired. */
export type ClientIdRefusal =
  | "missing"
  | "too-long"
  | "characters"
  | "unrecognised"
  | "not-https"
  | "port"
  | "user-name"
  | "fragment"
  | "query"
  | "dot-segment"
  | "no-path"
  | "host"
  | "special-use-name"
  | "no-domain"
  | "not-as-written"
  | "this-site";

/**
 * What each refusal says, in words an error page can show a person: none
 * repeats the client ID, so nothing an app chose is echoed back as the site's
 * own words.
 */
export const CLIENT_ID_REFUSALS: Readonly<Record<ClientIdRefusal, string>> = {
  missing: "The app sent no client ID.",
  "too-long": `The app's client ID is longer than ${MAX_CLIENT_ID_LENGTH} characters.`,
  characters:
    "The app's client ID holds a space, a quote, a backslash or a character outside plain ASCII.",
  unrecognised:
    "The app's client ID is neither an https address nor an ID this site gave an app added by hand.",
  "not-https": "The app's client ID must be an https address.",
  port: "The app's client ID names a port. Its document must be on https's own port, 443.",
  "user-name": "The app's client ID names a user before its host.",
  fragment: "The app's client ID has a fragment (#).",
  query: "The app's client ID has a query (?).",
  "dot-segment": "The app's client ID has a . or .. segment in its path.",
  "no-path": "The app's client ID needs a path after its host.",
  host: "The app's client ID must be on a public host name, not an IP address or a local name.",
  "special-use-name":
    "The app's client ID is under a name kept for local networks or testing, such as .local or .internal, where no app publishes its details.",
  "no-domain":
    "The app's client ID is on a host whose registered domain can't be worked out: a part of its name is empty, starts or ends with a hyphen, or holds a character a domain name can't.",
  "not-as-written":
    "The app's client ID is not written the standard way: a lower-case host, no default port, nothing a browser would rewrite.",
  "this-site":
    "The app's client ID is on this site's own address, where it can't name another app.",
};

/** A client ID, read. */
export type ClientIdReading =
  | { readonly kind: "by-hand"; readonly clientId: string }
  | {
      readonly kind: "metadata-document";
      readonly clientId: string;
      /** The document's hostname: who published the app's details. */
      readonly host: string;
    }
  | { readonly kind: "refused"; readonly reason: ClientIdRefusal };

/** A path segment that means "this folder" or "the one above", in any spelling. */
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

/**
 * Read `clientId`, refusing it when it is on one of `siteHosts` (lower-case
 * hostnames; a host under one counts as on it).
 */
export function readClientId(
  clientId: string,
  siteHosts: ReadonlySet<string>
): ClientIdReading {
  const refused = (reason: ClientIdRefusal): ClientIdReading => ({
    kind: "refused",
    reason,
  });

  if (clientId === "") return refused("missing");
  // Before anything parses it, so a long value costs a length check only.
  if (clientId.length > MAX_CLIENT_ID_LENGTH) return refused("too-long");
  if (!hasAddressCharacters(clientId)) return refused("characters");
  if (BY_HAND_CLIENT_ID.test(clientId)) return { kind: "by-hand", clientId };

  const url = parsedUrl(clientId);
  if (url === null) return refused("unrecognised");
  const problem = documentAddressProblem(clientId, url, siteHosts);
  return problem === null
    ? { kind: "metadata-document", clientId, host: url.hostname }
    : refused(problem);
}

/**
 * Why `clientId`, parsed as `url`, is not a document address this site
 * accepts, in the order the rules are listed above; null when it is one.
 */
function documentAddressProblem(
  clientId: string,
  url: URL,
  siteHosts: ReadonlySet<string>
): ClientIdRefusal | null {
  if (url.protocol !== "https:") return "not-https";
  // The parser leaves the port empty for 443 itself, which `not-as-written`
  // then refuses as written out.
  if (url.port !== "") return "port";
  if (namesAUser(clientId) || url.username !== "" || url.password !== "") {
    return "user-name";
  }
  if (clientId.includes("#")) return "fragment";
  if (clientId.includes("?")) return "query";
  // Read from the text: the parsed path has had its dot segments removed.
  if (rawPathSegments(clientId).some(segment => DOT_SEGMENT.test(segment))) {
    return "dot-segment";
  }
  if (url.pathname === "/") return "no-path";
  if (!isPublicHostname(url.hostname)) return "host";
  if (isSpecialUseName(url.hostname)) return "special-use-name";
  // Consent leads with the registrable domain, so a host without one that
  // can be worked out is refused rather than shown whole.
  if (registrableDomainOf(url.hostname) === null) return "no-domain";
  if (!isWrittenAsParsed(clientId, url)) return "not-as-written";
  if (isOnSiteHost(url.hostname, siteHosts)) return "this-site";
  return null;
}

/** The segments of the path in `text`, an address with no query or fragment. */
function rawPathSegments(text: string): string[] {
  const afterScheme = text.indexOf("//");
  const pathStart = text.indexOf("/", afterScheme === -1 ? 0 : afterScheme + 2);
  if (afterScheme === -1 || pathStart === -1) return [];
  return text.slice(pathStart + 1).split("/");
}

/**
 * Whether `hostname`, as the URL standard parsed it, is a public name: at
 * least two labels, no trailing dot, and not an IP address. The parser has
 * already turned every spelling of an IPv4 address (`0x7f.1`, `2130706433`)
 * into four decimal numbers, and an IPv6 address keeps its brackets.
 */
function isPublicHostname(hostname: string): boolean {
  if (hostname.startsWith("[")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false;
  return hostname.includes(".") && !hostname.endsWith(".");
}

/**
 * The top-level names kept for local networks, testing or private use, under
 * which no app publishes a document on the web. A name under one resolves, if
 * at all, inside some network, possibly the site's own, which is where the
 * fetch must never be pointed:
 *
 * - RFC 6761's special-use names: `localhost`, `test`, `invalid`, `example`;
 * - multicast DNS (RFC 6762): `local`;
 * - the reverse-lookup and home-network tree (RFC 8375's `home.arpa`):
 *   `arpa`;
 * - names for private networks: `internal` (reserved for that use, and the
 *   home of cloud metadata services such as `metadata.google.internal`), and
 *   the ones networks commonly give themselves: `lan`, `corp`, `home`,
 *   `intranet`, `private`, `localdomain`;
 * - names outside the public DNS: `onion` (RFC 7686) and `alt` (RFC 9476).
 */
const SPECIAL_USE_TOP_LEVEL_NAMES: ReadonlySet<string> = new Set([
  "localhost",
  "test",
  "invalid",
  "example",
  "local",
  "arpa",
  "internal",
  "lan",
  "corp",
  "home",
  "intranet",
  "private",
  "localdomain",
  "onion",
  "alt",
]);

/** Whether `hostname` is under a name kept for local or private use. */
function isSpecialUseName(hostname: string): boolean {
  const topLevel = hostname.slice(hostname.lastIndexOf(".") + 1);
  return SPECIAL_USE_TOP_LEVEL_NAMES.has(topLevel.toLowerCase());
}

/** Whether `hostname` is one of `siteHosts`, or a host under one. */
function isOnSiteHost(
  hostname: string,
  siteHosts: ReadonlySet<string>
): boolean {
  const name = hostname.toLowerCase();
  for (const host of siteHosts) {
    if (name === host || name.endsWith(`.${host}`)) return true;
  }
  return false;
}
