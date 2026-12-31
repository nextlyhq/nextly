/**
 * Which callers authentication made.
 *
 * A caller is an open object, `{ user, authenticatedScope }`, and code that holds a person's id can
 * write one by hand. Most uses judge the caller there and then, for the one call. Work that goes on
 * as somebody after the request has ended needs more: that this person, or this key, was signed in
 * when it began. An AI app's connection is the case in point. Its door knows whose it is, and that
 * person's id alone would say nothing of what they allowed the app, or that they ended it since.
 *
 * So whoever makes a caller from an authenticated call records it here, by the object itself, as the
 * key of a scope is (`scopeKeyId`), with the credential it came with, by its id: a request's own
 * caller (`readCaller`), and the person an operation's run acts as (`operations/run/ai-caller`). A
 * copy, or a caller that names another person or key since, is not one they made. Whether the sign-in
 * carried claims is recorded too, so taking them off the caller afterwards does not hide that it had
 * them.
 *
 * @module auth/authenticated-caller
 */
import type { RunCredential } from "../domains/data/runs/run-credential";
import type { ReadCaller } from "../services/dashboard/readable-resources";
import { sharedAcrossCopies } from "../shared/lib/shared-across-copies";

import type { AuthenticatedScope } from "./authenticated-scope";
import { holdsClaims } from "./user-context";

/** What a caller said when it was made. */
interface Made {
  readonly userId: unknown;
  readonly scope: AuthenticatedScope | undefined;
  readonly credential: RunCredential | undefined;
  /** Whether the sign-in carried claims of its own. */
  readonly claimed: boolean;
}

const MADE = sharedAcrossCopies(
  "nextly.authenticatedCallers",
  () => new WeakMap<ReadCaller, Made>()
);

/**
 * Records `caller` as made from an authenticated call, and hands it back. `credential` is what the
 * call came with; left out where that isn't known, and then no work can go on as this caller.
 */
export function madeByAuthentication(
  caller: ReadCaller,
  credential?: RunCredential
): ReadCaller {
  MADE.set(caller, {
    userId: caller.user.id,
    scope: caller.authenticatedScope,
    credential,
    claimed: holdsClaims(caller.user),
  });
  return caller;
}

/** What `caller` came with, or undefined for one authentication didn't make, or didn't say it of. */
export function credentialOfCaller(
  caller: ReadCaller
): RunCredential | undefined {
  return isMadeByAuthentication(caller)
    ? MADE.get(caller)?.credential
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

/**
 * Whether `caller`'s sign-in carried claims of its own, which a rule may decide on: as
 * authentication recorded it, whatever became of the caller's `user` since, or as the caller holds
 * them now.
 */
export function carriesClaims(caller: ReadCaller): boolean {
  return MADE.get(caller)?.claimed === true || holdsClaims(caller.user);
}
