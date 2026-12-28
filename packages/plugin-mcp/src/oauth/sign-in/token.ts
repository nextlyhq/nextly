/**
 * `POST <door>/oauth/token`: where an app exchanges its one-use code, and
 * later each refresh token, for new tokens.
 *
 * Core holds every rule about them: a code or refresh token works once, for
 * the client it was issued to, and the code only with the same return address
 * and the PKCE verifier; one presented wrongly or twice ends its connection.
 * This endpoint is OAuth's own form around that, in this order: the request
 * is read (`token-request.ts`), the site is open to AI apps, the attempt is
 * within the limits (`token-limits.ts`), the client is known and not blocked,
 * and only then is the credential given to core.
 *
 * An app is looked up in the table alone; nothing is fetched on an app's own
 * request. Nothing an app sent is logged.
 *
 * @module oauth/sign-in/token
 */
import type { AiAppPassTokens, PluginRouteContext } from "@nextlyhq/plugin-sdk";

import type { BlockedApp } from "../../blocks/blocked-apps";
import { appNameFacts } from "../audit-facts";
import { knownClient, type KnownApp } from "../registry";
import { auditOf } from "../route-help";

import { connectState, isPassingRefusal } from "./access";
import { tokenAnswer, tokenError, type TokenError } from "./answers";
import { SIGN_IN_AUDIT_KINDS } from "./audit";
import { blockState } from "./blocked";
import { addressOf, endBlocked, passesOf, type SignInServing } from "./serving";
import { admitTokenAttempt } from "./token-limits";
import { readTokenRequest, type TokenRequest } from "./token-request";

/** Answer an app's token request. */
export async function token(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Response> {
  const read = await readTokenRequest(request, addressOf(serving).resource);
  if (!read.ok) return tokenError(read.error);
  const { asked } = read;

  // Before a code or token is spent, so an app keeps it for when AI apps may
  // connect again.
  const { open } = await connectState(ctx, serving.parts.aiAccess);
  if (!open) return tokenError("temporarily_unavailable");

  const admission = await admitTokenAttempt(ctx.limits, request, asked);
  if (!admission.admitted) {
    return admission.reason === "too-often"
      ? tokenError("too_many_requests", admission.retryAfterMs)
      : tokenError("temporarily_unavailable");
  }
  const { attempt } = admission;

  let outcome: ExchangeOutcome;
  try {
    outcome = await exchange(request, ctx, serving, asked);
  } catch (error) {
    // The site's fault, never the caller's failure.
    await attempt.giveBack();
    throw error;
  }

  if (!outcome.ok) {
    if (outcome.error === "temporarily_unavailable") {
      await attempt.giveBack();
      return tokenError(outcome.error);
    }
    return tokenError(
      attempt.afterTooManyFailures ? "too_many_requests" : outcome.error
    );
  }
  await attempt.giveBack();
  const { tokens } = outcome;
  return tokenAnswer({
    accessToken: tokens.accessToken,
    expiresInSeconds: Math.max(
      0,
      Math.floor((tokens.accessTokenExpiresAt.getTime() - Date.now()) / 1000)
    ),
    refreshToken: tokens.refreshToken,
    // What the person allowed, whatever the app asked for: an app that asked
    // for more learns here that it has less.
    scope: tokens.scope ?? "",
  });
}

/** What an exchange came to. */
type ExchangeOutcome =
  | { readonly ok: true; readonly tokens: AiAppPassTokens }
  | { readonly ok: false; readonly error: TokenError };

const failed = (error: TokenError): ExchangeOutcome => ({ ok: false, error });

/** Give the credential to core, as the client it is presented by. */
async function exchange(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing,
  asked: TokenRequest
): Promise<ExchangeOutcome> {
  // A removed app is as unknown as one never seen.
  const app = await knownClient(ctx.db, asked.clientId);
  if (app === null) return failed("invalid_client");
  const passes = passesOf(ctx);
  const { credential, proof } = asked;
  const { clientId } = app;

  const block = await blockState(ctx, clientId);
  // Before the code or token is spent, so an app keeps it.
  if (block === "unknown") return failed("temporarily_unavailable");
  if (block !== null) {
    await finishBlock(ctx, serving, block);
    // And a pass that has no record.
    await passes.revoke(credential);
    return failed("invalid_grant");
  }

  if (asked.namesAnotherResource) {
    // Whoever holds this code isn't using it for what was consented to. A
    // refresh token is left as it is: core issues for its own resource alone.
    if (proof !== null) await passes.revoke(credential);
    return failed("invalid_target");
  }
  const answered =
    proof === null
      ? await passes.rotate(credential, { clientId })
      : await passes.issue(credential, { ...proof, clientId });
  if (answered.ok) {
    await notePickedUp(ctx, serving, answered);
    return { ok: true, tokens: answered };
  }
  // AI access was turned off meanwhile, or the person may not connect apps at
  // the moment. Told it is over, an app would throw away a token that works
  // again once that changes.
  if (isPassingRefusal(answered.reason)) {
    return failed("temporarily_unavailable");
  }
  if (answered.reason === "reused") {
    await recordReuse(
      request,
      ctx,
      app,
      proof === null
        ? SIGN_IN_AUDIT_KINDS.refreshReused
        : SIGN_IN_AUDIT_KINDS.codeReplayed
    );
  }
  return failed("invalid_grant");
}

/**
 * End what blocking the app couldn't, as the block would have, so that each
 * person it disconnects is counted by it.
 *
 * Anybody can name the app here, and gains nothing by it: only connections the
 * block was to end are ended, once that is done nothing is left to do, and the
 * request stands behind the token limits like any other. What is still left
 * doesn't change the answer.
 */
async function finishBlock(
  ctx: PluginRouteContext,
  serving: SignInServing,
  block: BlockedApp
): Promise<void> {
  try {
    await endBlocked(ctx, serving, block);
  } catch (error) {
    ctx.logger.error("A blocked AI app's connections can't be read", {
      reason: "mcp-block-connections-unread",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Note that the app has its tokens. Told at every renewal too, so one that
 * couldn't be noted is noted at the next, and never a reason to keep back
 * tokens core has already issued: the code they came from is spent.
 */
async function notePickedUp(
  ctx: PluginRouteContext,
  serving: SignInServing,
  { connectionId, passEndsAt }: AiAppPassTokens
): Promise<void> {
  try {
    await serving.parts.recorder.pickedUp(ctx, connectionId, passEndsAt);
  } catch (error) {
    ctx.logger.error("An AI app's connection can't be noted as picked up", {
      reason: "mcp-connection-not-noted",
      connectionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Record a code or refresh token presented a second time: one of its two
 * holders isn't the app, and core has ended the connection.
 */
async function recordReuse(
  request: Request,
  ctx: PluginRouteContext,
  app: KnownApp,
  kind: string
): Promise<void> {
  // Core keeps the caller's address and client from the request, and nothing
  // of its body, which holds what was presented.
  await auditOf(ctx).write({ kind, request, metadata: appNameFacts(app) });
}
