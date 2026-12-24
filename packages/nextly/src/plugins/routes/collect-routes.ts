import {
  coreAnswersFirst,
  coreHoldsAddressOf,
} from "../../api/rest-operations/plugin-operations";
import { getNextlyLogger } from "../../observability/logger";
import type { PluginDefinition } from "../plugin-context";
import { collectPrincipalKinds } from "../principals/registry";

import { rootMountUnreachableReason } from "./root-mount-reach";
import {
  routeCollisionError,
  routeInvalidMountError,
  routeInvalidOptionsError,
  routeInvalidPathError,
  routeUnreachableRootError,
} from "./route-error";
import { validateRouteOptions } from "./route-options";
import { pluginRouteFullPath } from "./route-path";
import { literalCount, patternsOverlap, splitPath } from "./route-pattern";
import type { PluginRoute, PluginRouteMount } from "./route-types";

/** A route collected from a plugin, namespaced and ready to register. */
export interface CollectedRoute {
  pluginName: string;
  method: PluginRoute["method"];
  /** The plugin-declared path (within its namespace). */
  path: string;
  /** Where it answers: `/plugins/<pluginName><path>`, or `<path>` when rooted. */
  fullPath: string;
  route: PluginRoute;
}

/**
 * Every mount a route may declare.
 *
 * Spelled once here and compared against, rather than asked as
 * `mount === "plugin" || mount === "root"`, so adding a third mount to the
 * union makes this fail to compile instead of silently rejecting it.
 */
const MOUNTS = [
  "plugin",
  "root",
] as const satisfies readonly PluginRouteMount[];

/** A pattern already claimed, kept whole so overlap can be asked of the pair. */
interface ClaimedPattern {
  method: PluginRoute["method"];
  /** Which pass would match it. Two mounts are never matched together. */
  mount: PluginRouteMount;
  segments: string[];
  literals: number;
  owner: string;
}

/** The root routes already warned of in this process, so each is said once. */
const warnedShadowed = new Set<string>();

/**
 * Warns, once a route, of a root route the REST API's document leaves out though the route is
 * kept: one whose every request core answers first (`coreAnswersFirst`), which is never reached;
 * and one at an address a core operation of its method holds on another mount
 * (`coreHoldsAddressOf`), which is reached but cannot be listed. A warning, not a refusal: a
 * plugin may declare it ahead of a core route it means to replace.
 */
function warnIfCoreAnswersFirst(
  pluginName: string,
  method: PluginRoute["method"],
  fullPath: string,
  mount: PluginRouteMount
): void {
  const key = `${pluginName} ${method} ${fullPath}`;
  if (warnedShadowed.has(key)) return;
  const answered = coreAnswersFirst({ method, fullPath, mount });
  const held =
    answered === undefined
      ? coreHoldsAddressOf({ method, fullPath, mount })
      : undefined;
  if (answered === undefined && held === undefined) return;
  warnedShadowed.add(key);
  const declared = `Plugin "${pluginName}" declares a root route ${method} ${fullPath}`;
  getNextlyLogger().warn(
    answered === undefined
      ? {
          kind: "plugin-route-unlisted",
          message: `${declared}, which the REST API's document cannot list: core's ${held} holds that method and path, on another mount.`,
        }
      : {
          kind: "plugin-route-shadowed-by-core",
          message: `${declared}, which core answers first (${answered}), so it is never reached.`,
        }
  );
}

/**
 * Refuse a path this route could not answer on, before it is registered.
 *
 * A leading slash is the shape every path needs, and the mount has to be one
 * the matcher will ask for. A ROOT path additionally has to sit somewhere the
 * root pass is consulted, which `root-mount-reach` decides.
 */
function assertPathUsable(pluginName: string, route: PluginRoute): void {
  if (!route.path.startsWith("/")) {
    throw routeInvalidPathError(pluginName, route.path);
  }
  // Checked rather than trusted to the type, because a plugin authored in
  // JavaScript reaches here unchecked. Everything downstream then disagrees
  // about the value: the path builder reads anything but "root" as namespaced,
  // the registry keeps the typo, and the matcher asks for neither.
  if (route.mount !== undefined && !MOUNTS.includes(route.mount)) {
    throw routeInvalidMountError(pluginName, route.path, route.mount);
  }
  if (route.mount !== "root") return;
  const unreachable = rootMountUnreachableReason(route.path);
  if (unreachable !== null) {
    throw routeUnreachableRootError(pluginName, route.path, unreachable);
  }
}

