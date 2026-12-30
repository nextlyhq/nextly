/**
 * What is kept of a sign-in request between its steps, and whether it fits.
 *
 * It is kept as one of core's one-time secrets, whose data holds 1 KB of JSON
 * at most. The client ID and the return address have a longest length of their
 * own (`../limits.ts`); `state` has none, and may be as long as what the rest
 * of its request leaves. An app's own values are far shorter than their
 * limits, so that is several hundred characters, where a limit that held for
 * every app would be 255.
 *
 * @module oauth/sign-in/kept-request
 */
import { SECRET_DATA_MAX_BYTES, SIGN_IN_REQUEST_BUDGET } from "../limits";

import type { AuthorizeRequest } from "./authorize-request";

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

/** The longest a person's id is, for a request read before anyone signs in. */
const ANYBODY = "u".repeat(SIGN_IN_REQUEST_BUDGET.userId);

/** Whether `request` can be kept whole, whoever begins it. */
export function canBeKept(request: AuthorizeRequest): boolean {
  const kept = JSON.stringify(keptRequest(request, ANYBODY));
  return Buffer.byteLength(kept, "utf8") <= SECRET_DATA_MAX_BYTES;
}
