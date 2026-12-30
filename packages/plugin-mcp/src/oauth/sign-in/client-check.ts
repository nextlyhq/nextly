/**
 * Checking the app behind a sign-in request, once a person is signed in:
 * whether the site blocks it, who it is, whether it may return where it asked to, and what consent shows
 * about both. Until this has passed, nothing is sent to the return address.
 *
 * An app must not be able to look like the site itself:
 *
 * - Its client ID is never on one of the site's hosts (`client-id.ts`), the
 *   ones its media is served from included.
 * - Its return address isn't on one either, whatever its own list says: a
 *   page there that sends visitors on would pass the code on, and consent
 *   would say it returns to the site. An app on the person's own computer is
 *   the one exception, since a site being developed there shares its host:
 *   there, only the site's own origin is refused.
 * - Where either is on another name of the site's registered domain
 *   (`uploads.example.com` beside `cms.example.com`), consent is told, since
 *   the domain it leads with is then the site's own.
 *
 * @module oauth/sign-in/client-check
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { isDocumentRefusal } from "../client-document";
import { consentFacts, type ConsentFacts } from "../consent-facts";
import type { ClientDocumentFetcher } from "../document-fetch";
import { forgetAfterFetch } from "../document-rows";
import { readRedirectUri } from "../redirect-uri";
import { registrableDomainOf } from "../registrable-domain";
import {
  resolveClient,
  type ClientResolverDeps,
  type KnownApp,
} from "../registry";

import type { AuthorizeRequest } from "./authorize-request";
import { refuseBlocked } from "./blocked";
import { signInError } from "./errors";

/** What the check needs. */
export interface ClientCheckDeps {
  readonly fetchDocument: ClientDocumentFetcher;
  /** The site's own hosts, its media's included. */
  readonly siteHosts: ReadonlySet<string>;
  /** The site's origin. */
  readonly issuer: string;
}

/** Everything consent shows about the app asking. */
export interface AppFacts extends ConsentFacts {
  /** The full client ID, which for a document app is its address. */
  readonly clientId: string;
  /** Whether its details are published on the site's own registered domain. */
  readonly publishedOnSiteDomain: boolean;
  /** Whether it returns to the site's own registered domain. */
  readonly returnsToSiteDomain: boolean;
}

/** An app that may be answered at the address it asked for. */
export interface CheckedClient {
  readonly app: KnownApp;
  readonly facts: AppFacts;
}

/**
 * Check the app behind `request` for the signed-in `userId`. This is the one
 * step of sign-in that may fetch the app's published details, so call it
 * only for a person who may connect an app.
 *
 * @throws a sign-in error in the site's own words, its reason in the log
 */
export async function checkClient(
  ctx: ClientResolverDeps["ctx"] & Pick<PluginContext, "logger">,
  deps: ClientCheckDeps,
  request: AuthorizeRequest,
  userId: string
): Promise<CheckedClient> {
  // Asked first, so nothing is fetched for a blocked app.
  await refuseBlocked(ctx, request.clientId);
  const resolved = await resolveClient(
    { ctx, fetchDocument: deps.fetchDocument, siteHosts: deps.siteHosts },
    request.clientId,
    { userId }
  );
  if (!resolved.ok) {
    const { reason } = resolved;
    throw signInError(
      reason === "unknown"
        ? "MCP_SIGN_IN_APP_UNKNOWN"
        : isDocumentRefusal(reason)
          ? "MCP_SIGN_IN_APP_UNUSABLE"
          : "MCP_SIGN_IN_APP_NOT_CHECKED",
      `client-${reason}`
    );
  }

  if (resolved.from === "fetched") await forgetAfterFetch(ctx);

  // Facts exist only for an address on the app's own list.
  const facts = consentFacts(resolved.app, request.redirectUri);
  if (facts === null) {
    throw signInError("MCP_SIGN_IN_RETURN_REFUSED", "redirect-not-listed");
  }
  if (returnsToSite(request.redirectUri, deps)) {
    throw signInError("MCP_SIGN_IN_RETURN_REFUSED", "redirect-on-site");
  }

  const siteDomains = new Set(
    [...deps.siteHosts].map(host => registrableDomainOf(host))
  );
  return {
    app: resolved.app,
    facts: {
      ...facts,
      clientId: resolved.app.clientId,
      publishedOnSiteDomain:
        facts.publishedBy !== null && siteDomains.has(facts.publishedBy.domain),
      // This computer is said to be that, and is nobody's domain.
      returnsToSiteDomain:
        !facts.returnsToThisComputer && siteDomains.has(facts.returnsTo.domain),
    },
  };
}

/** Whether `redirectUri` is a page of this site, to which no app returns. */
export function returnsToSite(
  redirectUri: string,
  site: Pick<ClientCheckDeps, "siteHosts" | "issuer">
): boolean {
  const target = readRedirectUri(redirectUri);
  // An address that can't be read is never one to return to.
  if (!target.ok) return true;
  if (new URL(redirectUri).origin === site.issuer) return true;
  // A final dot names the same host, and the site's hosts are kept without.
  const host = target.hostname.replace(/\.$/, "");
  return !target.thisComputer && site.siteHosts.has(host);
}