/**
 * Refuse a pattern another plugin's already answers for.
 *
 * Compared with the matcher's own overlap rule rather than a hash of the path,
 * which cannot express a relationship between two patterns: `/x/:id/end` and
 * `/x/fixed/:tail` share neither text nor shape and both answer `/x/fixed/end`.
 *
 * Overlapping alone is not a collision. `/items/count` beside `/items/:id`
 * overlaps and is an ordinary pair, because the matcher prefers the pattern
 * with more literals. It is a collision when they overlap AND carry the same
 * number of literals, which is exactly when that tie-break has nothing to
 * choose on and registration order decides.
 *
 * Asked WITHIN one mount, because that is the only place the ambiguity can
 * arise: the registry matches each pass separately, so two patterns under
 * different mounts never compete for one request even when they overlap.
 * `/plugins/foo/bar/:id` and a root `/:scope/foo/bar/baz` do overlap, and
 * refusing that pair at boot would reject a root route that answers
 * `/custom/foo/bar/baz` perfectly well and never contests the namespaced pass.
 */
function assertUnclaimed(
  seen: readonly ClaimedPattern[],
  claim: ClaimedPattern,
  fullPath: string
): void {
  const clash = seen.find(
    other =>
      other.method === claim.method &&
      other.mount === claim.mount &&
      other.literals === claim.literals &&
      patternsOverlap(other.segments, claim.segments)
  );
  if (clash !== undefined) {
    throw routeCollisionError(claim.method, fullPath, [
      clash.owner,
      claim.owner,
    ]);
  }
}

/**
 * Pure fold of every ENABLED plugin's `contributes.routes` into namespaced,
 * collision-checked routes. Disabled plugins (`enabled: false`) skip
 * behavior, routes included, while their schema is still applied.
 *
 * Every refusal it raises is built in `route-error.ts`, whose `isRouteError`
 * recognises each of them, so a caller deciding what a throw means asks that
 * rather than a list repeated here, which is how the reachability refusal
 * came to be unhandled.
 */
export function collectPluginRoutes(
  plugins: PluginDefinition[]
): CollectedRoute[] {
  const collected: CollectedRoute[] = [];
  const seen: ClaimedPattern[] = [];
  // Every enabled plugin's kinds, from the same fold resolution publishes, so
  // a route can name a kind only if recognition will find one by that name.
  const kinds = collectPrincipalKinds(plugins);

  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    for (const route of plugin.contributes?.routes ?? []) {
      assertPathUsable(plugin.name, route);
      // Before the route is registered. An option that cannot mean what it
      // says — a raw body on a method with no body, a rate-limit mode that
      // does not exist, a CSRF opt-out on a public route — would otherwise
      // look like a decision the route does not carry out.
      const optionProblem = validateRouteOptions(route);
      if (optionProblem) {
        throw routeInvalidOptionsError(
          plugin.name,
          route.method,
          route.path,
          optionProblem
        );
      }
      // Refused here rather than left to answer every request 401: a kind
      // nobody registers recognises nobody, so the route could never serve
      // anyone, and a misspelt kind would look like a sign-in that fails.
      if (route.principal !== undefined && !kinds.has(route.principal.kind)) {
        throw routeInvalidOptionsError(
          plugin.name,
          route.method,
          route.path,
          `principal names the kind ${JSON.stringify(route.principal.kind)}, which no enabled plugin registers`
        );
      }
      // Resolved once, so the claim is checked against the same mount the
      // registry will file it under.
      const mount = route.mount ?? "plugin";
      const fullPath = pluginRouteFullPath(plugin.name, route.path, mount);
      warnIfCoreAnswersFirst(plugin.name, route.method, fullPath, mount);
      const segments = splitPath(fullPath);
      const claim: ClaimedPattern = {
        method: route.method,
        mount,
        segments,
        literals: literalCount(segments),
        owner: plugin.name,
      };
      assertUnclaimed(seen, claim, fullPath);
      seen.push(claim);
      collected.push({
        pluginName: plugin.name,
        method: route.method,
        path: route.path,
        fullPath,
        route,
      });
    }
  }

  return collected;
}
