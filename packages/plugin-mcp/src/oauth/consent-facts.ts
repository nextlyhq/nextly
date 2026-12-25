/**
 * What the consent page leads with about the app asking: who published its
 * details, where it will send the person back to, and whether those two are
 * the same place.
 *
 * The app's name is the app's own claim, so consent puts the places first,
 * and of each place its registrable domain first: the part of the name its
 * owner registered (`example.co.uk` in `login.example.co.uk`), read from the
 * Public Suffix List, including the suffixes under which anyone can register
 * a site of their own (`github.io`, `vercel.app`). A full host such as
 * `claude.ai.login-help.example.net` reads as `claude.ai` to a hurried eye;
 * its registrable domain, `example.net`, does not. The full host, and the
 * port, follow as the second line.
 *
 * - `publishedBy` is where an app with a document published its details: its
 *   client ID's place, the one name in the exchange the app cannot choose
 *   freely, since the site fetched the details from there. An app added by
 *   hand has none: the person who added it vouched for it instead.
 * - `returnsTo` is where the authorization code goes.
 * - `domainsDiffer` says when the two registrable domains differ, because an
 *   app sending codes somewhere other than where it publishes its details is
 *   the shape a borrowed identity takes.
 * - `returnsToThisComputer` says when the code goes to this computer, so
 *   consent can warn that whatever software listens there receives it.
 *
 * @module oauth/consent-facts
 */
import { getDomain } from "tldts";

import { readRedirectUri, redirectMatches } from "./redirect-uri";
import type { AppKind, KnownApp } from "./registry";

/** A place, as consent shows it: its registrable domain first, then its host. */
export interface ConsentPlace {
  /**
   * The registrable domain. For a name with none (an IP address, `localhost`),
   * the hostname itself.
   */
  readonly domain: string;
  /** The full host, with its port when it names one. */
  readonly host: string;
}

/** The facts consent shows about one request. */
export interface ConsentFacts {
  readonly kind: AppKind;
  /** The app's name as given, to be marked as not verified. */
  readonly name: string;
  /** Where a document app published its details; null for an app added by hand. */
  readonly publishedBy: ConsentPlace | null;
  /** Where the person, and the code, are sent back to. */
  readonly returnsTo: ConsentPlace;
  /** Whether `publishedBy` and `returnsTo` have different registrable domains. */
  readonly domainsDiffer: boolean;
  /** Whether the code goes to this computer. */
  readonly returnsToThisComputer: boolean;
}

/**
 * The registrable domain of `hostname`, or the hostname itself when it has
 * none. Suffixes in the list's private section count, so two sites on one
 * shared hosting suffix are two domains.
 */
function registrableDomainOf(hostname: string): string {
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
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
  const returnsTo: ConsentPlace = {
    domain: registrableDomainOf(target.hostname),
    host: target.host,
  };
  const publishedBy: ConsentPlace | null =
    app.host === null
      ? null
      : { domain: registrableDomainOf(app.host), host: app.host };
  return {
    kind: app.kind,
    name: app.name,
    publishedBy,
    returnsTo,
    domainsDiffer:
      publishedBy !== null && publishedBy.domain !== returnsTo.domain,
    // By the host, whatever the scheme: https to this computer goes to
    // whatever listens there just as http does.
    returnsToThisComputer: target.thisComputer,
  };
}
