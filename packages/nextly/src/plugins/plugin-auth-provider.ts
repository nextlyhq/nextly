/**
 * The one `ctx.auth` every plugin context shares.
 *
 * Built once per process rather than per context, because `runPluginRoute`
 * spreads the base context on every request and a per-context instance would
 * rebuild the auth router dependencies on each one.
 *
 * Its dependencies resolve on FIRST CALL, not at construction: contexts are
 * built while services are still being registered, and asking for the auth
 * router then would fail on a container that is not ready yet.
 *
 * @module plugins/plugin-auth-provider
 * @since 1.0.0
 */
import {
  aiAppAudiences,
  createAiAppPasses,
} from "../auth/cli-credentials/ai-app-passes";
import {
  createPluginAuthApi,
  readCurrentSession,
  type CompleteLoginDeps,
  type PluginAuthApi,
} from "../auth/plugin-auth-api";
import { NextlyError } from "../errors/nextly-error";
import { env } from "../shared/lib/env";
import { processGlobal } from "../shared/process-global";

import {
  bootNameOf,
  NO_PLUGIN_GRANTS,
  type PluginGrants,
} from "./plugin-consent";
import type { PluginDefinition } from "./plugin-context";
import { pluginAdminSlug } from "./plugin-slug";

/**
 * What the provider keeps, one per process (see {@link processGlobal}): the boot
 * registers the resolver, and a request in any copy of this module uses it.
 */
const state = processGlobal("pluginAuth", () => ({
  memoized: undefined as PluginAuthApi | undefined,
  /**
   * How the provider reaches the auth router dependencies.
   *
   * Injected rather than imported so this module does not depend on the DI
   * container, which depends on the plugin context in turn.
   */
  resolveDeps: undefined as (() => CompleteLoginDeps) | undefined,
  /**
   * The dependencies the resolver built, kept until the resolver changes.
   *
   * Building them assembles every plugin context, the hook registries and the
   * served auth UI, and doing that on every `completeLogin` and `currentUser`
   * call made the cheapest question — who is signed in — pay for all of it.
   */
  resolvedDeps: undefined as CompleteLoginDeps | undefined,
  /**
   * The audiences each plugin's AI-app door registered at this boot: one
   * audience belongs to one plugin. Started again with each boot.
   */
  audiences: aiAppAudiences(),
}));

/** Register how to build the auth dependencies. Called once, during boot. */
export function setPluginAuthDepsResolver(
  resolver: () => CompleteLoginDeps
): void {
  state.resolveDeps = resolver;
  // A new resolver means the container was rebuilt, so both memos describe
  // the previous one. Dropped here rather than left for the next reload, or
  // hooks added by a config reload would never apply.
  state.memoized = undefined;
  state.resolvedDeps = undefined;
  // A new boot: each plugin's door registers its audiences again in `init`.
  state.audiences = aiAppAudiences();
}

/**
 * End audience registration for this boot, once every plugin's `init` has
 * run: from here `registerAudience` throws, so the doors a boot serves are
 * the ones it started with. A new boot starts a new, open registry.
 */
export function closeAiAppAudiences(): void {
  state.audiences.close();
}

/** Drop the memos so the next call rebuilds. Used when the config reloads. */
export function resetPluginAuthApi(): void {
  state.memoized = undefined;
  state.resolvedDeps = undefined;
}

/** The auth dependencies, built on first use and kept until the boot changes. */
function resolvedDeps(): CompleteLoginDeps {
  if (!state.resolveDeps) {
    throw NextlyError.internal({
      logContext: {
        reason:
          "ctx.auth was used before the auth router was available; this is " +
          "a boot-order problem in Nextly rather than in the plugin",
      },
    });
  }
  state.resolvedDeps ??= state.resolveDeps();
  return state.resolvedDeps;
}

/** The shared `ctx.auth`. */
export function getPluginAuthApi(): PluginAuthApi {
  if (!state.memoized) state.memoized = createPluginAuthApi(resolvedDeps);
  return state.memoized;
}

