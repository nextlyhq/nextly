/**
 * The routes plugins contribute, as declared operations for the REST API's document: each with its
 * method, its path as it is served (`/plugins/<plugin><path>` or its root path), its plugin and
 * mount, its auth mode as declared, and what its plugin describes of its body and answer.
 *
 * A route's auth mode maps onto the operations' own: a public route is public; a fixed permission
 * is that permission, its slug written back exactly; a permission decided at request time, or a
 * route that checks its caller itself, is checked when called, behind a signed-in caller; a route
 * asking only for a signed-in caller is that; and one serving a plugin's own kind of person is
 * that kind's. A root route is answered only where core declines the path, so one whose every
 * request a core operation answers first is never reached, and is left out
 * (`coreOperationShadowedBy`, which route collection warns of too).
 *
 * @module api/rest-operations/plugin-operations
 * @experimental
 */
import { parsePermissionSlug } from "../../plugins/routes/permission-slug";
import type { RegisteredRoute } from "../../plugins/routes/route-registry";
import type { PluginRoute } from "../../plugins/routes/route-types";

import { DECLARED_OPERATIONS } from "./declared";
import { isValueSegment } from "./match";
import type { DeclaredOperation, RestAuth } from "./operation";

/** The part of a registered route this module reads: what it answers, where, and how. */
export type DocumentedRoute = Pick<
  RegisteredRoute,
  "pluginName" | "method" | "fullPath" | "mount" | "route"
>;

/** A route's auth mode, as the operations name theirs. */
export function pluginRouteAuth(route: PluginRoute): RestAuth {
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
    return { kind: "permission", action, target: resource };
  }
  if (route.requiredPermission !== undefined || route.checksAccess === true) {
    return { kind: "checked-when-called", signedIn: true };
  }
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
 * The core operation a plugin route never reaches, or undefined: a root route on the admin's API
 * whose every request a core operation of its method answers first, a root route being asked
 * only where core declines the path. At exactly a core path, and also at a word where core takes
 * a value (`/collections/special/entries` beside `/collections/:collectionName/entries`), which
 * core reads as that value. A value where core has a word answers what core declines, and is not
 * one.
 */
export function coreOperationShadowedBy(
  route: Pick<DocumentedRoute, "method" | "fullPath" | "mount">
): DeclaredOperation | undefined {
  if (route.mount !== "root") return undefined;
  const path = segmentsOf(route.fullPath);
  return DECLARED_OPERATIONS.find(
    operation =>
      operation.verb === route.method &&
      (operation.mounts === undefined || operation.mounts.includes("gated")) &&
      covers(operation, path)
  );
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
    plugin: { name: route.pluginName, mount: route.mount },
    ...(describe?.body === undefined ? {} : { bodySchema: describe.body }),
    ...(describe?.response === undefined
      ? {}
      : { answerSchema: describe.response }),
  };
}

/**
 * The operations of the routes plugins contribute, each once, in the order given, leaving out a
 * root route core always answers before it.
 */
export function pluginOperationsOf(
  routes: readonly DocumentedRoute[]
): DeclaredOperation[] {
  return routes
    .filter(route => coreOperationShadowedBy(route) === undefined)
    .map(operationOf);
}
