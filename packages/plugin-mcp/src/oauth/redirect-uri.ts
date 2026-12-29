/**
 * The addresses an AI app may return to after sign-in, and how a requested
 * one is matched against those the app listed.
 *
 * An address is accepted in two forms only:
 * - https, to any host;
 * - http to this computer: `127.0.0.1`, `[::1]` or `localhost`, which is
 *   where a desktop or command-line app listens for its own sign-in.
 *
 * Every other scheme is refused, the app links some desktop apps use
 * (`cursor://`, `vscode://`) included. A browser hands such an address to
 * whichever installed program claims the scheme, and nothing on the web
 * shows the person which program that is, so the consent page could not say
 * where the code goes. An app that needs one cannot connect yet.
 *
 * Both forms follow the text rules in `url-text.ts`, and have no user name
 * and no fragment.
 *
 * Matching is an exact string comparison, with one exception the OAuth
 * standards make for apps on this computer (RFC 8252 §7.3, RFC 9700
 * §4.1.3): when both addresses are http to the same loopback host, the port
 * is not compared, because such an app picks a free port each time it runs.
 * Scheme, host, path and query must still be identical, and a trailing slash
 * counts.
 *
 * @module oauth/redirect-uri
 */
import { MAX_REDIRECT_URI_LENGTH } from "./limits";
import { registrableDomainOf } from "./registrable-domain";
import {
  hasAddressCharacters,
  isWrittenAsParsed,
  namesAUser,
  parsedUrl,
} from "./url-text";

/** The hosts an http address may name: this computer, as the URL standard writes each. */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "[::1]",
  "localhost",
]);

/**
 * Whether `hostname`, as the URL standard writes it, is this computer, by any
 * scheme: `localhost` or a name under it, an IPv4 address in 127.0.0.0/8,
 * `[::1]`, an IPv4 loopback address written as IPv6 (`[::ffff:7f00:1]`,
 * which is how the standard writes `::ffff:127.0.0.1`), or the any-address
 * forms `0.0.0.0` and `[::]`, which common systems connect to this computer.
 * A final dot names the same host, so one is set aside first; this reading
 * alone does so, and the port rule and the registrable domain read the host
 * as written.
 */
export function isThisComputer(hostname: string): boolean {
  const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host === "[::1]" ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host) ||
    host === "0.0.0.0" ||
    host === "[::]"
  );
}

/** Why a redirect address was refused. */
export type RedirectUriRefusal =
  | "missing"
  | "too-long"
  | "characters"
  | "unparseable"
  | "app-link"
  | "insecure"
  | "user-name"
  | "fragment"
  | "no-domain"
  | "not-as-written";

/** What each refusal says, in words a form or an error page can show a person. */
export const REDIRECT_URI_REFUSALS: Readonly<
  Record<RedirectUriRefusal, string>
> = {
  missing: "The return address is empty.",
  "too-long": `The return address is longer than ${MAX_REDIRECT_URI_LENGTH} characters.`,
  characters:
    "The return address holds a space, a quote, a backslash or a character outside plain ASCII.",
  unparseable: "The return address is not a web address.",
  "app-link":
    "Only https addresses, and http addresses on this computer (127.0.0.1, [::1] or localhost), can be return addresses. An app that returns through an app link, such as cursor://, can't connect yet.",
  insecure:
    "An http return address must be on this computer: 127.0.0.1, [::1] or localhost. Use https for any other host.",
  "user-name": "The return address names a user before its host.",
  fragment: "The return address has a fragment (#).",
  "no-domain":
    "The return address is on a host whose registered domain can't be worked out: a part of its name is empty, starts or ends with a hyphen, or holds a character a domain name can't.",
  "not-as-written":
    "The return address is not written the standard way: a lower-case host, no default port, nothing a browser would rewrite.",
};

/** A redirect address, read. */
export type RedirectUriReading =
  | {
      readonly ok: true;
      readonly uri: string;
      /** The host and port, as a person reads where the address goes. */
      readonly host: string;
      readonly hostname: string;
      /**
       * Whether it returns to this computer over http, the one form whose
       * port is not compared.
       */
      readonly loopback: boolean;
      /** Whether it returns to this computer, by http or https. */
      readonly thisComputer: boolean;
    }
  | { readonly ok: false; readonly reason: RedirectUriRefusal };

/** Read one redirect address. */
export function readRedirectUri(uri: string): RedirectUriReading {
  const refused = (reason: RedirectUriRefusal): RedirectUriReading => ({
    ok: false,
    reason,
  });

  if (uri === "") return refused("missing");
  if (uri.length > MAX_REDIRECT_URI_LENGTH) return refused("too-long");
  if (!hasAddressCharacters(uri)) return refused("characters");

  const url = parsedUrl(uri);
  if (url === null) return refused("unparseable");
  const loopback =
    url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return refused("app-link");
  }
  if (url.protocol === "http:" && !loopback) return refused("insecure");
  if (namesAUser(uri) || url.username !== "" || url.password !== "") {
    return refused("user-name");
  }
  if (uri.includes("#")) return refused("fragment");
  // Consent leads with the registrable domain, so a host without one that
  // can be worked out is refused rather than shown whole.
  if (registrableDomainOf(url.hostname) === null) return refused("no-domain");
  if (!isWrittenAsParsed(uri, url)) return refused("not-as-written");

  return {
    ok: true,
    uri,
    host: url.host,
    hostname: url.hostname,
    loopback,
    thisComputer: isThisComputer(url.hostname),
  };
}

/**
 * Whether `requested` may be returned to, given the addresses the app
 * `listed`. The requested address must itself be one this module accepts,
 * and so must the listed one it matches.
 */
export function redirectMatches(
  listed: readonly string[],
  requested: string
): boolean {
  const asked = readRedirectUri(requested);
  if (!asked.ok) return false;
  return listed.some(entry => {
    const known = readRedirectUri(entry);
    if (!known.ok) return false;
    if (known.uri === asked.uri) return true;
    return (
      known.loopback && asked.loopback && sameButPort(known.uri, asked.uri)
    );
  });
}

/**
 * Whether two loopback http addresses differ at most in their port: each
 * written out again without its port, they are the same text. Both are
 * written as parsed, so that text is their own, an empty query (`?`)
 * included, which the parsed `search` would drop.
 */
function sameButPort(left: string, right: string): boolean {
  const withoutPort = (uri: string): string => {
    const url = new URL(uri);
    url.port = "";
    return url.href;
  };
  return withoutPort(left) === withoutPort(right);
}
