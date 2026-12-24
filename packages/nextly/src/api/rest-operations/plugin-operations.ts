/**
 * The routes plugins contribute, as declared operations for the REST API's document: each with its
 * method, its path as it is served (`/plugins/<plugin><path>` or its root path), its plugin and
 * mount, its auth mode as declared, and what its plugin describes of its body and answer.
 *
 * A route's auth mode maps onto the operations' own: a public route is public; a fixed permission
 * is that permission, its slug written back exactly; a permission decided at request time, or a
 * route that checks its caller itself, is checked when called, behind a signed-in caller; a route
 * asking only for a signed-in caller is that; and one serving a plugin's own kind of person is
 * that kind's. A write carrying a cookie is held to this site as the route says: by a CSRF token,
 * by its origin, or refused, a key being the only way to write (`routeCsrfModeOf`).
 *
 * Three kinds of route are left out. One that declares nothing of what reaching it takes, which
 * every caller is refused; a root route whose every request core answers first, a root route
 * being answered only where core declines the path (`coreAnswersFirst`); and a root route at an
 * address a core operation of its method holds on another mount, since the document holds one
 * operation of a method at a path (`coreHoldsAddressOf`). Route collection warns of the last two.
 *
 * @module api/rest-operations/plugin-operations
 * @experimental
 */
import { parsePermissionSlug } from "../../plugins/routes/permission-slug";
import {
  routeCsrfModeOf,
  routeDeclaresAccess,
} from "../../plugins/routes/route-options";
import type { RegisteredRoute } from "../../plugins/routes/route-registry";
import type { PluginRoute } from "../../plugins/routes/route-types";
import { parseRestRoute } from "../../route-handler/route-parser";

import { DECLARED_OPERATIONS } from "./declared";
import { isValueSegment } from "./match";
import { documentAddressOf } from "./openapi";
import type { DeclaredOperation, RestAuth } from "./operation";

/** The part of a registered route this module reads: what it answers, where, and how. */
export type DocumentedRoute = Pick<
  RegisteredRoute,
  "pluginName" | "method" | "fullPath" | "mount" | "route"
>;

/** A route's auth mode, as the operations name theirs. */
function pluginRouteAuth(route: PluginRoute): RestAuth {
  if (route.public === true) return { kind: "public" };
  if (route.principal !== undefined) {
    return {
      kind: "principal",
      principal: route.principal.kind,
      required: route.principal.required !== false,
    };
  }
  if (typeof route.requiredPermission === "string") {
    const { action, resource } = parsePermissionSlug(route.requiredPermission);
    return {
      kind: "permission",
      action,
      target: resource,
      declared: route.requiredPermission,
    };
  }
  if (route.requiredPermission !== undefined || route.checksAccess === true) {
    return { kind: "checked-when-called", signedIn: true };
  }
  // Only `siteWide: false` is left: a route declaring nothing is not documented (`pluginOperationsOf`).
  return { kind: "signed-in" };
}

/** A served path's segments, as an operation's path names them (`:name` for a value). */
function segmentsOf(fullPath: string): string[] {
  return fullPath.split("/").filter(segment => segment !== "");
}

/**
 * Whether a core path answers every request `path` would: as long (or shorter, where core takes
 * further segments), and at each place a value, which takes any word, or the same word. A value
 * where core has a word takes words core declines, and is not covered.
 */
function covers(core: DeclaredOperation, path: readonly string[]): boolean {
  const lengthMatches =
    core.trailing === true
      ? path.length >= core.path.length
      : path.length === core.path.length;
  return (
    lengthMatches &&
    core.path.every(
      (part, index) => isValueSegment(part) || part === path[index]
    )
  );
}