/**
 * `ctx.auth` for one plugin: the shared instance, with `completeLogin` held to
 * what the boot granted it.
 *
 * Finishing a login mints a session for whatever account the plugin names,
 * so it is a reach an operator must be able to see before installing the
 * plugin. Two rules make it one:
 *
 * - The boot must have granted the plugin the login capability. `grants` is
 *   the verdict decided once, when the boot resolved the plugin list, from
 *   the manifest as it stood and the app's `auth.loginPlugins` listing. The
 *   live definition is NOT read here: `init` runs as a method on it, so a
 *   plugin that booted without the capability could flip its own flag on and
 *   then call. `ctx.db.raw` is held to its grant the same way.
 * - The grant check answers to the name the boot resolved, snapshotted here
 *   beside the prefix, not to `plugin.name` reread at call time: the same
 *   method call could rename an unlisted plugin onto a listed one and borrow
 *   its grant. The snapshot and the verdict travel together.
 * - The strategy name must be the plugin's own slug, a colon, and a name for
 *   the method. The audit rows record the strategy, and it travels in the
 *   pending token through a second factor, so this is what says WHICH plugin
 *   signed someone in, and how. It also means a plugin cannot record its login
 *   as `password`, which both disguised it and switched the password lockout
 *   back on. A bare `slug:` names the plugin but no method, so a plugin with
 *   two ways in could not be told apart on the rows; it is refused too.
 *
 * `aiAppPasses` is there only for a plugin the boot recorded as declaring
 * `capabilities.auth.aiAppPasses` and listed in `auth.aiAppPassPlugins`,
 * read from the same verdict for the same reason: a plugin that booted
 * without it cannot turn it on in `init`. `aiAccess` comes with it.
 *
 * A context built outside a boot holds no verdict (`NO_PLUGIN_GRANTS`), so it
 * holds no grant either. Built per context and cheap: the shared instance is
 * looked up on each call, so a config reload that rebuilds it is picked up.
 */
export function getPluginAuthApiFor(
  plugin: PluginDefinition,
  grants: PluginGrants = NO_PLUGIN_GRANTS
): PluginAuthApi {
  // The boot-time name, recorded when the grants were decided: `init`
  // mutates the definition in place, so a name read from it at call time
  // would be whatever the plugin made it.
  const pluginName = bootNameOf(plugin);
  const prefix = `${pluginAdminSlug(pluginName)}:`;
  // The site's settings as they are now: resolved and read on each call.
  const siteSetting = <K extends "aiAccess" | "mayConnectAIApps">(name: K) => {
    const read = resolvedDeps()[name];
    if (!read) {
      throw NextlyError.internal({
        logContext: { reason: "ai-access-without-site", name },
      });
    }
    return read;
  };
  const aiAccess = async () => siteSetting("aiAccess")();
  const aiAppPasses =
    grants.aiAppPasses?.includes(pluginName) === true
      ? createAiAppPasses({
          plugin: pluginName,
          credentials: () => {
            const credentials = resolvedDeps().aiAppCredentials;
            if (!credentials) {
              throw NextlyError.internal({
                logContext: { reason: "ai-app-passes-without-credentials" },
              });
            }
            return credentials();
          },
          // The read `ctx.auth.currentUser` makes, with the epoch the session
          // was signed at, from the same verified token.
          currentSession: request => readCurrentSession(resolvedDeps, request),
          verifyCsrf: request => getPluginAuthApi().verifyCsrf(request),
          audiences: () => state.audiences,
          // The configured address only: never a request's Host, nor a host
          // platform's production address.
          siteOrigin: () => env.NEXT_PUBLIC_APP_URL ?? null,
          aiAccess,
          mayConnect: async userId => siteSetting("mayConnectAIApps")(userId),
        })
      : undefined;
  return {
    ...(aiAppPasses === undefined ? {} : { aiAppPasses, aiAccess }),
    currentUser: request => getPluginAuthApi().currentUser(request),
    verifyCsrf: request => getPluginAuthApi().verifyCsrf(request),
    // Async, so a refusal arrives as a rejected promise like every other
    // outcome of this call rather than as a synchronous throw.
    completeLogin: async (userId, opts) => {
      // Programming errors in the plugin, not login outcomes, so they throw
      // where the author sees them rather than redirecting a person to a
      // generic failure.
      if (!grants.login.includes(pluginName)) {
        throw NextlyError.forbidden({
          logContext: {
            reason: "plugin-login-undeclared",
            plugin: pluginName,
            hint: "declare capabilities.auth.login and be listed in auth.loginPlugins to call ctx.auth.completeLogin",
          },
        });
      }
      // Longer than the prefix as well as starting with it: the part after
      // the colon is the method's name, and an empty one is no name. What the
      // name may contain is the shared rule's, applied once the call reaches
      // the shared instance.
      if (
        typeof opts?.strategy !== "string" ||
        !opts.strategy.startsWith(prefix) ||
        opts.strategy.length === prefix.length
      ) {
        throw NextlyError.validation({
          errors: [
            {
              path: "strategy",
              code: "INVALID",
              message: `A plugin's strategy name must be "${prefix}" followed by a name for the method.`,
            },
          ],
          logContext: { plugin: pluginName },
        });
      }
      return getPluginAuthApi().completeLogin(userId, opts);
    },
  };
}
