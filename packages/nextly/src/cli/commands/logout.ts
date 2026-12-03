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
import { openSignInStore, type SignInStore } from "../keychain";
import { settingsFolder } from "../local-settings";
import type { Logger } from "../utils/logger";

import { freshSignIn } from "./login-renew";
import { callSite, siteOrigin, type SiteFetch } from "./login-site";

export interface LogoutDeps {
  fetch: SiteFetch;
  openStore: () => Promise<{ store: SignInStore; warning: string | null }>;
  settingsFolder: string;
  logger: Pick<Logger, "info" | "warn" | "error" | "success" | "debug">;
  now: () => number;
}

/** Revoke on the site: whether the site has ended the sign-in. */
async function revokeOnSite(
  site: string,
  accessToken: string,
  fetcher: SiteFetch
): Promise<"revoked" | "ended" | "unreachable"> {
  const answer = await callSite(fetcher, site, "/cli-sign-in/sign-out", {
    bearer: accessToken,
  });
  if (answer === null) return "unreachable";
  // Refused as no longer signed in: the site had ended it already.
  return answer.status === 200 ? "revoked" : "ended";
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
  const site = siteOrigin(given);
  if (site === null) throw signInSiteNotHttps("logout");
  const { store } = await deps.openStore();
  const stored = await store.read(site);
  if (stored === null) {
    deps.logger.info(`This command line is not signed in to ${site}.`);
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
  // A redirect from the site, on the renewal or the revoke, is met like a
  // site that cannot be reached: the person asked to be signed out here, so
  // the sign-in is removed here whatever the site answered, and the error
  // says the site never revoked it.
  let onSite: "revoked" | "ended" | "unreachable";
  let redirect: CliError | null = null;
  try {
    const fresh = await freshSignIn(stored, {
      store,
      settingsFolder: deps.settingsFolder,
      fetch: deps.fetch,
      now: deps.now,
    });
    onSite =
      fresh.kind === "fresh"
        ? await revokeOnSite(site, fresh.signIn.accessToken, deps.fetch)
        : fresh.kind;
  } catch (error) {
    if (
      !(error instanceof CliError) ||
      error.code !== "SIGN_IN_SITE_REDIRECTED"
    ) {
      throw error;
    }
    redirect = error;
    onSite = "unreachable";
  }
  await store.remove(site);
  if (redirect !== null) throw signedOutHereAfterRedirect(site, redirect);
  if (onSite === "unreachable") throw signOutSiteUnreachable(site);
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
  await runLogout(site, options, {
    fetch: (url, init) => fetch(url, init),
    openStore: () =>
      openSignInStore({ settingsFolder: folder, projectFolder: context.cwd }),
    settingsFolder: folder,
    logger: context.logger,
    now: Date.now,
  });
}
