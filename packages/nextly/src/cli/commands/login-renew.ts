/**
 * A site's sign-in with an access token still good for the next call,
 * renewed first when it is not, one renewal at a time on this machine.
 *
 * The stored sign-in is read again inside the renewal lock: another command
 * may have renewed it while this one waited, and renewing with the refresh
 * token it replaced would make the site revoke the sign-in.
 *
 * @module cli/commands/login-renew
 */
import type { SignInStore, StoredSignIn } from "../keychain";
import { withRenewalLock } from "../keychain/renewal-lock";

import { callSite, endedBySite, type SiteFetch } from "./login-site";

/** Renew this long before the access token ends, so a call never meets its end. */
const RENEW_BEFORE_MS = 60_000;

/** Whether the stored access token is good for a call starting now. */
function stillGood(signIn: StoredSignIn, now: number): boolean {
  return Date.parse(signIn.accessTokenExpiresAt) - RENEW_BEFORE_MS > now;
}

/** The sign-in a renewal handed back, or null when it was not one. */
function renewedFrom(
  signIn: StoredSignIn,
  body: Record<string, unknown>
): StoredSignIn | null {
  const keys = [
    "credentialId",
    "accessToken",
    "accessTokenExpiresAt",
    "refreshToken",
    "signInEndsAt",
  ] as const;
  if (body.status !== "signed-in") return null;
  if (!keys.every(key => typeof body[key] === "string")) return null;
  return {
    ...signIn,
    credentialId: String(body.credentialId),
    accessToken: String(body.accessToken),
    accessTokenExpiresAt: String(body.accessTokenExpiresAt),
    refreshToken: String(body.refreshToken),
    signInEndsAt: String(body.signInEndsAt),
  };
}

/**
 * The copy of `signIn` this machine keeps now, matched by its credential: what a change to the
 * kept sign-in (a renewal, an agent pass kept beside it) is made to, so it never writes back an
 * older copy over one renewed meanwhile.
 */
export async function keptCopyOf(
  store: Pick<SignInStore, "readEach">,
  signIn: StoredSignIn
): Promise<StoredSignIn | undefined> {
  return (await store.readEach(signIn.issuer)).find(
    kept => kept.credentialId === signIn.credentialId
  );
}

/** What a renewal came to. */
export type FreshSignIn =
  | { kind: "fresh"; signIn: StoredSignIn }
  /** The site no longer honours it: revoked, ended, or the account refused. */
  | { kind: "ended" }
  | { kind: "unreachable" }
  /**
   * The site answered something else (a 429, a 500, an answer it could not
   * have meant): the sign-in may well still stand, so it is not "ended".
   */
  | { kind: "refused"; status: number };

/** The stored sign-in for `issuer`, renewed first if its access token is due. */
export async function freshSignIn(
  signIn: StoredSignIn,
  deps: {
    /** Where the renewed sign-in is kept: read again inside the lock. */
    store: Pick<SignInStore, "readEach" | "write">;
    settingsFolder: string;
    fetch: SiteFetch;
    now: () => number;
    /** How long to wait for the site's lock, for a test; 30 seconds otherwise. */
    lockWaitMs?: number;
  }
): Promise<FreshSignIn> {
  if (stillGood(signIn, deps.now())) return { kind: "fresh", signIn };
  return withRenewalLock(
    deps.settingsFolder,
    signIn.issuer,
    async () => {
      // The same sign-in as kept now, renewed meanwhile perhaps: matched by its
      // credential, as the site may have another kept beside it. One no longer
      // kept (a later login replaced it) is still renewed, so a caller can use
      // it to revoke itself, but only in memory: writing it would put it back
      // over the sign-in kept since.
      const kept = await keptCopyOf(deps.store, signIn);
      const current = kept ?? signIn;
      if (stillGood(current, deps.now()))
        return { kind: "fresh", signIn: current };
      const answer = await callSite(
        deps.fetch,
        current.site,
        "/cli-sign-in/renew",
        {
          body: { refreshToken: current.refreshToken },
        }
      );
      if (answer === null) return { kind: "unreachable" };
      if (endedBySite(answer)) return { kind: "ended" };
      const renewed =
        answer.status === 200 ? renewedFrom(current, answer.body) : null;
      if (renewed === null) return { kind: "refused", status: answer.status };
      // Kept again only while this same sign-in is still the one kept: read
      // once more after the site's answer, since a login does not wait for
      // this lock and may have replaced it while the renewal was in flight.
      if (kept !== undefined) {
        const still = await keptCopyOf(deps.store, current);
        if (still?.refreshToken === current.refreshToken) {
          await deps.store.write(renewed);
        }
      }
      return { kind: "fresh", signIn: renewed };
    },
    deps.lockWaitMs === undefined ? {} : { waitMs: deps.lockWaitMs }
  );
}
