/**
 * A sign-in request, kept between authorize, the consent page and the grant
 * step as one of core's one-time secrets: the page's address carries only a
 * handle to it.
 *
 * A request lasts 10 minutes, is answered once, and belongs to the person who
 * was signed in when it began: anyone else presenting its handle is told what
 * someone with a used or expired one is, so a handle in the wrong hands says
 * nothing and allows nothing.
 *
 * What is kept is stored in clear and holds no secret: the app's own values,
 * the public PKCE challenge and the person's id.
 *
 * @module oauth/sign-in/request-handle
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { REQUEST_ERRORS, type AuthorizeRequest } from "./authorize-request";
import { LEVELS } from "./ceiling";

/** The one-time secrets core lends. */
type Secrets = PluginContext["security"]["secrets"];

/** What the secrets are for, as core keeps them apart. */
const PURPOSE = "oauth.request";

/** How long a request can be answered. */
const REQUEST_LIFETIME_MS = 10 * 60_000;

/** A request as kept. Exactly one of the challenge and the error is there. */
const KEPT = z.union([
  z.strictObject({
    clientId: z.string(),
    redirectUri: z.string(),
    state: z.string().optional(),
    userId: z.string(),
    codeChallenge: z.string(),
    level: z.enum(LEVELS),
  }),
  z.strictObject({
    clientId: z.string(),
    redirectUri: z.string(),
    state: z.string().optional(),
    userId: z.string(),
    error: z.enum(REQUEST_ERRORS),
  }),
]);

/** What is kept for `request`, begun by the person `userId`: one flat record. */
export function keptRequest(
  request: AuthorizeRequest,
  userId: string
): Record<string, string> {
  const { asked } = request;
  return {
    clientId: request.clientId,
    redirectUri: request.redirectUri,
    ...(request.state === null ? {} : { state: request.state }),
    userId,
    ...(asked.ok
      ? { codeChallenge: asked.codeChallenge, level: asked.level }
      : { error: asked.error }),
  };
}

/** Keep `request` for the person `userId`, and answer the handle to it. */
export async function keepRequest(
  secrets: Secrets,
  request: AuthorizeRequest,
  userId: string
): Promise<string> {
  const { token } = await secrets.mintToken({
    purpose: PURPOSE,
    subject: userId,
    expiresInMs: REQUEST_LIFETIME_MS,
    data: keptRequest(request, userId),
  });
  return token;
}

/** The request as authorize read it, when what was kept is `userId`'s. */
function requestOf(data: unknown, userId: string): AuthorizeRequest | null {
  const kept = KEPT.safeParse(data);
  if (!kept.success || kept.data.userId !== userId) return null;
  return {
    clientId: kept.data.clientId,
    redirectUri: kept.data.redirectUri,
    state: kept.data.state ?? null,
    asked:
      "error" in kept.data
        ? { ok: false, error: kept.data.error }
        : {
            ok: true,
            codeChallenge: kept.data.codeChallenge,
            level: kept.data.level,
          },
  };
}

/**
 * The request `handle` names, left as it is, when it can still be answered
 * and is `userId`'s; otherwise null, whatever the reason.
 */
export async function readRequest(
  secrets: Secrets,
  handle: string,
  userId: string
): Promise<{ request: AuthorizeRequest; expiresAt: Date } | null> {
  const held = await secrets.peekToken({ purpose: PURPOSE, token: handle });
  if (!held.ok) return null;
  const request = requestOf(held.data, userId);
  return request === null ? null : { request, expiresAt: held.expiresAt };
}

/**
 * Spend the request `handle` names, which only one answer can do. Call it for
 * a request {@link readRequest} gave this same person. False when it was
 * answered or ran out meanwhile.
 */
export async function spendRequest(
  secrets: Secrets,
  handle: string
): Promise<boolean> {
  const spent = await secrets.consumeToken({ purpose: PURPOSE, token: handle });
  return spent.ok;
}
