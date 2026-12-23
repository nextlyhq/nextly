/**
 * Whether the address a request came in on may be lent to a link that leaves
 * the browser.
 *
 * A password-reset, invite or preview link is read by someone who is not on
 * the page, so it has to name an absolute address. With no fixed app address
 * configured, the request's own is the natural one, and also the dangerous
 * one: the `Host` header is whatever the sender wrote. A reset requested with
 * `Host: evil.com` would mail the account holder a link that hands their
 * token to evil.com. So the request's address counts only when the site has
 * said it is its own:
 *
 * - an origin listed in `NEXTLY_ALLOWED_ORIGINS`, exactly (scheme, host and
 *   port);
 * - one of Vercel's own addresses for the deployment, over https;
 * - `localhost`, `127.0.0.1` or `[::1]` on any port, under development only.
 *   In production a loopback `Host` is as easy to forge as any other, and a
 *   link to it reaches nobody outside the machine.
 *
 * Anything else is not known, and a caller builds no link from it. The
 * address is still reported, so a refusal can name the exact setting to add.
 *
 * It sits beside the CSRF origin check and leaves that check's own
 * accept/refuse rule as it is: the two answer different questions, "may this
 * page submit here" and "may a link be built to this address".
 *
 * @module auth/csrf/known-address
 */

import { container } from "../../di/container";
import { env } from "../../lib/env";
import { readProxyTrustSettings } from "../../utils/proxy-trust";

/** What decides whether an address is known, read once per question. */
export interface AddressSources {
  /** `security.trustProxy`: whether `X-Forwarded-Host` and `-Proto` are read. */
  trustProxy: boolean;
  /** The origins listed in `NEXTLY_ALLOWED_ORIGINS`. */
  allowedOrigins: readonly string[];
  /** Vercel's own hostnames for this deployment, without a scheme. */
  vercelHosts: readonly string[];
  /** Whether this is `next dev`, where this machine's addresses are known. */
  development: boolean;
}

/**
 * The request's address and whether it is known. `origin` is null when the
 * request names no address that parses as one; an unknown one is reported only
 * so an error can name it, never to build a link.
 */
export type RequestAddress =
  | { known: true; origin: string }
  | { known: false; origin: string | null };

/** This machine's three names. A name below `localhost` is not among them. */
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The variables Vercel sets to the deployment's own addresses. */
const VERCEL_ADDRESS_VARIABLES = [
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_URL",
  "VERCEL_BRANCH_URL",
] as const;

/**
 * The address `request` came in on, and whether it is known.
 *
 * The host is the `Host` header, the address the browser used. `request.url`
 * is not read for it: under `next dev` that is the server's configured host,
 * not where the browser went. The scheme is `request.url`'s. Where
 * `trustProxy` is on, `X-Forwarded-Host` and `X-Forwarded-Proto` replace them,
 * each taking the first value of a list, the one the nearest proxy to the
 * client wrote; with it off they are ignored, as a client can send them.
 */
export function requestAddress(
  request: Request,
  sources: AddressSources
): RequestAddress {
  const address = addressOf(request, sources.trustProxy);
  if (address === null) return { known: false, origin: null };
  return isKnown(address, sources)
    ? { known: true, origin: address.origin }
    : { known: false, origin: address.origin };
}

/**
 * The sources as this install sets them: `security.trustProxy` from the
 * registered config (read through the same reader the client-address checks
 * use, so the two never disagree about a header), the allowed origins, the
 * Vercel variables and the mode.
 */
export function addressSources(
  getConfig: () => unknown = registeredConfig
): AddressSources {
  return {
    trustProxy: readProxyTrustSettings(getConfig).trustProxy,
    allowedOrigins: env.NEXTLY_ALLOWED_ORIGINS_PARSED ?? [],
    vercelHosts: vercelDeploymentHosts(),
    development: process.env.NODE_ENV === "development",
  };
}

/**
 * Vercel's own hostnames for this deployment, as its variables name them,
 * without a scheme; none off Vercel. The one reading, for whether a request's
 * address is known here and for the hosts a plugin is told are the site's
 * own (`plugins/site-own-hosts`).
 */
export function vercelDeploymentHosts(
  source: Readonly<Record<string, string | undefined>> = process.env
): string[] {
  return VERCEL_ADDRESS_VARIABLES.map(name => source[name]?.trim()).filter(
    (host): host is string => Boolean(host)
  );
}

/** The registered config, or undefined before the container has one. */
function registeredConfig(): unknown {
  return container.has("config") ? container.get("config") : undefined;
}

/** The address the request names, as a URL holding nothing but an origin. */
function addressOf(request: Request, trustProxy: boolean): URL | null {
  const forwardedHost = trustProxy
    ? firstValue(request.headers.get("x-forwarded-host"))
    : null;
  const forwardedProto = trustProxy
    ? firstValue(request.headers.get("x-forwarded-proto"))
    : null;
  const host = forwardedHost ?? request.headers.get("host");
  if (!host) return null;
  const scheme =
    forwardedProto === null
      ? schemeOf(request.url)
      : webScheme(`${forwardedProto.toLowerCase()}:`);
  if (scheme === null) return null;
  return originUrl(scheme, host);
}

/** The first entry of a comma-separated header, or null when there is none. */
function firstValue(header: string | null): string | null {
  const first = header?.split(",")[0]?.trim();
  return first ? first : null;
}

/** `request.url`'s scheme, when it is one a link may use. */
function schemeOf(url: string): string | null {
  try {
    return webScheme(new URL(url).protocol);
  } catch {
    return null;
  }
}

/** `http:` or `https:`, the only schemes a link to the site may carry. */
function webScheme(protocol: string): string | null {
  return protocol === "http:" || protocol === "https:" ? protocol : null;
}

/**
 * `scheme//host` as a URL, or null when `host` is anything but a host and
 * port. The characters that would let the parser read part of it as a user,
 * a path, a query or a fragment are refused first (a backslash is a path
 * separator to it), and whatever still parses must have none of those: a
 * `Host` of `user@localhost` or `localhost/evil` names no address at all.
 */
function originUrl(scheme: string, host: string): URL | null {
  if (/[\s@/\\?#]/.test(host)) return null;
  let url: URL;
  try {
    url = new URL(`${scheme}//${host}`);
  } catch {
    return null;
  }
  const bare =
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "";
  return bare ? url : null;
}

/** Whether the site has said `address` is its own (see the module comment). */
function isKnown(address: URL, sources: AddressSources): boolean {
  if (sources.development && LOOPBACK_HOSTNAMES.has(address.hostname)) {
    return true;
  }
  if (
    sources.allowedOrigins.some(entry => listedOrigin(entry) === address.origin)
  ) {
    return true;
  }
  return (
    address.protocol === "https:" &&
    sources.vercelHosts.some(
      host => originUrl("https:", host)?.host === address.host
    )
  );
}

/**
 * A listed origin in the form `URL.origin` gives, so case, a written-out
 * default port and a trailing slash all match. An entry that is not an http(s)
 * address (a bare host, `*`) matches nothing rather than something.
 */
function listedOrigin(entry: string): string | null {
  try {
    const url = new URL(entry.trim());
    return webScheme(url.protocol) === null ? null : url.origin;
  } catch {
    return null;
  }
}
