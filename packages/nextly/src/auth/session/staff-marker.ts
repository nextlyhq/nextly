/**
 * The "staff signed in" marker: what lets a page of the site, outside the
 * admin, tell that a staff member is signed in, and who, without the session
 * ever leaving `/admin`.
 *
 * The admin's session cookies stay scoped to `/admin` and its auth API, so a
 * page at `/members` never receives them. Beside them, sign-in and every
 * refresh set this marker on the whole site. It is not a session:
 * - It is signed with a key of its own, derived from the site's secret for this
 *   purpose alone, and carries an audience of its own. A session token
 *   presented as a marker, or a marker presented as a session, fails the
 *   signature itself (`auth/preview/preview-token.ts` does the same for
 *   preview links).
 * - It says only who: the account's id, its name and the session epoch the
 *   access token was signed at. It authorises nothing. The readers of a
 *   session (`getSession`, `requireAuth`, the admin API, every write) never
 *   read it.
 * - It is a projection of the access token it is issued with, read from that
 *   token rather than assembled beside it, so it can't name someone else or
 *   outlive it.
 *
 * @module auth/session/staff-marker
 */
import { hkdfSync } from "node:crypto";

import { SignJWT, decodeJwt, jwtVerify } from "jose";

import { serializeCookie } from "../cookies/cookie-config";
import { SESSION_EPOCH_CLAIM } from "../jwt/claims";

const ALGORITHM = "HS256";

/**
 * The audience every marker carries, and the only one accepted: belt and
 * braces beside the key separation, should a change ever reunite the keys.
 */
const STAFF_MARKER_AUDIENCE = "nextly:staff-signed-in";

/**
 * Domain-separation label for the marker's signing key. Versioned so the
 * derivation can change later without silently accepting markers signed under
 * the old rule.
 */
const STAFF_MARKER_KEY_INFO = "nextly:staff-signed-in:v1";

/** Bytes of HKDF output; HS256 wants a 256-bit key. */
const STAFF_MARKER_KEY_BYTES = 32;

/**
 * The cookie's name over HTTPS. The `__Host-` prefix makes a browser keep it
 * only when it is Secure, on `Path=/` and with no `Domain`, so only the site's
 * own host ever receives it and no other host can set it.
 */
export const STAFF_MARKER_COOKIE = "__Host-nextly_staff";

/**
 * Its name over plain HTTP in development, where a browser refuses a
 * `__Host-` cookie that is not Secure.
 */
export const STAFF_MARKER_COOKIE_DEVELOPMENT = "nextly_staff";

/** Which name the marker uses where the site runs. */
export function staffMarkerCookieName(isProduction: boolean): string {
  return isProduction ? STAFF_MARKER_COOKIE : STAFF_MARKER_COOKIE_DEVELOPMENT;
}

/** The marker's own signing key, derived from the site's secret. */
function markerKey(secret: string): Uint8Array {
  return new Uint8Array(
    hkdfSync(
      "sha256",
      secret,
      "",
      STAFF_MARKER_KEY_INFO,
      STAFF_MARKER_KEY_BYTES
    )
  );
}

/** Who a marker names. */
export interface StaffMarker {
  /** The account's id. */
  userId: string;
  /** Its display name, as the session carries it. */
  name: string;
  /** The session epoch its access token was signed at. */
  sessionEpoch: number;
}

/**
 * The marker's Set-Cookie header for the access token just signed, or `null`
 * where that token names nobody (which a token core just signed never does).
 *
 * It expires with the access token: the marker's own `exp` and the cookie's
 * `Max-Age` are both the token's, so it lasts no longer than the token and is
 * renewed only where the token is, at sign-in and each refresh.
 */
export async function staffMarkerCookie(
  accessToken: string,
  opts: { secret: string; isProduction: boolean }
): Promise<string | null> {
  const claims = decodeJwt(accessToken);
  if (typeof claims.sub !== "string" || claims.sub === "") return null;
  if (typeof claims.exp !== "number") return null;
  const epoch = claims[SESSION_EPOCH_CLAIM];
  const marker = await new SignJWT({
    name: typeof claims.name === "string" ? claims.name : "",
    // Carried as the access token carries it, so the marker is judged at the
    // same epoch the session it came with is.
    ...(typeof epoch === "number" ? { [SESSION_EPOCH_CLAIM]: epoch } : {}),
  })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(claims.sub)
    .setAudience(STAFF_MARKER_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(claims.exp)
    .sign(markerKey(opts.secret));
  const maxAge = Math.max(0, claims.exp - Math.floor(Date.now() / 1000));
  return serializeCookie(staffMarkerCookieName(opts.isProduction), marker, {
    httpOnly: true,
    secure: opts.isProduction,
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}

/**
 * Set-Cookie headers that clear the marker, under both its names: a clear
 * runs where the session's cookies are cleared, which may not know which name
 * this site set. The `__Host-` one carries `Secure`, without which a browser
 * ignores it.
 */
export function clearStaffMarkerCookies(): string[] {
  return [
    `${STAFF_MARKER_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
    `${STAFF_MARKER_COOKIE_DEVELOPMENT}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`,
  ];
}

/**
 * Who a marker names, once its signature, audience and expiry hold; `null`
 * for anything else, a session token or a preview token included.
 */
export async function verifyStaffMarker(
  marker: string,
  secret: string
): Promise<StaffMarker | null> {
  try {
    const { payload } = await jwtVerify(marker, markerKey(secret), {
      algorithms: [ALGORITHM],
      audience: STAFF_MARKER_AUDIENCE,
    });
    if (typeof payload.sub !== "string" || payload.sub === "") return null;
    const epoch = payload[SESSION_EPOCH_CLAIM];
    return {
      userId: payload.sub,
      name: typeof payload.name === "string" ? payload.name : "",
      // A marker signed without one names the epoch every account starts at,
      // as a session token without one does.
      sessionEpoch: typeof epoch === "number" ? epoch : 0,
    };
  } catch {
    return null;
  }
}
