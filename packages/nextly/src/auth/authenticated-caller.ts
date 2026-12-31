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
 * by the object itself, as the key of a scope is (`scopeKeyId`). A copy, or a caller that names
 * another person or key since, is not one it made. Whether the sign-in carried claims is recorded
 * too, so taking them off the caller afterwards does not hide that it had them.
 *
 * @module auth/authenticated-caller
 */
import type { ReadCaller } from "../services/dashboard/readable-resources";
import { sharedAcrossCopies } from "../shared/lib/shared-across-copies";

import type { AuthenticatedScope } from "./authenticated-scope";
import { holdsClaims } from "./user-context";

/** What a caller said when it was made. */
interface Made {
  readonly userId: unknown;
  readonly scope: AuthenticatedScope | undefined;
  /** Whether the sign-in carried claims of its own. */
  readonly claimed: boolean;
}

const MADE = sharedAcrossCopies(
  "nextly.authenticatedCallers",
  () => new WeakMap<ReadCaller, Made>()
);

/** Records `caller` as made from an authenticated request, and hands it back. */
export function madeByAuthentication(caller: ReadCaller): ReadCaller {
  MADE.set(caller, {
    userId: caller.user.id,
    scope: caller.authenticatedScope,
    claimed: holdsClaims(caller.user),
  });
  return caller;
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
