/**
 * The scopes this site's sign-in knows, and the level each set stands for.
 *
 * `read` reads; `drafts` reads and writes drafts, so it always comes with
 * `read`. `offline_access` is what some apps add to ask for a refresh token.
 * Every connection has one, so asking changes nothing, and it is never among
 * the scopes granted.
 *
 * @module oauth/sign-in/scopes
 */
import { SIGN_IN_REQUEST_BUDGET } from "../limits";

import type { AccessLevel } from "./ceiling";

/** The scopes a pass can carry: what the protected resource names. */
export const RESOURCE_SCOPES: readonly string[] = ["read", "drafts"];

/** Every scope an app may ask for: what the authorization server names. */
export const REQUESTABLE_SCOPES: readonly string[] = [
  ...RESOURCE_SCOPES,
  "offline_access",
];

/** The scopes `level` grants, as a token's answer names them. */
export function scopeOfLevel(level: AccessLevel): string {
  return level === "draft" ? "read drafts" : "read";
}

/**
 * The level a `scope` parameter asks for, or null for one that names a scope
 * this site has none of, or is longer than a request may carry. Absent, it
 * asks to read.
 */
export function levelAsked(scope: string | undefined): AccessLevel | null {
  if (scope === undefined) return "read";
  if (scope.length > SIGN_IN_REQUEST_BUDGET.scope) return null;
  const names = scope.split(" ").filter(name => name !== "");
  if (!names.every(name => REQUESTABLE_SCOPES.includes(name))) return null;
  return names.includes("drafts") ? "draft" : "read";
}
