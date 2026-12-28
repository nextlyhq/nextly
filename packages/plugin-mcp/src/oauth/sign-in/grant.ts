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
 * second, so no pass stands without a record; a pass core refuses takes its
 * record with it. The connections it replaces end last, once the new one
 * stands.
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

import { jsonBody } from "../route-help";

import { PASSING_REFUSAL } from "./access";
import type { SignInAddress } from "./address";
import { returnToApp } from "./answers";
import type { AuthorizeRequest } from "./authorize-request";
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
 * the one-use code the app exchanges.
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
  const passes = passesOf(ctx);
  const { app } = allowed.client;
  const { resource } = allowed.address;
  const { ceiling } = allowed;
  const connectionId = randomUUID();

  const { replaces } = await recorder.record(ctx, {
    connectionId,
    userId: allowed.userId,
    app: {
      id: app.id,
      clientId: app.clientId,
      name: app.name,
      host: app.host,
      detailsHash: app.detailsHash,
    },
    ceiling,
    resource,
  });

  let consent: Awaited<ReturnType<typeof passes.beginConsent>>;
  try {
    consent = await passes.beginConsent(request, {
      connectionId,
      appName: app.name,
      audience: resource,
      clientId: app.clientId,
      redirectUri: allowed.asked.redirectUri,
      codeChallenge: allowed.codeChallenge,
      scope: scopeOfLevel(ceiling.level),
    });
  } catch (error) {
    await recorder.discard(ctx, connectionId);
    throw error;
  }
  if (!consent.ok) {
    await recorder.discard(ctx, connectionId);
    throw await refusedConsent(ctx, serving, consent.reason);
  }

  for (const replaced of replaces) {
    await passes.end({ connectionId: replaced });
  }
  return consent.grantCode;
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
