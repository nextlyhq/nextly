/**
 * The cookies a newly issued session sets, for every path that issues one:
 * sign-in, rotation, first-run setup and the development auto-login; and the
 * ones that clear it, for every path that ends one.
 *
 * @module auth/cookies/session-cookies
 * @since 1.0.0
 */
import {
  clearStaffMarkerCookies,
  staffMarkerCookie,
} from "../session/staff-marker";

import {
  clearAccessTokenCookie,
  setAccessTokenCookie,
} from "./access-token-cookie";
import { setRefreshTokenCookies } from "./refresh-token-cookie";

/**
 * The Set-Cookie headers for a session: its access token, its refresh token,
 * and the "staff signed in" marker a page of the site reads
 * (`auth/session/staff-marker.ts`).
 *
 * The session's cookies live for the refresh token's lifetime. The access
 * token's own `exp` claim still ends it after the access-token lifetime; the
 * cookie outlives it so an expired token keeps reaching the server, which
 * answers `TOKEN_EXPIRED` and so starts a refresh rather than a new sign-in.
 * The marker is set here, beside the access token it is read from, so it is
 * issued and renewed only where that token is, and lasts no longer than it.
 */
export async function sessionCookies(
  accessToken: string,
  refreshToken: string,
  opts: { refreshTokenTTL: number; isProduction: boolean; secret: string }
): Promise<string[]> {
  const marker = await staffMarkerCookie(accessToken, opts);
  return [
    setAccessTokenCookie(accessToken, opts.refreshTokenTTL, opts.isProduction),
    ...setRefreshTokenCookies(
      refreshToken,
      opts.refreshTokenTTL,
      opts.isProduction
    ),
    ...(marker === null ? [] : [marker]),
  ];
}

/**
 * The Set-Cookie headers that clear a session's access token and the marker
 * issued with it: every path that clears the one clears the other here, so a
 * page never goes on reading a marker whose session the browser has dropped.
 */
export function clearSessionCookieSet(): string[] {
  return [clearAccessTokenCookie(), ...clearStaffMarkerCookies()];
}
