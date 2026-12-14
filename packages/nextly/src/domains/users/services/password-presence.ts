/**
 * Whether an account has a password, judged from its stored hash.
 *
 * The one definition of it: the check by user id
 * (`UserAccountService.hasPassword`) and the profile's own read of the user
 * (`UserQueryService.getOwnUserById`) both ask this, so the two can never
 * answer differently for the same stored value.
 *
 * @module domains/users/services/password-presence
 */

/**
 * True when the stored hash is a non-empty string. The column is text on
 * every dialect, so anything else (null, an empty string, no row) is no
 * password.
 */
export function isPasswordSet(hash: unknown): boolean {
  return typeof hash === "string" && hash.length > 0;
}
