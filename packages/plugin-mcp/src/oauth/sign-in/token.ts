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
 * The record of connections has the last word (`connections/recorder.ts`): the
 * tokens core gives for a connection that is ended there are never handed on,
 * and its pass is ended. That is how one ended at another address of the site,
 * whose passes core ends only for that address, is over at this one.
 *
 * An app is looked up in the table alone; nothing is fetched on an app's own
 * request. Nothing an app sent is logged: a line that names an app names it as
 * the site's own table does.
 *
 * @module oauth/sign-in/token
 */
import type { AiAppPassTokens, PluginRouteContext } from "@nextlyhq/plugin-sdk";

import { MOST_PER_APP } from "../../connections/recorder";
import { appNameFacts, auditValue } from "../audit-facts";
import { knownClient, type KnownApp } from "../registry";
import { auditOf } from "../route-help";

import { connectState, isPassingRefusal } from "./access";
import { tokenAnswer, tokenError, type TokenError } from "./answers";
import { SIGN_IN_AUDIT_KINDS } from "./audit";
import { blockState } from "./blocked";
import { addressOf, endPass, passesOf, type SignInServing } from "./serving";
import { admitTokenAttempt } from "./token-limits";
import {
  readTokenRequest,
  type RefusedAssertion,
  type TokenRequest,
} from "./token-request";

/** Answer an app's token request. */
export async function token(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Response> {
  const read = await readTokenRequest(request, addressOf(serving).resource);
  if (!read.ok) {
    if (read.asserted !== undefined) await logAssertion(ctx, read.asserted);
    return tokenError(read.error);
  }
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
      outcome.guess && attempt.afterTooManyFailures
        ? "too_many_requests"
        : outcome.error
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
  | {
      readonly ok: false;
      readonly error: TokenError;
      /**
       * Whether core didn't know the credential, or not from this client: what
       * a guess comes to, and all that too many failures keep back.
       */
      readonly guess: boolean;
    };

const failed = (error: TokenError, guess = false): ExchangeOutcome => ({
  ok: false,
  error,
  guess,
});

/**
 * Say in the log that a known app sent a signed assertion. No assertion is
 * checked here, so none may be taken as if it had been; the site's metadata
 * names no method but `none`, and this tells an app that uses another anyway.
 */
async function logAssertion(
  ctx: PluginRouteContext,
  { clientId, method }: RefusedAssertion
): Promise<void> {
  const app = clientId === null ? null : await knownClient(ctx.db, clientId);
  if (app === null) return;
  ctx.logger.warn("An AI app sent a client assertion, which was refused", {
    reason: "mcp-sign-in-client-assertion",
    clientId: app.clientId,
    app: app.name,
    method,
  });
}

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
    // Over already by the record, which the block ended.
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
    if (await isOver(request, ctx, serving, app, answered)) {
      await endPass(ctx, answered.connectionId);
      return failed("invalid_grant");
    }
    return { ok: true, tokens: answered };
  }
  // AI access was turned off meanwhile, or the person may not connect apps at
  // the moment. Told it is over, an app would throw away a token that works
  // again once that changes.
  if (isPassingRefusal(answered.reason)) {
    return failed("temporarily_unavailable");
  }
  if (answered.over !== undefined) {
    await noteOver(request, ctx, serving, {
      ...answered.over,
      presentedBy: app,
      reusedAs:
        answered.reason !== "reused"
          ? null
          : proof === null
            ? SIGN_IN_AUDIT_KINDS.refreshReused
            : SIGN_IN_AUDIT_KINDS.codeReplayed,
    });
  }
  // One that was good once is told so, however many failures came before: who
  // holds it learns nothing new, and its app would otherwise go on trying.
  return failed("invalid_grant", answered.reason === "invalid");
}

/**
 * Whether the record holds the connection of these tokens as ended, noting on
 * it that the app has them where it doesn't. A record that can't be asked is
 * never a reason to keep back tokens core has issued, since what they came
 * from is spent: the app would lose its connection over a moment's fault, and
 * the record is asked again at its next renewal and at the door.
 */
async function isOver(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing,
  app: KnownApp,
  tokens: AiAppPassTokens
): Promise<boolean> {
  const { connectionId } = tokens;
  try {
    const noted = await serving.parts.recorder.renewed(
      ctx,
      connectionId,
      tokens
    );
    if (noted === "first") {
      await endBeyondMost(request, ctx, serving, app, connectionId);
    }
    return noted === "ended";
  } catch (error) {
    ctx.logger.error("An AI app's connection can't be noted as renewed", {
      reason: "mcp-connection-not-noted",
      connectionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * End what the person has of the app beyond the most they may have, now that
 * one more was picked up, and record each on the audit log: they see an app
 * stop on one of their computers, and this says why.
 */
async function endBeyondMost(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing,
  app: KnownApp,
  connectionId: string
): Promise<void> {
  const ended = await serving.parts.recorder.endBeyondMost(ctx, connectionId);
  for (const { connectionId: id, userId } of ended) {
    // Each on its own: all of them are ended on record already, so one that
    // can't be written down keeps none of the others from it.
    try {
      await auditOf(ctx).write({
        kind: SIGN_IN_AUDIT_KINDS.replaced,
        targetUserId: userId,
        request,
        metadata: { ...appNameFacts(app), mostPerApp: MOST_PER_APP },
      });
    } catch (error) {
      ctx.logger.error(
        "An AI app's replaced connection isn't on the audit log",
        {
          reason: "mcp-connection-replaced-not-audited",
          connectionId: id,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }
    await endPass(ctx, id);
  }
}

/** A connection core found over, and how that was learnt. */
interface FoundOver {
  readonly connectionId: string;
  readonly userId: string;
  /** The client its pass was issued to. */
  readonly clientId: string;
  readonly endedNow: boolean;
  /** The app the request named, which may be another. */
  readonly presentedBy: KnownApp;
  /** The audit kind of a code or token presented twice; null for another end. */
  readonly reusedAs: string | null;
}

/**
 * Note on the record that core holds a connection as over, and on the audit
 * log, once, that a code or refresh token of it was presented a second time:
 * one of its two holders isn't the app, and core has ended the connection. The
 * row names the app the pass was issued to, and the one the request named
 * where that is another. Never a reason to answer the app differently.
 */
async function noteOver(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing,
  over: FoundOver
): Promise<void> {
  const { connectionId, reusedAs, presentedBy } = over;
  try {
    await serving.parts.recorder.ended(
      ctx,
      connectionId,
      reusedAs === null ? "pass-over" : "token-reused"
    );
    if (reusedAs === null || !over.endedNow) return;
    const isOwn = presentedBy.clientId === over.clientId;
    const app = isOwn ? presentedBy : await knownClient(ctx.db, over.clientId);
    // Core keeps the caller's address and client from the request, and nothing
    // of its body, which holds what was presented.
    await auditOf(ctx).write({
      kind: reusedAs,
      targetUserId: over.userId,
      request,
      metadata: {
        ...(app === null ? {} : appNameFacts(app)),
        ...(isOwn ? {} : { presentedAs: auditValue(presentedBy.clientId) }),
      },
    });
  } catch (error) {
    ctx.logger.error("An AI app's connection can't be noted as over", {
      reason: "mcp-connection-over-not-noted",
      connectionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
