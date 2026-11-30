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

/** Sign out and forget the sign-in; the exit code. */
export async function runLogout(
  given: string,
  deps: LogoutDeps
): Promise<number> {
  const site = siteOrigin(given);
  if (site === null) {
    deps.logger.error(
      "Give the site's https address, for example `nextly logout https://example.com`."
    );
    return 1;
  }
  const { store } = await deps.openStore();
  const stored = await store.read(site);
  if (stored === null) {
    deps.logger.info(`This command line is not signed in to ${site}.`);
    return 0;
  }
  const fresh = await freshSignIn(stored, {
    store,
    settingsFolder: deps.settingsFolder,
    fetch: deps.fetch,
    now: deps.now,
  });
  const onSite =
    fresh.kind === "fresh"
      ? await revokeOnSite(site, fresh.signIn.accessToken, deps.fetch)
      : fresh.kind;
  await store.remove(site);
  if (onSite === "unreachable") {
    deps.logger.warn(
      `Could not reach ${site}, so the sign-in is removed from this machine only. ` +
        "It stays live on the site until it ends or is revoked under Connected apps and devices."
    );
    return 1;
  }
  deps.logger.success(`Signed out of ${site}.`);
  return 0;
}

/** The action of `nextly logout`, loaded when it runs. */
export async function logoutAction(
  site: string,
  _options: unknown,
  command: Command
): Promise<void> {
  const context = createContext(command.optsWithGlobals<GlobalOptions>());
  const folder = settingsFolder();
  process.exitCode = await runLogout(site, {
    fetch: (url, init) => fetch(url, init),
    openStore: () =>
      openSignInStore({ settingsFolder: folder, projectFolder: context.cwd }),
    settingsFolder: folder,
    logger: context.logger,
    now: Date.now,
  });
}
