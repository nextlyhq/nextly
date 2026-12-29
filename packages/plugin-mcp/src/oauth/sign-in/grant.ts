/**
 * `POST <door>/oauth/grant`: the person's answer.
 *
 *   { request, decision: "allow", ceiling: { level, collections? }, details }
 *   { request, decision: "deny" }
 *
 * Either way it answers `{ redirectTo }`, the app's return address with its
 * answer, which the consent page opens. A request takes one answer.
 *
 * Everything is checked before the request is spent, so an answer refused for
 * something the person can put right leaves the request to be answered again.
 * Spending it is one write only one answer can win, and it comes before
 * anything is made. An allowed app is then recorded first and given its pass
 * second, so no pass stands without a record. What may have changed while the
 * pass was being made is asked once it stands: an app removed or blocked then,
 * or connected again, found no pass to end. The connections it replaces end last.
 * Whatever stops this part way takes the pass and its record back, since the
 * app is never given the code.
 *
 * @module oauth/sign-in/grant
 */
import { randomUUID } from "node:crypto";

import {
  NextlyError,
  respondAction,
  type AiAppPassRefusal,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { knownClient, noteConnected } from "../registry";
import { jsonBody } from "../route-help";

import { PASSING_REFUSAL } from "./access";
import type { SignInAddress } from "./address";
import { returnToApp } from "./answers";
import type { AuthorizeRequest } from "./authorize-request";
import { refuseBlocked } from "./blocked";
import {
  CEILING_SCHEMA,
  isWithinLevel,
  type AccessCeiling,
  type AccessLevel,
} from "./ceiling";
import { checkClient, type CheckedClient } from "./client-check";
import { MAX_HANDLE_LENGTH } from "./consent-request";
import { signInError } from "./errors";
import { readRequest, spendRequest } from "./request-handle";
import { scopeOfLevel } from "./scopes";
import {
  addressOf,
  clientCheckDeps,
  endConnection,
  openState,
  passesOf,
  personConnecting,
  personMayNot,
  type SignInServing,
} from "./serving";

/** The answer's body; anything else in it is refused. */
const ANSWER = z.discriminatedUnion("decision", [
  z.strictObject({
    request: z.string().min(1).max(MAX_HANDLE_LENGTH),
    decision: z.literal("allow"),
    ceiling: CEILING_SCHEMA,
    details: z.string().max(64).nullable(),
  }),
  z.strictObject({
    request: z.string().min(1).max(MAX_HANDLE_LENGTH),
    decision: z.literal("deny"),
  }),
]);

/** Take the person's answer to a sign-in request. */
export async function grant(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Response> {
  const address = addressOf(serving);
  const { userId, highestLevel } = await personConnecting(
    request,
    ctx,
    serving
  );

  // Read from a copy: core reads the request again to found the pass on it.
  const answer = ANSWER.safeParse(await jsonBody(request.clone()));
  if (!answer.success) {
    throw NextlyError.validation({
      errors: answer.error.issues.map(issue => ({
        path: issue.path.join("."),
        code: "INVALID_INPUT",
        message:
          "Send the request and a decision, and to allow, what is allowed and the details shown.",
      })),
    });
  }
  const { secrets } = ctx.security;
  const held = await readRequest(secrets, answer.data.request, userId);
  if (held === null) throw signInError("MCP_SIGN_IN_EXPIRED", "expired");
  const client = await checkClient(
    ctx,
    clientCheckDeps(ctx, serving),
    held.request,
    userId
  );
  if (answer.data.decision === "allow") {
    refuseUnlessOffered(client, answer.data, highestLevel);
  }

  if (!(await spendRequest(secrets, answer.data.request))) {
    throw signInError("MCP_SIGN_IN_EXPIRED", "answered-meanwhile");
  }

  // An app told of its own mistake is told that, whatever was decided.
  const { asked } = held.request;
  if (!asked.ok || answer.data.decision === "deny") {
    const error = asked.ok ? "access_denied" : asked.error;
    return respondAction("The app was told it isn't connected.", {
      redirectTo: returnToApp(held.request, { error }, address.issuer),
    });
  }

  const code = await connect(request, ctx, serving, {
    address,
    userId,
    client,
    asked: held.request,
    codeChallenge: asked.codeChallenge,
    ceiling: answer.data.ceiling,
  });
  return respondAction("The app is connected.", {
    redirectTo: returnToApp(held.request, { code }, address.issuer),
  });
}

/**
 * Refuse to allow what the person wasn't shown or can't give: details that
 * changed since the page read them, or a level above the one offered.
 */
function refuseUnlessOffered(
  client: CheckedClient,
  answer: { readonly ceiling: AccessCeiling; readonly details: string | null },
  highestLevel: AccessLevel
): void {
  if (client.app.detailsHash !== answer.details) {
    throw signInError("MCP_SIGN_IN_DETAILS_CHANGED", "details-changed");
  }
  if (!isWithinLevel(answer.ceiling.level, highestLevel)) {
    throw signInError("MCP_SIGN_IN_LEVEL_NOT_OFFERED", "level-not-offered");
  }
}

/**
 * Record the connection, make its pass and end the ones it replaces. Answers
 * the one-use code the app exchanges, or takes back what it made and throws.
 */
async function connect(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing,
  allowed: {
    readonly address: SignInAddress;
    readonly userId: string;
    readonly client: CheckedClient;
    readonly asked: AuthorizeRequest;
    readonly codeChallenge: string;
    readonly ceiling: AccessCeiling;
  }
): Promise<string> {
  const { recorder } = serving.parts;
  const { app } = allowed.client;
  const { resource } = allowed.address;
  const { ceiling } = allowed;
  const connectionId = randomUUID();

  await recorder.record(ctx, {
    connectionId,
    userId: allowed.userId,
    app: {
      clientId: app.clientId,
      name: app.name,
      host: app.host,
      detailsHash: app.detailsHash,
    },
    ceiling,
    resource,
  });

  try {
    const consent = await passesOf(ctx).beginConsent(request, {
      connectionId,
      appName: app.name,
      audience: resource,
      clientId: app.clientId,
      redirectUri: allowed.asked.redirectUri,
      codeChallenge: allowed.codeChallenge,
      scope: scopeOfLevel(ceiling.level),
    });
    if (!consent.ok) throw await refusedConsent(ctx, serving, consent.reason);
    await replaceEarlier(ctx, serving, app.clientId, connectionId);
    return consent.grantCode;
  } catch (error) {
    await takeBack(ctx, serving, connectionId);
    throw error;
  }
}

/**
 * End the connections the new one replaces, once it is still the one to keep.
 * Removing an app, blocking it and connecting it again each end the
 * connections they find recorded, and one whose pass isn't made yet has
 * nothing to end. Asked now that the pass stands, any of them came before and
 * is seen here, or comes after and ends this connection itself.
 */
async function replaceEarlier(
  ctx: PluginRouteContext,
  serving: SignInServing,
  clientId: string,
  connectionId: string
): Promise<void> {
  await refuseBlocked(ctx, clientId);
  // Written first, so the app isn't forgotten as unused from here on; one that
  // was forgotten just before is found gone (`document-rows.ts`).
  await noteConnected(ctx.db, clientId);
  if ((await knownClient(ctx.db, clientId)) === null) {
    throw signInError("MCP_SIGN_IN_APP_UNKNOWN", "client-removed-meanwhile");
  }
  const others = await serving.parts.recorder.othersOf(ctx, connectionId);
  if (others === null) {
    throw signInError("MCP_SIGN_IN_EXPIRED", "ended-meanwhile");
  }
  const { earlier, later } = others;
  if (later) throw signInError("MCP_SIGN_IN_EXPIRED", "connected-meanwhile");
  for (const replaced of earlier) {
    await endConnection(ctx, serving, replaced);
  }
}

/**
 * Take back a connection that was not made after all: its pass, where one was
 * made, and then its record, which stays while the pass can't be ended, so
 * that whoever lists connections still sees it. Never throws, so the person is
 * told what stopped the connection rather than what stopped this.
 */
async function takeBack(
  ctx: PluginRouteContext,
  serving: SignInServing,
  connectionId: string
): Promise<void> {
  try {
    await passesOf(ctx).end({ connectionId });
    await serving.parts.recorder.discard(ctx, connectionId);
  } catch (error) {
    ctx.logger.error("An AI app's unfinished connection can't be taken back", {
      reason: "mcp-sign-in-take-back-failed",
      connectionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Why core made no pass, as the page is told it. Core asks again what this
 * route asked first, and the site or the person's standing may have changed
 * in between.
 */
async function refusedConsent(
  ctx: PluginRouteContext,
  serving: SignInServing,
  refusal: AiAppPassRefusal
): Promise<NextlyError> {
  const reason: string = refusal;
  if (reason === PASSING_REFUSAL.person) return personMayNot();
  if (reason === PASSING_REFUSAL.closed) {
    // Paused is told apart from off by the setting itself.
    await openState(ctx, serving);
    return signInError("MCP_SIGN_IN_CLOSED", "closed-meanwhile", {
      reason: "off",
    });
  }
  const logContext = { reason: "mcp-sign-in-pass-refused", refusal };
  // The person's session ended between this route's check and core's own.
  return reason === "account"
    ? NextlyError.authRequired({ logContext })
    : NextlyError.internal({ logContext });
}
