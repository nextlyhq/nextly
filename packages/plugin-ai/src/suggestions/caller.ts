import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";

/**
 * Who is asking to decide on a suggestion, as a route's caller says:
 *
 * - `person`: signed in with a session, as a person, with no API key;
 * - `api-key`: an API key, acting for its owner (`userId`);
 * - `principal`: a plugin-defined signed-in person, not staff;
 * - `none`: nobody signed in.
 *
 * Only a person may accept a suggestion; a key may produce suggestions and
 * dismiss those made for its owner, never accept one, whatever its grants.
 * An agent acting through its own pass reaches the site's operations, not
 * these routes.
 */
export type Decider =
  | { readonly kind: "person"; readonly userId: string }
  | { readonly kind: "api-key"; readonly userId: string }
  | { readonly kind: "principal" }
  | { readonly kind: "none" };

/** The decider a route's context names. */
export function deciderOf(ctx: PluginRouteContext): Decider {
  if (ctx.principal !== null) return { kind: "principal" };
  if (ctx.user === null || ctx.caller === null) return { kind: "none" };
  const userId = String(ctx.user.id);
  return ctx.caller.authMethod === "session"
    ? { kind: "person", userId }
    : { kind: "api-key", userId };
}
