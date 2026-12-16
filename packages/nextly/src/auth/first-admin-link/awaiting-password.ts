/**
 * Which accounts a first administrator's sign-in link may set a password for, and whose account a
 * link names: the one question the command that prints a link and the route that redeems it both
 * ask, so the two can never disagree about who a link is for.
 *
 * Loaded by the command and, when a link is redeemed or limited, by the route; never at boot.
 *
 * @module auth/first-admin-link/awaiting-password
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq } from "drizzle-orm";

import { getDialectTables } from "../../database/index";
import { isSuperAdminOrRefuse } from "../../services/lib/permissions";
import { normalizeAccountEmail } from "../credentials/account-email";

import {
  firstAdminLinkSecrets,
  FIRST_ADMIN_LINK_PURPOSE,
  type FirstAdminLinkSources,
} from "./first-admin-link";

/** The narrow view of the query builder these reads use. */
interface AccountReads {
  select(projection: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): Promise<
          Array<{
            id: unknown;
            email?: string;
            passwordHash?: string | null;
            mustChangePassword?: boolean | null;
          }>
        >;
      };
    };
  };
}

/** An account, by its id or by its email as sign-in spells it. */
export type AccountRef = { id: string } | { email: string };

/**
 * The id of the account `ref` names while it is an administrator made without a password and still
 * to choose one; `null` for any other account, or none. Only such an account is a first
 * administrator's link's to set a password for: an account with a password, even a temporary one
 * an administrator gave it, signs in with that, and an account without the super-admin role is
 * not one the command made.
 */
export async function firstAdminAwaitingPassword(
  adapter: DrizzleAdapter,
  ref: AccountRef
): Promise<string | null> {
  const { users } = getDialectTables(adapter.getCapabilities().dialect);
  const [account] = await adapter
    .getDrizzle<AccountReads>()
    .select({
      id: users.id,
      passwordHash: users.passwordHash,
      mustChangePassword: users.mustChangePassword,
    })
    .from(users)
    .where(
      "id" in ref
        ? eq(users.id, ref.id)
        : eq(users.email, normalizeAccountEmail(ref.email))
    )
    .limit(1);
  if (
    account === undefined ||
    account.passwordHash != null ||
    account.mustChangePassword !== true
  ) {
    return null;
  }
  const id = String(account.id);
  return (await isSuperAdminOrRefuse(id, adapter.getDrizzle())) ? id : null;
}

/**
 * The email of the account a live first administrator's link names, without spending it; `null`
 * for a link that is unknown, used, voided or expired, or names no account. The auth limit keys a
 * request whose client address cannot be resolved on this, as it keys the other stored tokens.
 */
export async function firstAdminLinkOwner(
  adapter: DrizzleAdapter,
  env: FirstAdminLinkSources["env"],
  token: string
): Promise<string | null> {
  const peeked = await firstAdminLinkSecrets({
    adapter: () => adapter,
    env,
  }).peekToken({ purpose: FIRST_ADMIN_LINK_PURPOSE, token });
  if (!peeked.ok) return null;
  const { users } = getDialectTables(adapter.getCapabilities().dialect);
  const [account] = await adapter
    .getDrizzle<AccountReads>()
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, peeked.subject))
    .limit(1);
  return account?.email ?? null;
}
