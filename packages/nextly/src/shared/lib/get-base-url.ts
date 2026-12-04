import {
  addressSources,
  requestAddress,
  type AddressSources,
} from "../../auth/csrf/known-address";
import { container } from "../../di/container";
import { NextlyError } from "../../errors/nextly-error";
import { currentRequest } from "../../hooks/request-scope";

import { env } from "./env";

/**
 * The public origin for outbound links: email templates, invite links, media
 * made absolute for an email, anywhere the server hands a fully-qualified URL
 * to someone who is not on the page.
 *
 * A site need not have one fixed address. In order:
 *   1. `override`, when given (the email settings' `baseUrl`);
 *   2. `NEXT_PUBLIC_APP_URL`, used everywhere when set;
 *   3. the address the request being handled came in on, when it is known
 *      (`auth/csrf/known-address`): the request passed in, else the one the
 *      HTTP boundary pinned;
 *   4. with no request at all, as in a job, Vercel's production address;
 *   5. otherwise none.
 *
 * There is no guess past that. A link built from `http://localhost:3000`
 * when the site is elsewhere looks sent and reaches nobody, and a link built
 * from a request's unknown `Host` sends a reset or invite token to whoever
 * forged it. So an unknown request address is never used, and never falls
 * through to step 4: the request is there, and it is not the site's.
 *
 * Trailing slashes are stripped so callers can concatenate paths
 * (`${base}${path}`) without producing `//`.
 */
export type OutboundOrigin =
  | { origin: string }
  | {
      origin: null;
      /** The request's own address, to name in the refusal; null when it had none. */
      example: string | null;
    };

export function resolveOutboundOrigin(
  options: {
    override?: string | null;
    request?: Request;
    sources?: AddressSources;
  } = {}
): OutboundOrigin {
  const fixed = options.override?.trim() || env.NEXT_PUBLIC_APP_URL?.trim();
  if (fixed) return { origin: withoutTrailingSlash(fixed) };

  const request = options.request ?? currentRequest();
  if (request !== undefined) {
    const address = requestAddress(
      request,
      options.sources ?? addressSources(registeredConfig)
    );
    return address.known
      ? { origin: address.origin }
      : { origin: null, example: address.origin };
  }

  const production = process.env[VERCEL_PRODUCTION_ADDRESS_ENV]?.trim();
  const vercel = production ? vercelOrigin(production) : null;
  return vercel === null ? { origin: null, example: null } : { origin: vercel };
}

/**
 * The outbound origin, or a refusal that says exactly which setting to add.
 * For a caller that must build a link and cannot leave it out: the refusal
 * stops the send rather than let a link to nowhere, or to a forger, go out.
 */
export function getBaseUrl(override?: string | null): string {
  const resolved = resolveOutboundOrigin({ override });
  if (resolved.origin !== null) return resolved.origin;
  throw outboundAddressMissing(resolved.example);
}

/**
 * The outbound origin, or null when there is none. For a caller that can do
 * without the link, such as a notice email that is still worth sending
 * without one, where {@link getBaseUrl} would refuse.
 */
export function getPublicOrigin(override?: string | null): string | null {
  return resolveOutboundOrigin({ override }).origin;
}

/**
 * The refusal when no outbound address is known: the setting to add, with the
 * request's own address as its value, or a placeholder with no request. The
 * message names a configuration value and nothing about an account, so it is
 * the same answer for every caller of a route and safe to show.
 */
export function outboundAddressMissing(example: string | null): NextlyError {
  const value = example ?? "https://your-site.example";
  return new NextlyError({
    code: "CONFIGURATION_ERROR",
    publicMessage: `This site has no address to put in a link. Set NEXT_PUBLIC_APP_URL to the address it is served on, for example NEXT_PUBLIC_APP_URL=${value}, and restart.`,
    logMessage:
      example === null
        ? "No outbound address: NEXT_PUBLIC_APP_URL is unset, and there is no request or Vercel address to use."
        : "No outbound address: NEXT_PUBLIC_APP_URL is unset, and the request's address is not one the site has said is its own.",
    logContext: { requestAddress: example },
  });
}

/**
 * The variable Vercel sets to the project's production hostname, the one
 * address a deployment has with no request to go by. Read at run time on the
 * server, never baked into a build.
 */
const VERCEL_PRODUCTION_ADDRESS_ENV = "VERCEL_PROJECT_PRODUCTION_URL";

/** The registered config, or undefined before the container has one. */
function registeredConfig(): unknown {
  return container.has("config") ? container.get("config") : undefined;
}

/** `https://<host>` for a Vercel variable, which holds a bare hostname. */
function vercelOrigin(host: string): string | null {
  try {
    const url = new URL(`https://${host}`);
    return url.host === host.toLowerCase() ? url.origin : null;
  } catch {
    return null;
  }
}

function withoutTrailingSlash(address: string): string {
  return address.replace(/\/+$/, "");
}
