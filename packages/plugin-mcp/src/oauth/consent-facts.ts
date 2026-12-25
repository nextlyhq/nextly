/**
 * What the consent page leads with about the app asking: who published its
 * details, where it will send the person back to, and whether those two are
 * the same place.
 *
 * The app's name is the app's own claim, so consent puts the hosts first.
 * For an app that publishes a document, `publishedBy` is its client ID's
 * hostname, the one name in the exchange the app cannot choose freely, since
 * the site fetched the details from there. `returnsTo` is where the
 * authorization code goes. When the two hostnames differ, `hostsDiffer` says
 * so, because an app sending codes somewhere other than where it publishes
 * its details is the shape a borrowed identity takes. An app added by hand
 * has no publisher: the person who added it vouched for it instead.
 *
 * `returnsOnlyHere` is true when every address the app lists returns to this
 * computer, so consent can warn that only software running on the person's
 * own machine will receive the code.
 *
 * @module oauth/consent-facts
 */
import { readRedirectUri, redirectMatches } from "./redirect-uri";
import type { AppKind, KnownApp } from "./registry";

/** The facts consent shows about one request. */
export interface ConsentFacts {
  readonly kind: AppKind;
  /** The app's name as given, to be marked as not verified. */
  readonly name: string;
  /** The client ID's hostname for a document; null for an app added by hand. */
  readonly publishedBy: string | null;
  /** The host (and port) of the address the person returns to. */
  readonly returnsTo: string;
  /** Whether `publishedBy` and the hostname of `returnsTo` differ. */
  readonly hostsDiffer: boolean;
  /** Whether every address the app lists is on this computer. */
  readonly returnsOnlyHere: boolean;
}

/**
 * The facts for `app` returning to `redirectUri`, or null when the app may
 * not return there: facts are only ever built for an address that matched.
 */
export function consentFacts(
  app: KnownApp,
  redirectUri: string
): ConsentFacts | null {
  if (!redirectMatches(app.redirectUris, redirectUri)) return null;
  const target = readRedirectUri(redirectUri);
  if (!target.ok) return null;
  return {
    kind: app.kind,
    name: app.name,
    publishedBy: app.host,
    returnsTo: target.host,
    hostsDiffer: app.host !== null && app.host !== target.hostname,
    // Never vacuous: an app listing no address matched nothing above.
    returnsOnlyHere: app.redirectUris.every(isLoopback),
  };
}

/** Whether `uri`, an accepted address, returns to this computer. */
function isLoopback(uri: string): boolean {
  const read = readRedirectUri(uri);
  return read.ok && read.loopback;
}
