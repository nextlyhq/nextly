import { readAccessTokenCookie } from "../cookies/access-token-cookie";
import { JWT_INTERNAL_CLAIMS, type NextlyJwtPayload } from "../jwt/claims";
import { verifyAccessToken, type VerifyResult } from "../jwt/verify";

import { sessionTokenIsCurrent, tokenEpoch } from "./session-standing";
import type { SessionUser } from "./session-types";

export type GetSessionResult =
  | { authenticated: true; user: SessionUser }
  | { authenticated: false; reason: "no_token" | "expired" | "invalid" };

/**
 * A verified session as {@link readSession} answers it: the person, and the
 * session epoch their token was signed at, read from the same verified claims.
 */
export type ReadSessionResult =
  | { authenticated: true; user: SessionUser; sessionEpoch: number }
  | Extract<GetSessionResult, { authenticated: false }>;

/**
 * Extract and verify the session from a request.
 *
 * The signature says core issued the token; it does not say the account may
 * still use it. So a verified token is also checked against its account's
 * row, cached for a few seconds (`session-standing`): one that no longer
 * exists, is not active, or has had its sessions ended since the token was
 * signed answers `invalid`. That is within ten seconds of a deactivation or
 * an administrator setting the password, at every place that reads a session
 * through here. A failure to read the row throws rather than answering.
 */
export async function getSession(
  request: Request,
  secret: string
): Promise<GetSessionResult> {
  // Derived from the one read below, so the two never judge a token apart;
  // the epoch stays out of this published answer.
  const session = await readSession(request, secret);
  return session.authenticated
    ? { authenticated: true, user: session.user }
    : session;
}

/**
 * {@link getSession}, also answering the session epoch the token was signed
 * at, from the same verified claims the person is read from.
 *
 * For a caller that founds something on the session which must end with it:
 * the account check above is cached for a few seconds, so within that window
 * a token cut off on another instance is still admitted, and only the epoch it
 * carries says which sessions it belongs to. Never a value from the client:
 * read only after the signature and the account check hold.
 */
export async function readSession(
  request: Request,
  secret: string
): Promise<ReadSessionResult> {
  const token = readAccessTokenCookie(request);
  if (!token) {
    return { authenticated: false, reason: "no_token" };
  }

  const result: VerifyResult = await verifyAccessToken(token, secret);

  if (!result.valid) {
    return {
      authenticated: false,
      reason: result.reason === "expired" ? "expired" : "invalid",
    };
  }

  // A single-purpose pending-auth token (issued mid-challenge, D71) is a valid
  // JWT but must NEVER establish a full session — it only authorizes
  // /auth/challenge/resolve. The refusal now lives in the verifier, which is
  // reached by every session-resolution path (requireAuth, /auth/session,
  // determineUser fallthrough) rather than only by the ones that remembered.
  // After the signature, so a request without a token core signed never
  // reaches the database.
  if (!(await sessionTokenIsCurrent(result.payload))) {
    return { authenticated: false, reason: "invalid" };
  }

  // The account check above already refused a malformed epoch claim, so this
  // answers a number; the guard costs nothing and keeps the type honest.
  const sessionEpoch = tokenEpoch(result.payload);
  if (sessionEpoch === undefined) {
    return { authenticated: false, reason: "invalid" };
  }

  const user = payloadToSessionUser(result.payload);
  return { authenticated: true, user, sessionEpoch };
}

function payloadToSessionUser(payload: NextlyJwtPayload): SessionUser {
  const user: Record<string, unknown> = {
    id: payload.sub,
    email: payload.email,
    name: payload.name,
    image: payload.image,
    roleIds: payload.roleIds || [],
  };

  // Spread custom fields (anything not in standard or known claims)
  const knownClaims = new Set([
    ...JWT_INTERNAL_CLAIMS,
    "sub",
    "email",
    "name",
    "image",
    "roleIds",
  ]);

  for (const [key, value] of Object.entries(payload)) {
    if (!knownClaims.has(key)) {
      user[key] = value;
    }
  }

  return user as SessionUser;
}
