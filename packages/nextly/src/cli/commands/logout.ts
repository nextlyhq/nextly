/**
 * `nextly logout <site>`: end this command line's sign-in to a site, on the
 * site and on this machine (@experimental).
 *
 * The site revokes the sign-in, and with it every agent pass made from it,
 * so a copy of its tokens is refused from then on; then the stored sign-in
 * is removed from the keychain or the private file. Where the site cannot
 * be reached, the sign-in is still removed here, and the command says it
 * stays live on the site until it is revoked from the admin or ends.
 *
 * @module cli/commands/logout
 */
import type { Command } from "commander";

import { createContext, type GlobalOptions } from "../context";
import { reportDryRun } from "../dry-run";
import {
  signedOutHereAfterRedirect,
  signInSiteNotHttps,
  signOutSiteUnreachable,
} from "../errors/areas/sign-in";
import { CliError } from "../errors/cli-error";
import {
  openSignInStore,
  type SignInStore,
  type StoredSignIn,
} from "../keychain";
import { withRenewalLock } from "../keychain/renewal-lock";
import { settingsFolder } from "../local-settings";
import { signInOrigin } from "../open-address";
import { siteAddressOf } from "../saved-sites";
import type { Logger } from "../utils/logger";

import { freshSignIn } from "./login-renew";
import { callSite, endedBySite, type SiteFetch } from "./login-site";

export interface LogoutDeps {
  fetch: SiteFetch;
  openStore: () => Promise<{ store: SignInStore; warning: string | null }>;
  settingsFolder: string;
  logger: Pick<Logger, "info" | "warn" | "error" | "success" | "debug">;
  now: () => number;
}

/**
 * What signing a sign-in out on its site came to. Only the site's own
 * answer that the sign-in has ended counts as ended: anything else it
 * answered, or no answer, or a redirect, leaves it not revoked, since it
 * may well still stand there.
 */
export type SiteSignOut =
  | { kind: "revoked" }
  | { kind: "ended" }
  | {
      kind: "not-revoked";
      /** The site's status, or null when it could not be reached. */
      status: number | null;
      /** The site's redirect, when that is what stopped it. */
      redirect: CliError | null;
    };

const notRevoked = (
  status: number | null,
  redirect: CliError | null = null
): SiteSignOut => ({ kind: "not-revoked", status, redirect });

/**
 * A store holding one sign-in in memory: a renewal made only to sign it out
 * is written here, never over the sign-in kept for the site.
 */
export function inMemory(
  signIn: StoredSignIn
): Pick<SignInStore, "readEach" | "write"> {
  let held = signIn;
  return {
    readEach: () => Promise.resolve([held]),
    write: renewed => {
      held = renewed;
      return Promise.resolve();
    },
  };
}

/** Revoke on the site with a good access token. */
async function revokeOnSite(
  site: string,
  accessToken: string,
  fetcher: SiteFetch
): Promise<SiteSignOut> {
  const answer = await callSite(fetcher, site, "/cli-sign-in/sign-out", {
    bearer: accessToken,
  });
  if (answer === null) return notRevoked(null);
  if (answer.status === 200) return { kind: "revoked" };
  if (endedBySite(answer)) return { kind: "ended" };
  return notRevoked(answer.status);
}

/**
 * Sign `stored` out on its site: renewed first when its access token is
 * due, then revoked. Shared by `nextly logout` and by `nextly login`, which
 * signs out the sign-in a new one replaces. A redirect, on the renewal or
 * the revoke, comes back as not revoked rather than thrown, so each caller
 * still does its part here.
 */
