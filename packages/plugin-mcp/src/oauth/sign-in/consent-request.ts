/**
 * `GET <door>/oauth/request?request=<handle>`: what the consent page shows.
 *
 * This is where the app is checked, now that a person who may connect one is
 * signed in, and so where its published details may be fetched. The answer is
 * one of two:
 *
 * - `ask`: who the app is, where it returns, what it asked for and what may
 *   be allowed (`offer.ts`), the collections and Singles by name as they are
 *   now. `details` names the details shown, and the person's answer gives it
 *   back, so nobody allows an app whose details changed meanwhile;
 *   `detailsChanged` says they did since this person last connected it.
 *   `aboveAsked` are the levels offered beyond what the app asked for, so the
 *   page can say so. `startAgain` begins the request for someone else.
 * - `return`: the app's own request was wrong, and `redirectTo` takes the
 *   browser back to tell it so. There is nothing to allow, but the address is
 *   the app's, so the page shows who the app is and where it returns, and goes
 *   there only when the person says so: a link to this site never sends anyone
 *   on to another by itself.
 *
 * Reading leaves the request as it is, so the page can be reloaded. On a site
 * that serves no sign-in the answer is `MCP_SIGN_IN_OFF`, whoever asks.
 *
 * @module oauth/sign-in/consent-request
 */
import {
  NextlyError,
  respondDoc,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import type { ToolsDo } from "../../admin/contract";
import { servedToolNames } from "../../tools/served";
import { toolsDo } from "../../tools/what-they-do";

import { returnToApp } from "./answers";
import { beginAgain } from "./authorize-request";
import {
  isWithinLevel,
  MAX_CEILING_COLLECTIONS,
  type AccessLevel,
} from "./ceiling";
import { checkClient, type AppFacts } from "./client-check";
import { signInError } from "./errors";
import { labelled, offerTo, type Offer } from "./offer";
import { readRequest } from "./request-handle";
import {
  addressOf,
  clientCheckDeps,
  personConnecting,
  type SignInServing,
} from "./serving";

/** The request can be answered: who asks, and what may be allowed. */
export interface AskAnswer {
  readonly status: "ask";
  readonly app: AppFacts;
  readonly details: string | null;
  readonly detailsChanged: boolean;
  readonly asked: { readonly level: AccessLevel };
  readonly levels: readonly AccessLevel[];
  readonly aboveAsked: readonly AccessLevel[];
  readonly draftsWithheld: Offer["draftsWithheld"];
  /** What the endpoint's tools do, which the levels are said by. */
  readonly tools: ToolsDo;
  readonly content: readonly (Offer["content"][number] & {
    readonly label: string;
  })[];
  readonly mostContent: number;
  readonly startAgain: string | null;
  readonly expiresAt: string;
}

/** The app's own request was wrong: where the browser takes that back to. */
export interface ReturnAnswer {
  readonly status: "return";
  readonly app: AppFacts;
  readonly redirectTo: string;
}

/** What the consent page is told about its request. */
export type ConsentAnswer = AskAnswer | ReturnAnswer;

/** The longest handle read: core's 43 characters, a dot and a tag of 64. */
export const MAX_HANDLE_LENGTH = 128;

/** Answer the consent page's read of the request it is opened with. */
export async function consentRequest(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Response> {
  // Core lends the plugin its passes only on a site that lists it, so without
  // them there is no request to read, nor a table to read about apps from.
  if (ctx.auth.aiAppPasses === undefined) {
    throw signInError("MCP_SIGN_IN_OFF", "sign-in-off");
  }
  const address = addressOf(serving);
  const { userId, highestLevel } = await personConnecting(
    request,
    ctx,
    serving
  );

  const handle = new URL(request.url).searchParams.get("request") ?? "";
  if (handle === "" || handle.length > MAX_HANDLE_LENGTH) {
    throw NextlyError.validation({
      errors: [
        {
          path: "request",
          code: "INVALID_QUERY",
          message: "Name the sign-in request.",
        },
      ],
    });
  }
  const held = await readRequest(ctx.security, handle, userId);

  const { app, facts } = await checkClient(
    ctx,
    clientCheckDeps(ctx, serving),
    held.request,
    userId
  );
  const { asked } = held.request;
  if (!asked.ok) {
    return respondDoc<ReturnAnswer>({
      status: "return",
      app: facts,
      redirectTo: returnToApp(
        held.request,
        { error: asked.error },
        address.issuer
      ),
    });
  }

  const { levels, draftsWithheld, content } = await offerTo(ctx, highestLevel);
  const last = await serving.parts.recorder.lastShown(
    ctx,
    userId,
    app.clientId
  );
  return respondDoc<AskAnswer>({
    status: "ask",
    app: facts,
    details: app.detailsHash,
    detailsChanged: last !== null && last.detailsHash !== app.detailsHash,
    asked: { level: asked.level },
    levels,
    aboveAsked: levels.filter(level => !isWithinLevel(level, asked.level)),
    draftsWithheld,
    tools: toolsDo(servedToolNames(ctx)),
    content: await labelled(ctx, content),
    mostContent: MAX_CEILING_COLLECTIONS,
    startAgain: beginAgain(held.request, address),
    expiresAt: held.expiresAt.toISOString(),
  });
}
