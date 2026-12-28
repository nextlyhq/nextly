/**
 * `GET <door>/oauth/request?request=<handle>`: what the consent page shows.
 *
 * This is where the app is checked, now that a person who may connect one is
 * signed in, and so where its published details may be fetched. The answer is
 * one of two:
 *
 * - `ask`: who the app is, where it returns, what it asked for and what may
 *   be allowed. `details` names the details shown, and the person's answer
 *   gives it back, so nobody allows an app whose details changed meanwhile.
 * - `return`: the app's own request was wrong, and `redirectTo` takes the
 *   browser back to tell it so. There is nothing to allow, but the address is
 *   the app's, so the page shows who the app is and where it returns, and goes
 *   there only when the person says so: a link to this site never sends anyone
 *   on to another by itself.
 *
 * Reading leaves the request as it is, so the page can be reloaded.
 *
 * @module oauth/sign-in/consent-request
 */
import {
  NextlyError,
  respondDoc,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import { returnToApp } from "./answers";
import { isWithinLevel, LEVELS } from "./ceiling";
import { checkClient } from "./client-check";
import { signInError } from "./errors";
import { readRequest } from "./request-handle";
import {
  addressOf,
  clientCheckDeps,
  personConnecting,
  type SignInServing,
} from "./serving";

/** The longest handle read; core's are 43 characters. */
export const MAX_HANDLE_LENGTH = 128;

/** Answer the consent page's read of the request it is opened with. */
export async function consentRequest(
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
  const held = await readRequest(ctx.security.secrets, handle, userId);
  if (held === null) throw signInError("MCP_SIGN_IN_EXPIRED", "expired");

  const { app, facts } = await checkClient(
    ctx,
    clientCheckDeps(ctx, serving),
    held.request,
    userId
  );
  const { asked } = held.request;
  if (!asked.ok) {
    return respondDoc({
      status: "return",
      app: facts,
      redirectTo: returnToApp(
        held.request,
        { error: asked.error },
        address.issuer
      ),
    });
  }

  return respondDoc({
    status: "ask",
    app: facts,
    details: app.detailsHash,
    asked: { level: asked.level },
    levels: LEVELS.filter(level => isWithinLevel(level, highestLevel)),
    expiresAt: held.expiresAt.toISOString(),
  });
}
