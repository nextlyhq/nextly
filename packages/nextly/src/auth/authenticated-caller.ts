/**
 * Which callers authentication made.
 *
 * A caller is an open object, `{ user, authenticatedScope }`, and code that holds a person's id can
 * write one by hand. Most uses judge the caller there and then, for the one call. Work that goes on
 * as somebody after the request has ended needs more: that this person, or this key, was signed in
 * when it began. An AI app's connection is the case in point. Its door knows whose it is, and that
 * person's id alone would say nothing of what they allowed the app, or that they ended it since.
 *
 * So the one place that makes a caller from an authenticated request (`readCaller`) records it here,
 * by the object itself, as the key of a scope is (`scopeKeyId`), with the session epoch a session's
 * token was signed at: the only thing that tells which sessions it belongs to. A copy, or a caller
 * changed since, is not one it made.
 *
 * @module auth/authenticated-caller
 */
import type { ReadCaller } from "../services/dashboard/readable-resources";
import { sharedAcrossCopies } from "../shared/lib/shared-across-copies";

import type { AuthenticatedScope } from "./authenticated-scope";

/** What a caller said when it was made. */
interface Made {
  readonly userId: unknown;
  readonly scope: AuthenticatedScope | undefined;
  readonly sessionEpoch: number | undefined;
}

const MADE = sharedAcrossCopies(
  "nextly.authenticatedCallers",
  () => new WeakMap<ReadCaller, Made>()
);

/**
 * Records `caller` as made from an authenticated request, and hands it back. `sessionEpoch` is a
 * session's, from its verified token; a key has none.
 */
export function madeByAuthentication(
  caller: ReadCaller,
  sessionEpoch?: number
): ReadCaller {
  MADE.set(caller, {
    userId: caller.user.id,
    scope: caller.authenticatedScope,
    sessionEpoch,
  });
  return caller;
}

/** The session epoch `caller` was signed in at, or undefined for one authentication didn't make so. */
export function sessionEpochOfCaller(caller: ReadCaller): number | undefined {
  return isMadeByAuthentication(caller)
    ? MADE.get(caller)?.sessionEpoch
    : undefined;
}

/** Whether authentication made `caller`, and it still names the person and the key it was made for. */
export function isMadeByAuthentication(caller: ReadCaller): boolean {
  const made = MADE.get(caller);
  return (
    made !== undefined &&
    made.userId === caller.user?.id &&
    made.scope === caller.authenticatedScope
  );
}
