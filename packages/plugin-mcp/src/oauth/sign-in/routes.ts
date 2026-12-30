/**
 * The addresses of sign-in, under the MCP endpoint's own path:
 *
 *   GET  <path>/oauth/metadata/server    the authorization server's metadata
 *   GET  <path>/oauth/metadata/resource  the protected resource's, for the
 *                                        path named in `for`
 *   GET  <path>/oauth/authorize          a browser an app sent
 *   GET  <path>/oauth/request            what the consent page shows
 *   POST <path>/oauth/grant              the person's answer
 *   POST <path>/oauth/token              codes and refresh tokens for tokens
 *
 * Apps look for the two metadata documents at the site's root, under
 * `/.well-known`, where no plugin route answers; the site's own route files
 * (`@nextlyhq/plugin-mcp/next`) pass those requests on to the first two.
 *
 * There is no registration address: an app is known by its published
 * details, or a person adds it by hand.
 *
 * @module oauth/sign-in/routes
 */
import { NextlyError, type PluginRoute } from "@nextlyhq/plugin-sdk";

import { publicDocument } from "./answers";
import { authorize } from "./authorize";
import { consentRequest } from "./consent-request";
import { grant } from "./grant";
import {
  authorizationServerMetadata,
  protectedResourceMetadata,
} from "./metadata";
import { addressOf, type SignInServing } from "./serving";
import { token } from "./token";

/**
 * What the consent page asks first, under the MCP endpoint's `path`: apart
 * from the others, because the page is there on a site with sign-in off too,
 * and is told so here.
 */
export function consentRequestRoute(
  path: string,
  serving: SignInServing
): PluginRoute {
  return {
    mount: "root",
    method: "GET",
    path: `${path}/oauth/request`,
    // Its handler takes only a signed-in person who may connect an app.
    checksAccess: true,
    noStore: true,
    handler: (request, ctx) => consentRequest(request, ctx, serving),
  };
}

/** The other routes, under the MCP endpoint's `path`: there with sign-in alone. */
export function signInRoutes(
  path: string,
  serving: SignInServing
): PluginRoute[] {
  const base = `${path}/oauth`;
  const root = { mount: "root" as const };
  return [
    {
      ...root,
      method: "GET",
      path: `${base}/metadata/server`,
      public: true,
      handler: () =>
        publicDocument(authorizationServerMetadata(addressOf(serving))),
    },
    {
      ...root,
      method: "GET",
      path: `${base}/metadata/resource`,
      public: true,
      handler: request => {
        const address = addressOf(serving);
        // The document describes one resource, and an app refuses one that
        // names another than it asked about (RFC 9728 §3.3), so any other
        // path has none.
        if (new URL(request.url).searchParams.get("for") !== address.doorPath) {
          throw NextlyError.notFound({
            logContext: { reason: "mcp-sign-in-other-resource" },
          });
        }
        return publicDocument(protectedResourceMetadata(address));
      },
    },
    {
      ...root,
      method: "GET",
      path: `${base}/authorize`,
      public: true,
      // No limit of the route's own: core's request limit holds each caller,
      // and one of the route's own would hold everyone together where the site
      // can't tell addresses apart, so that anyone could keep it used up.
      noStore: true,
      handler: (request, ctx) => authorize(request, ctx, serving),
    },
    {
      ...root,
      method: "POST",
      path: `${base}/grant`,
      // As above; it acts for the person asking alone.
      checksAccess: true,
      csrf: true,
      noStore: true,
      handler: (request, ctx) => grant(request, ctx, serving),
    },
    {
      ...root,
      method: "POST",
      path: `${base}/token`,
      public: true,
      // No limit of the route's own: core's request limit holds each address,
      // and one of the route's own would hold every client together where the
      // site can't tell addresses apart. `token-limits.ts` adds the rest.
      noStore: true,
      handler: (request, ctx) => token(request, ctx, serving),
    },
  ];
}
