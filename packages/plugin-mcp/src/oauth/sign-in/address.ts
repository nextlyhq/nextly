/**
 * The addresses sign-in is known by, all read from one string: the audience
 * core made when the plugin registered its door. It is the site's configured
 * address joined to the door's path, and never a request's Host.
 *
 * - `resource` is that audience, exactly as core gave it.
 * - `issuer` is its origin: the site is its own authorization server.
 * - `doorPath` is its path, under which every sign-in address lies.
 *
 * A site with no configured address has none of them. Nor has one configured
 * as `http` anywhere but on this computer: codes and tokens would cross the
 * network in clear.
 *
 * @module oauth/sign-in/address
 */
import { isThisComputer } from "../redirect-uri";

/** Where sign-in is served. */
export interface SignInAddress {
  readonly issuer: string;
  readonly resource: string;
  readonly doorPath: string;
}

/** The addresses for `audience`, or null where sign-in can't be served. */
export function signInAddress(audience: string | null): SignInAddress | null {
  if (audience === null) return null;
  const url = new URL(audience);
  if (url.protocol !== "https:" && !isThisComputer(url.hostname)) return null;
  return { issuer: url.origin, resource: audience, doorPath: url.pathname };
}
