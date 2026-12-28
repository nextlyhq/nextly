/**
 * A sign-in request, kept between authorize, the consent page and the grant
 * step as one of core's one-time secrets: the page's address carries only a
 * handle to it.
 *
 * A request lasts 10 minutes, is answered once, and belongs to the person who
 * was signed in when it began: anyone else presenting its handle is told what
 * someone with an expired one is, so a handle in the wrong hands says nothing
 * and allows nothing. Its own person is told when they already answered it.
 * Core says of a spent secret only that it is spent, so the handle is the
 * secret and a tag bound to it and the person, which only this site can make.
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
import { signInError } from "./errors";

/** What core lends to keep a request with. */
type Keeping = Pick<PluginContext["security"], "secrets" | "digests">;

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

/** The tag that says `token` was given to the person `userId`. */
const tagOf = ({ digests }: Keeping, token: string, userId: string) =>
  digests.digest(PURPOSE, `${token}.${userId}`);

/** A handle's secret and its tag. */
function partsOf(handle: string): { token: string; tag: string } {
  const [token = "", tag = ""] = handle.split(".");
  return { token, tag };
}

/** Keep `request` for the person `userId`, and answer the handle to it. */
export async function keepRequest(
  keeping: Keeping,
  request: AuthorizeRequest,
  userId: string
): Promise<string> {
  const { token } = await keeping.secrets.mintToken({
    purpose: PURPOSE,
    subject: userId,
    expiresInMs: REQUEST_LIFETIME_MS,
    data: keptRequest(request, userId),
  });
  return `${token}.${await tagOf(keeping, token, userId)}`;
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

/** A request that can still be answered. */
export interface HeldRequest {
  readonly request: AuthorizeRequest;
  readonly expiresAt: Date;
}

/**
 * The request `handle` names, left as it is, while the person `userId` can
 * still answer it.
 *
 * @throws `MCP_SIGN_IN_USED` when this person answered it already;
 *   `MCP_SIGN_IN_EXPIRED` otherwise, whatever the reason
 */
export async function readRequest(
  keeping: Keeping,
  handle: string,
  userId: string
): Promise<HeldRequest> {
  const { token, tag } = partsOf(handle);
  const held = await keeping.secrets.peekToken({ purpose: PURPOSE, token });
  if (held.ok) {
    const request = requestOf(held.data, userId);
    if (request !== null) return { request, expiresAt: held.expiresAt };
  } else if (
    held.reason === "spent" &&
    tag === (await tagOf(keeping, token, userId))
  ) {
    throw signInError("MCP_SIGN_IN_USED", "answered-already");
  }
  throw signInError("MCP_SIGN_IN_EXPIRED", "expired");
}

/**
 * Spend the request `handle` names, which only one answer can do. Call it for
 * a request {@link readRequest} gave this same person. False when it was
 * answered or ran out meanwhile.
 */
export async function spendRequest(
  { secrets }: Keeping,
  handle: string
): Promise<boolean> {
  const { token } = partsOf(handle);
  const spent = await secrets.consumeToken({ purpose: PURPOSE, token });
  return spent.ok;
}
