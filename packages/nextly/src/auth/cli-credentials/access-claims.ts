/**
 * What a signed access token says for itself, before any stored credential is
 * read: its purpose, whose it is and for which audience, once its signature
 * holds. Whether the credential behind it still stands is the token service's
 * to answer (`service.ts`).
 *
 * @module auth/cli-credentials/access-claims
 */
import { decodeProtectedHeader } from "jose";

import { verifyToken } from "../jwt/verify";

import {
  purposeOfTokenTyp,
  purposesFor,
  tokenPurposeOf,
  type CliCredentialDoor,
  type CliCredentialPurpose,
} from "./purposes";

/** Why a token was refused. Callers answer every reason alike. */
export type CliCredentialRefusal =
  /** Not a token this site issued, or its credential is gone. */
  | "invalid"
  /** Past its end: the access token's, the idle end, or the sign-in's. */
  | "expired"
  /** Its credential, or the sign-in it came from, was revoked. */
  | "revoked"
  /** A refresh token already replaced; the sign-in is now revoked. */
  | "reused"
  /** A credential for another door. */
  | "wrong-door"
  /**
   * The person is inactive, gone, or had their sessions ended (a new
   * password set by an administrator, a deactivation) since it was made,
   * or, for an AI-app pass, no longer holds a role they held at consent.
   */
  | "account";

/** A refusal, by its reason. */
export type Refused = { ok: false; reason: CliCredentialRefusal };

export function refused(reason: CliCredentialRefusal): Refused {
  return { ok: false, reason };
}

/** The purpose an access token's header names, or null for any other. */
function purposeOfHeader(token: string): CliCredentialPurpose | null {
  try {
    return purposeOfTokenTyp(decodeProtectedHeader(token).typ);
  } catch {
    return null;
  }
}

/** What an access token claims, once its signature and purpose hold. */
export interface AccessClaims {
  purpose: CliCredentialPurpose;
  sub: string;
  cid: string;
  /** The audience the token was signed for, as its `aud` claim holds it. */
  aud: unknown;
  /** When it expires, from its `exp` claim. */
  expiresAt: Date;
}

/**
 * Read an access token presented at a door: its header must name a purpose
 * the door takes, which refuses a token for another door before any row is
 * read, and it must verify as that purpose under the site's secret.
 */
export async function readAccessToken(
  token: string,
  door: CliCredentialDoor,
  secret: string
): Promise<AccessClaims | Refused> {
  const purpose = purposeOfHeader(token);
  if (!purpose) return refused("invalid");
  if (!purposesFor(door).includes(purpose)) return refused("wrong-door");
  const verified = await verifyToken(token, secret, tokenPurposeOf(purpose));
  if (!verified.valid) {
    return refused(verified.reason === "expired" ? "expired" : "invalid");
  }
  const { sub, cid, exp, aud } = verified.payload;
  if (
    typeof sub !== "string" ||
    typeof cid !== "string" ||
    typeof exp !== "number"
  ) {
    return refused("invalid");
  }
  return { purpose, sub, cid, aud, expiresAt: new Date(exp * 1000) };
}

/**
 * The id of the AI-app pass `accessToken` was signed for at `audience`, or null
 * for any other token: read from the token alone, with no database. It says
 * whose calls to count and admits nothing: whether the pass still stands is
 * `verifyAiAppPass`'s to answer. The id stays the same for as long as the
 * connection does, whatever token of it is presented.
 */
export async function aiAppPassIdOf(
  accessToken: string,
  audience: string,
  secret: string
): Promise<string | null> {
  const claims = await readAccessToken(accessToken, "ai-app", secret);
  return "ok" in claims || claims.aud !== audience ? null : claims.cid;
}