export async function signOutOnSite(
  stored: StoredSignIn,
  deps: {
    store: Pick<SignInStore, "readEach" | "write">;
    settingsFolder: string;
    fetch: SiteFetch;
    now: () => number;
    /** How long a renewal waits for the site's lock, for a test. */
    lockWaitMs?: number;
  }
): Promise<SiteSignOut> {
  try {
    const fresh = await freshSignIn(stored, deps);
    switch (fresh.kind) {
      case "fresh":
        return await revokeOnSite(
          stored.site,
          fresh.signIn.accessToken,
          deps.fetch
        );
      case "ended":
        return { kind: "ended" };
      case "unreachable":
        return notRevoked(null);
      case "refused":
        return notRevoked(fresh.status);
    }
  } catch (error) {
    if (error instanceof CliError && error.code === "SIGN_IN_SITE_REDIRECTED") {
      return notRevoked(null, error);
    }
    throw error;
  }
}

/**
 * Sign out and forget the sign-in. A site that cannot be reached ends in a
 * CLI error once the sign-in is removed here; with `--dry-run`, says what it
 * would do and does none of it: no call to the site and nothing removed.
 */
export async function runLogout(
  given: string,
  options: { dryRun?: boolean },
  deps: LogoutDeps
): Promise<void> {
  const site = signInOrigin(given);
  if (site === null) throw signInSiteNotHttps("logout");
  const { store, warning } = await deps.openStore();
  // Every sign-in kept for the site: after a keychain outage, the keychain
  // and the file may each hold one, and each is signed out.
  const held = await store.readEach(site);
  if (held.length === 0) {
    // With no keychain answering, only the file was looked in: a sign-in
    // kept in the keychain earlier may still be there, so this is not
    // "not signed in".
    deps.logger.info(
      warning === null
        ? `This command line is not signed in to ${site}.`
        : `No sign-in to ${site} is kept in ${store.location}. The system keychain could not be checked, so a sign-in kept there, if any, was not seen: run \`nextly logout\` again once the keychain answers.`
    );
    return;
  }
  if (options.dryRun) {
    reportDryRun(deps.logger, {
      changes: [
        {
          action: "run",
          target: `a revoke of this command line's sign-in on ${site}`,
        },
        { action: "remove", target: `the sign-in from ${store.location}` },
      ],
    });
    return;
  }
  // The person asked to be signed out here, so every sign-in is removed
  // here whatever the site answered; when the site did not revoke one (no
  // answer, an error, a redirect), the command ends saying so.
  const outcomes: SiteSignOut[] = [];
  for (const stored of held) {
    outcomes.push(
      await signOutOnSite(stored, {
        store,
        settingsFolder: deps.settingsFolder,
        fetch: deps.fetch,
        now: deps.now,
      })
    );
  }
  // Each copy it signed out is forgotten, and only those, under the site's
  // lock, where a login keeps a new sign-in: one kept by a login meanwhile
  // is never removed with them, which would leave it live with no copy.
  await withRenewalLock(deps.settingsFolder, site, async () => {
    for (const stored of held) await store.forget(stored);
  });
  const unrevoked = outcomes.find(
    (outcome): outcome is Extract<SiteSignOut, { kind: "not-revoked" }> =>
      outcome.kind === "not-revoked"
  );
  if (unrevoked !== undefined) {
    if (unrevoked.redirect !== null) {
      throw signedOutHereAfterRedirect(site, unrevoked.redirect);
    }
    throw signOutSiteUnreachable(site, unrevoked.status);
  }
  deps.logger.success(`Signed out of ${site}.`);
}

/** The action of `nextly logout`, loaded when it runs. */
export async function logoutAction(
  site: string,
  options: { dryRun?: boolean },
  command: Command
): Promise<void> {
  const context = createContext(command.optsWithGlobals<GlobalOptions>());
  const folder = settingsFolder();
  // A site the project saves may be named by its saved name.
  const address = await siteAddressOf(site, context.cwd);
  await runLogout(address, options, {
    fetch: (url, init) => fetch(url, init),
    openStore: () =>
      openSignInStore({ settingsFolder: folder, projectFolder: context.cwd }),
    settingsFolder: folder,
    logger: context.logger,
    now: Date.now,
  });
}
