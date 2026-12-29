import { accountById, type AccountsDb } from "../storage/accounts";

import { ACCOUNT_ID } from "./input";

/**
 * Where an account stands, for the site's own code:
 *
 * - `active`: it signs in, with whether its address is verified;
 * - `deactivated`: it is kept but signs in nowhere until reactivated, with
 *   when it was deactivated;
 * - `deleted`: there is no account with that id. Deleting an account keeps
 *   nothing of it, so an id that never named one reads the same.
 *
 * A union on `status` rather than a nullable record, so a caller tells a
 * deactivated account from a deleted one by a field it must switch on,
 * never by which nothing it got back.
 *
 * @experimental
 */
export type AccountStatus =
  | { readonly status: "active"; readonly verified: boolean }
  | { readonly status: "deactivated"; readonly deactivatedAt: Date }
  | { readonly status: "deleted" };

/**
 * Where the account `accountId` names stands. Reads only. Anything that could
 * name no account (not text, empty, or longer than any account's id) is
 * answered as an id that names none, without asking the database, by the
 * same bound the staff routes read an id with.
 */
export async function accountStatus(
  db: AccountsDb,
  accountId: unknown
): Promise<AccountStatus> {
  const parsed = ACCOUNT_ID.safeParse(accountId);
  if (!parsed.success) return { status: "deleted" };
  const account = await accountById(db, parsed.data);
  if (account === null) return { status: "deleted" };
  if (account.deactivatedAt !== null) {
    return { status: "deactivated", deactivatedAt: account.deactivatedAt };
  }
  return { status: "active", verified: account.verifiedAt !== null };
}
