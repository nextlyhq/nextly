/**
 * `@nextlyhq/plugin-mcp/next`: the two route files a site adds so AI apps
 * find out how to sign in.
 *
 * Apps ask for two documents at the site's root, under `/.well-known`, which
 * is outside the address the site serves Nextly from. Each file passes its
 * one kind of request on to the plugin through the site's own Nextly
 * handlers, so the plugin decides the answer, and a site where sign-in isn't
 * served answers 404:
 *
 * ```ts
 * // app/.well-known/oauth-authorization-server/route.ts
 * import { authorizationServerRoute } from "@nextlyhq/plugin-mcp/next";
 * import { createDynamicHandlers } from "nextly/runtime";
 *
 * import config from "../../../nextly.config";
 *
 * export const { GET, OPTIONS } = authorizationServerRoute(
 *   createDynamicHandlers({ config })
 * );
 * ```
 *
 * ```ts
 * // app/.well-known/oauth-protected-resource/[...path]/route.ts
 * export const { GET, OPTIONS } = protectedResourceRoute(
 *   createDynamicHandlers({ config })
 * );
 * ```
 *
 * Each file answers one address and nothing beside it, so neither stands in
 * the way of a site's other `/.well-known` files.
 *
 * @module next
 * @experimental
 */

/** The handler of the site's Nextly route these pass requests on to. */
export interface NextlyHandlers {
  GET(
    request: Request,
    context: { params: Promise<{ params?: string[] }> }
  ): Promise<Response>;
}

/** Where the site serves Nextly and the plugin, when not at the defaults. */
export interface WellKnownRouteOptions {
  /** Where the site mounts its Nextly handlers. Defaults to `/admin/api`. */
  apiRoute?: string;
  /** The plugin's own `path` option. Defaults to `/mcp`. */
  path?: string;
}

/**
 * What a route file exports. Functions, not methods: a route file takes them
 * apart, and neither reads `this`.
 */
export interface WellKnownRoute {
  GET: (request: Request) => Promise<Response>;
  OPTIONS: () => Response;
}

/**
 * What is kept back of the caller's headers: everything that says who is
 * signed in, since the documents are the same for everyone, and Nextly's own,
 * which would tell the handler to answer for another address. The rest is
 * passed on, for the site to tell who is calling, for its request limits.
 */
const isKeptBack = (name: string): boolean =>
  name === "cookie" || name === "authorization" || name.startsWith("x-nextly-");

/** Whether an answer is the document, or a refusal worth passing on as it is. */
function isPassedOn(status: number): boolean {
  return status === 200 || status === 304 || status === 429 || status >= 500;
}

/** Any page may read the documents, whatever headers it sends. */
function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET",
      "access-control-allow-headers": "*",
    },
  });
}

/** Ask the plugin for one document, at `address` under its own path. */
async function askPlugin(
  handlers: NextlyHandlers,
  options: WellKnownRouteOptions,
  request: Request,
  address: { readonly document: "server" | "resource"; readonly for?: string }
): Promise<Response> {
  const apiRoute = (options.apiRoute ?? "/admin/api").replace(/\/+$/, "");
  const route = `${options.path ?? "/mcp"}/oauth/metadata/${address.document}`;
  const url = new URL(`${apiRoute}${route}`, request.url);
  if (address.for !== undefined) url.searchParams.set("for", address.for);
  const headers = new Headers(
    [...request.headers].filter(([name]) => !isKeptBack(name))
  );
  const answer = await handlers.GET(new Request(url, { headers }), {
    params: Promise.resolve({ params: route.split("/").slice(1) }),
  });
  // Anything else means the plugin serves no such document here.
  return isPassedOn(answer.status)
    ? answer
    : new Response("Not found", { status: 404 });
}

/**
 * The route file at `app/.well-known/oauth-authorization-server/route.ts`.
 *
 * @experimental
 */
export function authorizationServerRoute(
  handlers: NextlyHandlers,
  options: WellKnownRouteOptions = {}
): WellKnownRoute {
  return {
    GET: request =>
      askPlugin(handlers, options, request, { document: "server" }),
    OPTIONS: preflight,
  };
}

/** Where apps ask for a protected resource's metadata, before its own path. */
const RESOURCE_PREFIX = "/.well-known/oauth-protected-resource";

/**
 * The route file at
 * `app/.well-known/oauth-protected-resource/[...path]/route.ts`. The plugin
 * answers only for the MCP endpoint's own path.
 *
 * @experimental
 */
export function protectedResourceRoute(
  handlers: NextlyHandlers,
  options: WellKnownRouteOptions = {}
): WellKnownRoute {
  return {
    GET: request => {
      const { pathname } = new URL(request.url);
      const at = pathname.indexOf(RESOURCE_PREFIX);
      return askPlugin(handlers, options, request, {
        document: "resource",
        for: at === -1 ? "" : pathname.slice(at + RESOURCE_PREFIX.length),
      });
    },
    OPTIONS: preflight,
  };
}
