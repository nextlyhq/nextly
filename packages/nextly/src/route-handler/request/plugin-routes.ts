/**
 * Plugin routes on the request path: whether one could take a request,
 * reaching it, and the REST limit decided before a boot for one.
 */

import { ensureServicesInitialized, getHandlerConfig } from "..";
import { readAccessTokenCookie } from "../../auth/cookies/access-token-cookie";
import { currentRestLimitGate } from "../../middleware/rest-limit-gate";
import {
  pluginRouteAuthRequired,
  restLimitTargetOf,
  runPluginRoute,
} from "../../plugins/routes/dispatch";
import { presentedPass } from "../../plugins/routes/pass-door";
import { getPluginRouteRegistry } from "../../plugins/routes/route-registry";
import type { PluginRouteMount } from "../../plugins/routes/route-types";
import {
  declaredPluginRoute,
  pluginRouteBootDecision,
} from "../../plugins/routes/should-register";

import { claimForBuiltIn, type BuiltInBody } from "./session-write-checks";

/**
 * One mount's pass: the answer a plugin route gives this request, or `null`
 * when none of that mount's routes claims it.
 *
 * Plugin routes are registered during service initialisation, and that is lazy:
 * an app wired through `createDynamicHandlers({ config })` has an empty registry
 * on its first request. A public plugin route would answer 400 until something
 * else happened to boot the app, and on a serverless worker that repeats for
 * every cold start.
 *
 * Gated on the config actually declaring a matching route, so an app with none
 * never boots on an unknown path. That is what the initialisation further down
 * is careful about: booting for traffic that is about to be refused hands an
 * unauthenticated caller a cold start it could not otherwise cause. An app that
 * DOES contribute a matching route has to boot to serve it, and a public one has
 * to boot for an unauthenticated caller by definition.
 *
 * Called once per mount, at the point that mount is consulted, so the decision
 * to boot is never made on behalf of a pass whose turn has not come.
 *
 * A matching route always goes through `ensureServicesInitialized`, warm or
 * cold. Whether boot has FINISHED is that function's own question, and it holds
 * the single-flight latch and the migration gate that answer it; a cheaper
 * check here read the route registry, which `initializePlugins` fills long
 * before the rest of registration completes, so a second request arriving in
 * that window ran its handler against a half-built runtime. On a booted process
 * the call settles an already-resolved latch.
 */
export async function reachPluginRoute(
  req: Request,
  httpMethod: string,
  requestPath: string,
  mount: PluginRouteMount
): Promise<Response | null> {
  const decision = pluginRouteBootDecision(
    getHandlerConfig()?.plugins,
    {
      method: httpMethod,
      path: requestPath,
      // Both reads are free of the container: a header read and a cookie parse.
      // A request carrying neither is refused by the route's own auth without
      // resolving a service, so booting for it would be work nobody asked for.
      hasCredential:
        req.headers.get("authorization") !== null ||
        readAccessTokenCookie(req) !== null,
    },
    mount
  );

  if (decision.kind === "authRequired") {
    const refused = await currentRestLimitGate()?.settle(
      restLimitTargetOf(decision.route)
    );
    return refused ?? pluginRouteAuthRequired(req, decision.route);
  }
  if (decision.kind === "boot") {
    const refused = await limitBeforeBoot(req, httpMethod, requestPath, mount);
    if (refused) return refused;
    await ensureServicesInitialized();
  }

  const match = getPluginRouteRegistry().match(httpMethod, requestPath, mount);
  return match === null ? null : runPluginRoute(req, match);
}

/**
 * The REST limit for a request about to boot the app for a plugin route,
 * judged from the route's declaration so an over-budget request costs no
 * boot. A route asking for a person is only checked against its plugin's
 * spent failed-resolution bound here; its limit is settled around the
 * person's resolution, which needs the booted app. So is an AI app's pass,
 * which only the started door can tell from another token, and which must not
 * be looked up as an API key. A route only boot can name, behind a `setup`
 * transformer, is judged once it is booted.
 */
async function limitBeforeBoot(
  req: Request,
  method: string,
  path: string,
  mount: PluginRouteMount
): Promise<Response | null> {
  const gate = currentRestLimitGate();
  if (!gate) return null;
  const declared = declaredPluginRoute(
    getHandlerConfig()?.plugins,
    { method, path },
    mount
  );
  if (declared === null) return null;
  if (declared.takesPasses && presentedPass(req) !== null) return null;
  return declared.route.principal === undefined
    ? gate.settle(restLimitTargetOf(declared.route))
    : gate.personBoundRefusal(declared.pluginName);
}

/**
 * Whether a plugin route could take this request: the boot decision's own
 * question, asked of both mounts as if a credential were present, and the
 * registry's match. Neither needs a boot or the container.
 *
 * When none could, the REST limit is decided before routing. When one could,
 * the limit waits for the route, which may count the request by a plugin's
 * kind of person or keep it out of the unresolved sources' ceiling.
 */
export function mayReachPluginRoute(method: string, params: string[]): boolean {
  const request = {
    method,
    path: "/" + params.join("/"),
    hasCredential: true,
  };
  const plugins = getHandlerConfig()?.plugins;
  // The registry as well as the declarations: an app booted elsewhere, whose
  // handler was created without a config, has routes only the registry knows.
  return (["plugin", "root"] as const).some(
    mount =>
      pluginRouteBootDecision(plugins, request, mount).kind !== "skip" ||
      getPluginRouteRegistry().match(method, request.path, mount) !== null
  );
}

/**
 * Serve a request the built-in router answers, once the router's claim on it
 * holds (`claimForBuiltIn`): the REST limit, the origin of a write the
 * session cookie authenticates, and, where `body` is `"json"`, a JSON body.
 */
export async function withinBuiltInLimit(
  req: Request,
  serve: () => Promise<Response>,
  body: BuiltInBody = "unread"
): Promise<Response> {
  const refused = await claimForBuiltIn(req, body);
  return refused ?? serve();
}
