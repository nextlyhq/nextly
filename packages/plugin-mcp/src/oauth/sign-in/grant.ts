/**
 * `POST <door>/oauth/grant`: the person's answer.
 *
 *   { request, decision: "allow", ceiling: { level, collections }, details }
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
 * pass was being made is asked once it stands. Whatever stops this part way
 * takes the pass and its record back, since the app is never given the code.
 *
 * A connection is one install of an app. The same app on another computer asks
 * under the same client ID, and nothing it sends says which install it is, so
 * a new connection ends none of the person's others: each goes on until it is
 * revoked or goes unused.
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

import { isPassingRefusal } from "./access";
import type { SignInAddress } from "./address";
import { returnToApp } from "./answers";
import type { AuthorizeRequest } from "./authorize-request";
import { refuseBlocked } from "./blocked";
import { CEILING_SCHEMA, type AccessCeiling } from "./ceiling";
import { checkClient, type CheckedClient } from "./client-check";
import { MAX_HANDLE_LENGTH } from "./consent-request";
import { signInError } from "./errors";
import { offerTo, type Offer } from "./offer";
import { readRequest, spendRequest } from "./request-handle";
import { scopeOfLevel } from "./scopes";
import {
  addressOf,
  clientCheckDeps,
  endPass,
  mostAllowed,
  passesOf,
  personConnecting,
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
  const held = await readRequest(ctx.security, answer.data.request, userId);
  const client = await checkClient(
    ctx,
    clientCheckDeps(ctx, serving),
    held.request,
    userId
  );
  if (answer.data.decision === "allow") {
    refuseUnlessOffered(client, answer.data, await offerTo(ctx, highestLevel));
  }

  if (!(await spendRequest(ctx.security, answer.data.request))) {
    throw signInError("MCP_SIGN_IN_USED", "answered-meanwhile");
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
 * changed since the page read them, a level that isn't offered, or a
 * collection they can't read.
 */
function refuseUnlessOffered(
  client: CheckedClient,
  answer: { readonly ceiling: AccessCeiling; readonly details: string | null },
  offer: Offer
): void {
  if (client.app.detailsHash !== answer.details) {
    throw signInError("MCP_SIGN_IN_DETAILS_CHANGED", "details-changed");
  }
  const { level, collections } = answer.ceiling;
  if (!offer.levels.includes(level)) {
    throw signInError("MCP_SIGN_IN_LEVEL_NOT_OFFERED", "level-not-offered");
  }
  const readable = new Set(offer.content.map(({ slug }) => slug));
  if (!collections.every(slug => readable.has(slug))) {
    throw signInError("MCP_SIGN_IN_CONTENT_NOT_OFFERED", "content-not-offered");
  }
}

/**
 * Record the connection and make its pass. Answers the one-use code the app
 * exchanges, or takes back what it made and throws.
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
  const { app, facts } = allowed.client;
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
    onThisComputer: facts.returnsToThisComputer,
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
      ceiling,
    });
    if (!consent.ok) {
      throw await refusedConsent(request, ctx, serving, consent.reason);
    }
    await confirmMade(ctx, serving, app.clientId, connectionId);
    return consent.grantCode;
  } catch (error) {
    await takeBack(ctx, serving, connectionId);
    throw error;
  }
}

/**
 * Go on only with a connection that is still to be had. Removing an app and
 * blocking it end the connections they find recorded, and one may have come
 * while this pass was being made. Asked now that it stands, either came before
 * and is seen here, or comes after and ends this connection itself.
 */
async function confirmMade(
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
  if (!(await serving.parts.recorder.stands(ctx, connectionId))) {
    throw signInError("MCP_SIGN_IN_EXPIRED", "ended-meanwhile");
  }
}

/**
 * Take back a connection that was not made after all: its record, without
 * which no pass of it may be used, and then the pass. Never throws, so the
 * person is told what stopped the connection rather than what stopped this.
 */
async function takeBack(
  ctx: PluginRouteContext,
  serving: SignInServing,
  connectionId: string
): Promise<void> {
  try {
    await serving.parts.recorder.discard(ctx, connectionId);
  } catch (error) {
    ctx.logger.error("An AI app's unfinished connection can't be taken back", {
      reason: "mcp-sign-in-take-back-failed",
      connectionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  await endPass(ctx, connectionId);
}

/**
 * Why core made no pass, as the page is told it. Core asks again what this
 * route asked first, and the site or the person's standing may have changed
 * in between.
 */
async function refusedConsent(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing,
  refusal: AiAppPassRefusal
): Promise<NextlyError> {
  if (isPassingRefusal(refusal)) {
    // Core answers the same where a setting can't be read, so the settings
    // are asked again: they say which it was, or that nothing holds it now.
    await mostAllowed(request, ctx, serving);
    return signInError("MCP_SIGN_IN_TRY_AGAIN", "held-back-meanwhile");
  }
  const logContext = { reason: "mcp-sign-in-pass-refused", refusal };
  // The person's session ended between this route's check and core's own.
  return refusal === "account"
    ? NextlyError.authRequired({ logContext })
    : NextlyError.internal({ logContext });
}
