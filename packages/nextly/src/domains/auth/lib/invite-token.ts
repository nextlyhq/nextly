/**
 * Invite-token primitives shared by the two flows that issue and consume a
 * set-password link: {@link AuthService} (issue on demand, accept over HTTP)
 * and user creation (mint the link in the same transaction as the account).
 *
 * Keeping the value generation, hashing, and expiry in one place makes the
 * hash a single source of truth — a token stored by one flow must verify
 * against the hash computed by the other, so the algorithm cannot be allowed
 * to drift between them.
 *
 * @module domains/auth/lib/invite-token
 */

import { randomBytes, createHash } from "crypto";

import { getPublicOrigin } from "../../../shared/lib/get-base-url";
import { wholeSecondExpiry } from "../services/token-account-binding";

/**
 * How long a set-password link stays valid. Seven days is the self-hosted
 * convention (GitHub, Vercel, Directus) — long enough to survive a weekend,
 * short enough that a leaked link expires on its own.
 */
export const INVITE_TOKEN_EXPIRY_HOURS = 24 * 7;

/**
 * Where a consumer's admin serves the accept-invite page. Mirrors the
 * reset-password / verify-email path family; the link is built against the
 * app's public base URL.
 */
export const ACCEPT_INVITE_PATH = "/admin/accept-invite";

/** SHA-256 hex digest of the raw token. Only the digest is ever stored. */
export function hashInviteToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

/** A freshly generated invite token: the raw value, its hash, and its expiry. */
export interface InviteTokenValue {
  /** The raw, single-use token. Handed to the admin once and never stored. */
  token: string;
  /** SHA-256 digest of {@link token} — this is what the database keeps. */
  tokenHash: string;
  /** When the link stops working. */
  expiresAt: Date;
}

/**
 * Generate a 256-bit CSPRNG token with its hash and expiry. Pure computation —
 * the caller is responsible for persisting the hash.
 */
export function generateInviteTokenValue(): InviteTokenValue {
  const token = randomBytes(32).toString("hex");
  return {
    token,
    tokenHash: hashInviteToken(token),
    // The whole second the instant falls in: a column that keeps whole
    // seconds rounds milliseconds rather than cutting them, which would
    // store an expiry later than the one computed.
    expiresAt: wholeSecondExpiry(
      new Date(Date.now() + INVITE_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000)
    ),
  };
}

/**
 * The address an invite link will name, resolved as outbound email links are:
 * `NEXT_PUBLIC_APP_URL`, else the request's known address, else, with no
 * request, Vercel's production address. Null when the site has none: the
 * invite is still made, and its link is the path alone, which the admin
 * completes with the address it is open on. A request's unknown `Host` or
 * forwarded host is never used, so a forger cannot shape the link.
 */
export function inviteLinkOrigin(): string | null {
  return getPublicOrigin();
}

/**
 * What the response for an invite with a path-only link says: no email went
 * out, and the setting that gives the link an address.
 */
export const INVITE_ADDRESS_MISSING_NOTICE =
  "No invite email was sent, and this link has no address: open it on the address your site is served on. Set NEXT_PUBLIC_APP_URL so invite links and emails carry your site's address.";

/**
 * Build the copyable set-password link from a raw token, on `origin` as
 * {@link inviteLinkOrigin} gave it. With no origin, the path alone.
 */
export function buildAcceptInviteLink(
  rawToken: string,
  origin: string | null
): string {
  return `${origin ?? ""}${ACCEPT_INVITE_PATH}?token=${encodeURIComponent(rawToken)}`;
}
