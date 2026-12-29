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
import type { SignInParts } from "./parts";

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
 * @throws `MCP_SIGN_IN_CLOSED` while AI access is off or agents are paused
 */
export async function openState(
  ctx: PluginContext,
  serving: SignInServing
): Promise<Extract<ConnectState, { open: true }>> {
  const state = await connectState(ctx, serving.parts.aiAccess);
  if (state.open) return state;
  throw signInError("MCP_SIGN_IN_CLOSED", `closed-${state.reason}`, {
    reason: state.reason,
  });
}

/** What a person who may not connect an app is told. */
export function personMayNot(): NextlyError {
  return NextlyError.forbidden({
    logContext: { reason: "mcp-sign-in-person-may-not-connect" },
  });
}

/** Who is answering for an app, and the most they may allow it. */
export interface Connecting {
  readonly userId: string;
  readonly highestLevel: AccessLevel;
}

/**
 * The signed-in person answering for an app, once they and the site may
 * connect one. Asked before the request is read, and so before anything is
 * fetched on their behalf.
 *
 * @throws `FORBIDDEN` for a caller that isn't a signed-in person, or a person
 *   who may not connect an app; `MCP_SIGN_IN_CLOSED` while AI access is off
 *   or agents are paused
 */
export async function personConnecting(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Connecting> {
  const userId = personAsking(ctx, "connect an AI app");
  if (!(await mayConnect(ctx, request, serving.parts.mayConnect))) {
    throw personMayNot();
  }
  const { highestLevel } = await openState(ctx, serving);
  return { userId, highestLevel };
}

/**
 * End a connection: its pass first, and only then is it noted as ended, so
 * one whose pass couldn't be ended is still found the next time. `blockId`
 * names the block of its app that ends it, where one does.
 */
export async function endConnection(
  ctx: PluginRouteContext,
  serving: SignInServing,
  connectionId: string,
  blockId?: string
): Promise<void> {
  await passesOf(ctx).end({ connectionId });
  await serving.parts.recorder.ended(ctx, connectionId, blockId);
}

/** End every connection of the app with this client ID. */
export async function endConnectionsOf(
  ctx: PluginRouteContext,
  serving: SignInServing,
  clientId: string
): Promise<void> {
  const { recorder } = serving.parts;
  for (const connectionId of await recorder.connectionsOf(ctx, clientId)) {
    await endConnection(ctx, serving, connectionId);
  }
}

/**
 * End every connection of a blocked app that can be ended, in the name of its
 * block: one that can't doesn't keep the rest. Answers how many are left.
 * Whoever read the block a while ago may call it: once the block is lifted it
 * ends nothing, and never a connection made since.
 */
export async function endBlocked(
  ctx: PluginRouteContext,
  serving: SignInServing,
  blockId: string
): Promise<number> {
  let left = 0;
  const { recorder } = serving.parts;
  for (const id of await recorder.connectionsUnder(ctx, blockId)) {
    try {
      await endConnection(ctx, serving, id, blockId);
    } catch (error) {
      left += 1;
      ctx.logger.error("A blocked AI app's connection can't be ended", {
        reason: "mcp-block-end-failed",
        connectionId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return left;
}
