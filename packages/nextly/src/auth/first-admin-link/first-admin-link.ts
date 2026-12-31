/**
 * The one-time sign-in link a first administrator made without a password sets it with.
 *
 * `nextly users create --role admin` on a database on this machine, given no password, creates
 * the account with none and prints this link. Opening it shows the admin's set-password screen;
 * setting the password there spends the link. It issues no session: the person then signs in
 * through login, with every sign-in hook and challenge the site runs.
 *
 * The link is a one-purpose token of core's own (`plugins/security/one-time-secrets`): kept only
 * as an HMAC under a key derived from the install's secret, for this purpose and this account
 * alone, spent by one write only one caller can win, and void an hour after it is made. A new
 * link for the account voids the one before it.
 *
 * @module auth/first-admin-link/first-admin-link
 * @experimental
 */
import { CORE_SECRETS_OWNER } from "../../plugins/permissions/collect-permissions";
import {
  createOneTimeSecrets,
  type OneTimeSecrets,
  type SecretsAdapter,
} from "../../plugins/security/one-time-secrets";
import { vercelProductionOrigin } from "../../shared/lib/get-base-url";
import { generationsCurrentFirst } from "../../shared/lib/secret-generations";

/** What the link's token is for: no other purpose's token is taken, nor this one for another. */
export const FIRST_ADMIN_LINK_PURPOSE = "first-admin.set-password";

/** How long a link can be used: an hour, since it signs in the site's first administrator. */
export const FIRST_ADMIN_LINK_LIFETIME_MS: number = 60 * 60 * 1000;

/** Where the link lands: the admin's set-password screen, in its first-administrator mode. */
const FIRST_ADMIN_LINK_PATH = "/admin/reset-password";

/** The query value that puts the set-password screen in its first-administrator mode. */
const FIRST_ADMIN_LINK_MODE = "first-admin";

/** What the link's tokens are built from: the database, the install's secrets and a clock. */
export interface FirstAdminLinkSources {
  /** The adapter, read per call. */
  adapter: () => SecretsAdapter;
  /** The environment the install's secrets are read from: `NEXTLY_SECRET` and its previous ones. */
  env: Readonly<Record<string, string | undefined>>;
  /** The clock; injectable for tests. */
  now?: () => Date;
}

/** Core's one-purpose secrets, over `sources`. */
export function firstAdminLinkSecrets(
  sources: FirstAdminLinkSources
): OneTimeSecrets {
  return createOneTimeSecrets({
    owner: CORE_SECRETS_OWNER,
    adapter: sources.adapter,
    // The current secret first, as the helper writes with the head of the list; the earlier
    // ones stay readable, so a link made just before a rotation still works.
    secrets: () =>
      generationsCurrentFirst(
        sources.env.NEXTLY_SECRET,
        sources.env.NEXTLY_SECRET_PREVIOUS
      ),
    ...(sources.now === undefined ? {} : { now: sources.now }),
  });
}

/** A link's token, and when it stops working. */
export interface FirstAdminLinkToken {
  token: string;
  expiresAt: Date;
}

/**
 * Mints the link's token for the account `userId`, voiding any earlier one for it, so only the
 * newest link printed works.
 */
export async function issueFirstAdminLink(
  secrets: Pick<OneTimeSecrets, "mintToken">,
  userId: string
): Promise<FirstAdminLinkToken> {
  const minted = await secrets.mintToken({
    purpose: FIRST_ADMIN_LINK_PURPOSE,
    subject: userId,
    expiresInMs: FIRST_ADMIN_LINK_LIFETIME_MS,
    voidEarlier: true,
  });
  return { token: minted.token, expiresAt: minted.expiresAt };
}

/**
 * Spends the link's token: the account it was made for, or `null` when it is unknown, of another
 * purpose, already used, voided or expired. Only one caller can spend a token.
 */
export async function spendFirstAdminLink(
  secrets: Pick<OneTimeSecrets, "consumeToken">,
  token: string
): Promise<string | null> {
  const spent = await secrets.consumeToken({
    purpose: FIRST_ADMIN_LINK_PURPOSE,
    token,
  });
  return spent.ok ? spent.subject : null;
}

/**
 * The link to print: the site's address (`NEXT_PUBLIC_APP_URL`, else
 * Vercel's production address), the set-password screen in its
 * first-administrator mode, and the token. With no address configured, the
 * path alone, to open on the address the site is served on: no address is
 * guessed, since a link on a port the site does not serve reaches nothing.
 */
export function firstAdminLinkUrl(
  token: string,
  env: Readonly<Record<string, string | undefined>>
): string {
  const site =
    env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "") ||
    vercelProductionOrigin(env) ||
    "";
  const query = new URLSearchParams({ for: FIRST_ADMIN_LINK_MODE, token });
  return `${site}${FIRST_ADMIN_LINK_PATH}?${query.toString()}`;
}