/**
 * What in core answers every request a plugin route would, named, or undefined: a root route on
 * the admin's API is asked only where core declines the path. Asked of the entry points' own rows
 * (the general router's, the auth router's, the media routes' and the health check's): a word
 * where core takes a value (`/collections/special/entries`) is core's, and a value where core has
 * a word (`/collections/:x/stats`) takes words core declines, and is the route's. A path of words
 * alone is asked of the general router too, as the request pipeline asks it, since its older
 * branches (`/roles`, `/users`, ...) have no rows. A path with a value in it is not: which words
 * those branches take is theirs alone to say (`/webhooks/drain` declines a PATCH that
 * `/webhooks/:id` takes), so no word asked in its place answers for every other.
 */
export function coreAnswersFirst(
  route: Pick<DocumentedRoute, "method" | "fullPath" | "mount">
): string | undefined {
  if (route.mount !== "root") return undefined;
  const path = segmentsOf(route.fullPath);
  const declared = DECLARED_OPERATIONS.find(
    operation =>
      operation.verb === route.method &&
      (operation.mounts === undefined || operation.mounts.includes("gated")) &&
      covers(operation, path)
  );
  if (declared !== undefined) return declared.id;
  if (path.some(isValueSegment)) return undefined;
  // The router's own test of whether it serves a request, before the root routes are asked.
  const parsed = parseRestRoute(path, route.method);
  return parsed.service && parsed.operation && parsed.method
    ? `${parsed.service} ${parsed.operation}`
    : undefined;
}

/**
 * The core operation of a root route's method at its address in the document, on another mount,
 * named, or undefined: core's `GET /health` is served on the site's public API alone, so a root
 * `GET /health` answers on the admin's, but the document holds one operation of a method at a
 * path (`documentAddressOf`), and core's keeps it.
 */
export function coreHoldsAddressOf(
  route: Pick<DocumentedRoute, "method" | "fullPath" | "mount">
): string | undefined {
  if (route.mount !== "root") return undefined;
  const address = documentAddressOf({
    verb: route.method,
    path: segmentsOf(route.fullPath),
  });
  return DECLARED_OPERATIONS.find(
    operation => documentAddressOf(operation) === address
  )?.id;
}

/** How a write to the route carrying a cookie is held to this site, where any check applies. */
function pluginRouteCsrf(
  route: DocumentedRoute
): { csrf: "token" | "origin" | "refuse" } | Record<string, never> {
  const mode = routeCsrfModeOf(route.route, route.method, "cookie");
  return mode === "none" ? {} : { csrf: mode };
}

/** One plugin route as a declared operation. */
function operationOf(route: DocumentedRoute): DeclaredOperation {
  const { describe } = route.route;
  return {
    id: `${route.pluginName} ${route.method} ${route.fullPath}`,
    verb: route.method,
    path: segmentsOf(route.fullPath),
    summary:
      describe?.summary ??
      `${route.method} ${route.fullPath}, contributed by the ${route.pluginName} plugin.`,
    auth: pluginRouteAuth(route.route),
    envelope: "unspecified",
    // A plugin's route is as settled as its plugin, which the route does not say.
    stability: "experimental",
    plugin: {
      name: route.pluginName,
      mount: route.mount,
      ...pluginRouteCsrf(route),
    },
    ...(describe?.body === undefined ? {} : { bodySchema: describe.body }),
    ...(describe?.response === undefined
      ? {}
      : { answerSchema: describe.response }),
  };
}

/**
 * The operations of the routes plugins contribute, each once, in the order given, leaving out a
 * route that declares nothing of what reaching it takes, which is refused to every caller
 * (`routeDeclaresAccess`, the dispatcher's own test); a root route core always answers first; and
 * a root route at an address a core operation of its method holds.
 */
export function pluginOperationsOf(
  routes: readonly DocumentedRoute[]
): DeclaredOperation[] {
  return routes
    .filter(
      route =>
        routeDeclaresAccess(route.route) &&
        coreAnswersFirst(route) === undefined &&
        coreHoldsAddressOf(route) === undefined
    )
    .map(operationOf);
}
