/**
 * Who, if anyone, is signed in to the admin, as a page of the site may know
 * it: what a staff-only page, or a page that greets staff, reads.
 *
 * A page outside `/admin` never receives the session (its cookies are scoped
 * to the admin), so it reads the "staff signed in" marker set beside it
 * (`staff-marker.ts`). What it learns is read-only: an id, a name and role
 * slugs. It never authorises a write and never reaches the admin API, which
 * read the session alone.
 *
 * @module auth/session/signed-in-staff
 */
import { env } from "../../lib/env";
import { listRoleSlugsForUserStrict } from "../../services/lib/permissions";
import { SESSION_EPOCH_CLAIM } from "../jwt/claims";
import { sanitizeSitePath } from "../redirect/sanitize-admin-path";
import { SIGN_IN_PATH } from "../redirect/sign-in-for-navigation";

import { sessionTokenIsCurrent } from "./session-standing";
import { staffMarkerCookieName, verifyStaffMarker } from "./staff-marker";

/**
 * A staff member signed in to the admin, as a page of the site is told.
 *
 * @experimental Until signed-in staff pages are complete.
 */
export interface SignedInStaff {
  /** The account's id. */
  id: string;
  /** Its display name at the last sign-in or refresh: up to 15 minutes old. */
  name: string;
  /**
   * Its role slugs, inherited ones included, as access rules see them, read at
   * the call. Empty for an account that registered itself, until it is given one.
   */
  roles: string[];
}

/**
 * Who a marker names, while they may still use the session it came with, or
 * `null`. The marker's own key, audience and expiry first; then the account
 * judged exactly as a session read judges its token: still active, and still
 * at the session epoch it was signed at. So a session ended for the account,
 * or a deactivation, answers "no one" within the bound sessions already use.
 * The roles are read as access rules read them, and a failed read throws
 * rather than answering "no roles".
 */
export async function signedInStaffFrom(
  marker: string | null,
  secret: string
): Promise<SignedInStaff | null> {
  if (marker === null || marker === "" || secret === "") return null;
  const named = await verifyStaffMarker(marker, secret);
  if (named === null) return null;
  const current = await sessionTokenIsCurrent({
    sub: named.userId,
    [SESSION_EPOCH_CLAIM]: named.sessionEpoch,
  });
  if (!current) return null;
  return {
    id: named.userId,
    name: named.name,
    roles: await listRoleSlugsForUserStrict(named.userId),
  };
}

/**
 * Whether a staff member is signed in to the admin, and who, for server code
 * on any page of the site: a server component, a route handler or a server
 * action, called without a request.
 *
 * It answers every account that is signed in. Where registration is open
 * (`auth.allowRegistration`) that is anyone who made one, so check a role. Keep
 * the page or route out of every shared cache: the answer is one person's.
 *
 * Reads the request's cookies through Next.js's `next/headers`, loaded inside
 * the call, so `nextly/auth` itself loads outside Next.js; called outside a
 * Next.js request, it fails at the call.
 *
 * @experimental Until signed-in staff pages are complete.
 */
export async function getSignedInStaff(): Promise<SignedInStaff | null> {
  const { cookies } = await import("next/headers");
  const store = await cookies();
  // A production site reads only the `__Host-` name, which no other host can
  // set (`staffMarkerCookieName`).
  const name = staffMarkerCookieName(env.NODE_ENV === "production");
  return signedInStaffFrom(
    store.get(name)?.value ?? null,
    env.NEXTLY_SECRET || ""
  );
}

/**
 * The admin's sign-in page, asked to come back to `returnTo` once the
 * visitor is signed in: a path on this site, or none. Anything that isn't a
 * path here (another site's address, a protocol-relative `//host`) is
 * dropped, and the sign-in lands where it would with no return address.
 */
export function staffSignInPath(returnTo?: string): string {
  const path = sanitizeSitePath(returnTo);
  return path === null
    ? SIGN_IN_PATH
    : `${SIGN_IN_PATH}?${new URLSearchParams({ next: path })}`;
}

/**
 * Send a visitor who isn't signed in to the admin's sign-in page, and back to
 * `returnTo` (a path on this site) afterwards, as the accounts plugin's
 * `requireAccount({ returnTo })` does for a site's visitors. Throws Next.js's redirect, as
 * Next.js's own `redirect` does, so call it outside any `try`.
 *
 * @experimental Until signed-in staff pages are complete.
 */
export async function redirectToStaffSignIn(
  options: { returnTo?: string } = {}
): Promise<never> {
  const { redirect } = await import("next/navigation");
  // Returned, not only called: a function destructured from a dynamic import carries no
  // declared type the compiler reads as never returning, so the call alone leaves an end.
  return redirect(staffSignInPath(options.returnTo));
}
