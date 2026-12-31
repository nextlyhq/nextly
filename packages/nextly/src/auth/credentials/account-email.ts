/**
 * How an account's email address is spelled for lookup.
 *
 * One function, because several places ask it, among them the account lookup and the auth
 * limiter that counts a sign-in against the account it names. Were they to
 * spell an address differently, `Ann@Example.com ` and `ann@example.com`
 * would find one account and still buy two budgets.
 *
 * @module auth/credentials/account-email
 */

/** `email` as the account lookup matches it: trimmed and lower-cased. */
export function normalizeAccountEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Whether two addresses are one account's address, spelled as the account lookup spells it. */
export function isSameAccountEmail(one: string, other: string): boolean {
  return normalizeAccountEmail(one) === normalizeAccountEmail(other);
}
