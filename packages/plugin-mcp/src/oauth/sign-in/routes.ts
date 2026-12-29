/**
 * The addresses of sign-in, under the MCP endpoint's own path:
 *
 *   GET  <path>/oauth/authorize          a browser an app sent
 *   GET  <path>/oauth/request            what the consent page shows
 *   POST <path>/oauth/grant              the person's answer
 *
 * There is no registration address: an app is known by its published
 * details, or a person adds it by hand.
 *
 * @module oauth/sign-in/routes
 */
import type { PluginRoute } from "@nextlyhq/plugin-sdk";

import { authorize } from "./authorize";
import { consentRequest } from "./consent-request";
import { grant } from "./grant";
import type { SignInServing } from "./serving";

/** The routes, under the MCP endpoint's `path`. */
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
      method: "GET",
      path: `${base}/request`,
      // Its handler takes only a signed-in person who may connect an app.
      checksAccess: true,
      noStore: true,
      handler: (request, ctx) => consentRequest(request, ctx, serving),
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
  ];
}
