/**
 * What every sign-in route is built from, and the questions each asks first.
 *
 * @module oauth/sign-in/serving
 */
import {
  currentSiteOrigin,
  NextlyError,
  type AiAppPasses,
  type PluginContext,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import { personAsking } from "../route-help";
import { siteHostsOf } from "../site-hosts";

import { connectState, mayConnect, type ConnectState } from "./access";
import type { SignInAddress } from "./address";
import type { AccessLevel } from "./ceiling";
import type { ClientCheckDeps } from "./client-check";
import { signInError } from "./errors";
import type { ConnectionsToEnd, SignInParts } from "./parts";

/** What the routes are built from. */
export interface SignInServing {
  readonly parts: SignInParts;
  /** The hostnames the MCP endpoint answers on. */
  readonly allowedHosts: readonly string[];
  /**
   * Where sign-in is served, known once the plugin has started; null on a
   * site with no configured address it can be served at.
   */
  readonly address: () => SignInAddress | null;
}

/**
 * Where sign-in is served, or the answer a site without it gives. Asked
 * first by every route, so a site with no address serves no part of it.
 */
export function addressOf(serving: SignInServing): SignInAddress {
  const address = serving.address();
  if (address === null) {
    throw NextlyError.notFound({
      logContext: {
        reason: "mcp-sign-in-no-address",
        hint: "set NEXT_PUBLIC_APP_URL to the https address the site is served on",
      },
    });
  }
  return address;
}

/** The passes core lends, or a fault: the plugin declares it needs them. */
export function passesOf(ctx: PluginContext): AiAppPasses {
  const passes = ctx.auth.aiAppPasses;
  if (passes === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "mcp-sign-in-without-passes" },
    });
  }
  return passes;
}

/** The site's own hosts, on which no app may publish or return. */
export function siteHostsFor(
  ctx: PluginContext,
  serving: SignInServing
): ReadonlySet<string> {
  return siteHostsOf(currentSiteOrigin(), [
    new URL(addressOf(serving).issuer).hostname,
    ...serving.allowedHosts,
    ...serving.parts.storageHosts(ctx),
  ]);
}

/** What checking an app needs, on this site. */
export function clientCheckDeps(
  ctx: PluginContext,
  serving: SignInServing
): ClientCheckDeps {
  return {
    fetchDocument: serving.parts.fetchDocument,
    siteHosts: siteHostsFor(ctx, serving),
    issuer: addressOf(serving).issuer,
  };
}

/**
 * The site's state, once it is open to AI apps.
 *
 * @throws `MCP_SIGN_IN_CLOSED` while AI access is off or agents are paused,
 *   saying which, and whether the person asking may change it;
 *   `MCP_SIGN_IN_TRY_AGAIN` where the site can't say
 */
async function openState(
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Extract<ConnectState, { open: true }>> {
  const state = await connectState(ctx, serving.parts.aiAccess);
  if (state.open) return state;
  if (state.reason === "unread") {
    throw signInError("MCP_SIGN_IN_TRY_AGAIN", "ai-access-unread");
  }
  throw signInError("MCP_SIGN_IN_CLOSED", `closed-${state.reason}`, {
    reason: state.reason,
    mayChange: (await ctx.caller?.can("manage", "ai-access")) === true,
  });
}

/** Who is answering for an app, and the most they may allow it. */
export interface Connecting {
  readonly userId: string;
  readonly highestLevel: AccessLevel;
}

/**
 * The most the person asking may allow an app, once they and the site may
 * connect one. Whoever can't is told why, and never of a no nobody gave: a
 * setting that can't be read lets nobody connect, and says to try again.
 *
 * @throws `MCP_SIGN_IN_NOT_ALLOWED` for a person who may not connect an app;
 *   `MCP_SIGN_IN_CLOSED` while AI access is off or agents are paused;
 *   `MCP_SIGN_IN_TRY_AGAIN` where either can't be read
 */
export async function mostAllowed(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<AccessLevel> {
  const may = await mayConnect(ctx, request, serving.parts.mayConnect);
  if (may === null) {
    throw signInError("MCP_SIGN_IN_TRY_AGAIN", "who-may-connect-unread");
  }
  if (!may) {
    throw signInError("MCP_SIGN_IN_NOT_ALLOWED", "person-may-not-connect");
  }
  return (await openState(ctx, serving)).highestLevel;
}

/**
 * The signed-in person answering for an app, once they may. Asked before the
 * request is read, and so before anything is fetched on their behalf.
 *
 * @throws `FORBIDDEN` for a caller that isn't a signed-in person, and what
 *   {@link mostAllowed} does
 */
export async function personConnecting(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Connecting> {
  const userId = personAsking(ctx, "connect an AI app");
  return { userId, highestLevel: await mostAllowed(request, ctx, serving) };
}

/**
 * End the pass of a connection the record holds as ended already. One that
 * can't be, or that another address of the site issued, is refused when it is
 * next used, so nothing waits for this.
 */
export async function endPass(
  ctx: PluginRouteContext,
  connectionId: string
): Promise<void> {
  try {
    await passesOf(ctx).end({ connectionId });
  } catch (error) {
    ctx.logger.warn("The pass of an AI app's ended connection still stands", {
      reason: "mcp-pass-end-failed",
      connectionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * End every connection of an app, at every address of the site: over from this
 * moment, however many there are, since the record says so.
 */
export async function endConnections(
  ctx: PluginRouteContext,
  serving: SignInServing,
  which: ConnectionsToEnd
): Promise<void> {
  for (const connectionId of await serving.parts.recorder.endAll(ctx, which)) {
    await endPass(ctx, connectionId);
  }
}
