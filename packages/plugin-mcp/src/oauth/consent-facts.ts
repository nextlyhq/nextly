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
 * `accounts.example.org.login-help.example.net` reads as
 * `accounts.example.org` to a hurried eye; its registrable domain,
 * `example.net`, does not. The full host, and the
 * port, follow as the second line.
 *
 * - `publishedBy` is where an app with a document published its details: its
 *   client ID's place, the one name in the exchange the app cannot choose
 *   freely, since the site fetched the details from there. An app added by
 *   hand has none: the person who added it vouched for it instead.
 * - `returnsTo` is where the authorization code goes.
 * - `hostsDiffer` says when the two hosts differ, because an app sending codes
 *   somewhere other than where it publishes its details is the shape a borrowed
 *   identity takes; `domainsDiffer`, when their registrable domains do too, so
 *   they need not have one owner.
 * - `returnsToThisComputer` says when the code goes to this computer, so
 *   consent can warn that whatever software listens there receives it.
 *
 * @module oauth/consent-facts
 */
import { readRedirectUri, redirectMatches } from "./redirect-uri";
import { registrableDomainOf } from "./registrable-domain";
import type { AppKind, KnownApp } from "./registry";

/** A place, as consent shows it: its registrable domain first, then its host. */
export interface ConsentPlace {
  /**
   * The registrable domain (`registrable-domain.ts`). An IP address, and a
   * name that is itself a public suffix (`localhost`), stand for themselves.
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
  /** Whether `publishedBy` and `returnsTo` are different hosts. */
  readonly hostsDiffer: boolean;
  /** Whether they have different registrable domains. */
  readonly domainsDiffer: boolean;
  /** Whether the code goes to this computer. */
  readonly returnsToThisComputer: boolean;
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
  // A place whose registrable domain can't be worked out is never shown as
  // though it were known: no facts are built. The address rules refuse such
  // hosts, so only a row that bypassed them could hold one.
  const returnsToDomain = registrableDomainOf(target.hostname);
  if (returnsToDomain === null) return null;
  let publishedBy: ConsentPlace | null = null;
  if (app.host !== null) {
    const domain = registrableDomainOf(app.host);
    if (domain === null) return null;
    publishedBy = { domain, host: app.host };
  }
  const returnsTo: ConsentPlace = {
    domain: returnsToDomain,
    host: target.host,
  };
  return {
    kind: app.kind,
    name: app.name,
    publishedBy,
    returnsTo,
    hostsDiffer: app.host !== null && app.host !== target.hostname,
    domainsDiffer:
      publishedBy !== null && publishedBy.domain !== returnsTo.domain,
    // By the host, whatever the scheme: https to this computer goes to
    // whatever listens there just as http does.
    returnsToThisComputer: target.thisComputer,
  };
}
