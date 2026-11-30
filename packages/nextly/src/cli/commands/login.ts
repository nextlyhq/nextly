/**
 * `nextly login <site>`: sign this command line in to a live site
 * (@experimental).
 *
 * Through the browser by default: the command line listens on this machine's
 * loopback address, asks the site to start a sign-in with a PKCE challenge,
 * and opens the site's sign-in page, where the person, signed in to the
 * admin, approves; the browser returns to the listener with a code the
 * command line exchanges with its verifier. Where no browser can be opened,
 * or with `--device`, by phone: it shows a short code and a link to open on
 * a device signed in to the admin, and polls until the person approves.
 *
 * It takes no password or token, from an option or anywhere else, whoever
 * runs it: a person, an agent, or a script with no terminal. It prints the
 * page or link the person needs and nothing secret; the sign-in it receives
 * goes straight to the system keychain, or to a file only the person can
 * read, with a warning saying where.
 *
 * @module cli/commands/login
 */
import { createHash, randomBytes } from "node:crypto";
import { hostname, release, type } from "node:os";

import type { Command } from "commander";

import { createContext, type GlobalOptions } from "../context";
import {
  openSignInStore,
  type SignInStore,
  type StoredSignIn,
} from "../keychain";
import { settingsFolder } from "../local-settings";
import { addressToOpen, openInBrowser } from "../open-address";
import type { Logger } from "../utils/logger";

import { listenForRedirect } from "./login-loopback";
import {
  callSite,
  siteMessage,
  siteOrigin,
  type SiteAnswer,
  type SiteFetch,
} from "./login-site";

/** How long the command line waits for the person to approve. */
const APPROVAL_WAIT_MS = 10 * 60_000;

/** What `nextly login` runs with: the outside world, replaceable in tests. */
export interface LoginDeps {
  fetch: SiteFetch;
  openStore: () => Promise<{ store: SignInStore; warning: string | null }>;
  openBrowser: (address: URL) => boolean;
  listen: typeof listenForRedirect;
  logger: Pick<Logger, "info" | "warn" | "error" | "success" | "debug">;
  device: () => { machine: string; system: string };
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface LoginOptions {
  /** Sign in by phone even where a browser could be opened. */
  device?: boolean;
}

/** The sign-in a finished exchange or poll handed over, or why it did not. */
type Finished =
  | { ok: true; tokens: Record<string, unknown> }
  | { ok: false; message: string };

const failed = (message: string): Finished => ({ ok: false, message });

/** What the command line says when a sign-in it waited for did not finish. */
const STATUS_MESSAGES: Record<string, string> = {
  denied: "The sign-in was denied.",
  expired: "The sign-in was not approved in time. Run `nextly login` again.",
  "phone-sign-in-off":
    "Phone sign-in is turned off on this site. Sign in through the browser instead.",
  "account-refused": "This account can no longer sign in to the site.",
};

/** The answer of a step that should have finished the sign-in, read. */
function finishedFrom(answer: SiteAnswer | null, site: string): Finished {
  if (answer === null) return failed(`Could not reach ${site}.`);
  const status = answer.body.status;
  if (answer.status === 200 && status === "signed-in") {
    return { ok: true, tokens: answer.body };
  }
  if (typeof status === "string" && STATUS_MESSAGES[status]) {
    return failed(STATUS_MESSAGES[status]);
  }
  return failed(siteMessage(answer) ?? "The site refused the sign-in.");
}

/** The stored form of a sign-in the site handed over, or null when it is not one. */
function storedFrom(
  site: string,
  tokens: Record<string, unknown>
): StoredSignIn | null {
  const keys = [
    "credentialId",
    "accessToken",
    "accessTokenExpiresAt",
    "refreshToken",
    "signInEndsAt",
  ] as const;
  if (!keys.every(key => typeof tokens[key] === "string")) return null;
  const text = (key: (typeof keys)[number]) => String(tokens[key]);
  return {
    site,
    // The site signs its own people in, so its origin is its sign-in issuer.
    issuer: site,
    credentialId: text("credentialId"),
    accessToken: text("accessToken"),
    accessTokenExpiresAt: text("accessTokenExpiresAt"),
    refreshToken: text("refreshToken"),
    signInEndsAt: text("signInEndsAt"),
  };
}

/**
 * The browser way. Null when no browser could be opened, so the caller
 * offers phone sign-in instead.
 */
async function browserSignIn(
  site: string,
  deps: LoginDeps
): Promise<Finished | null> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const listener = await deps.listen({ state, timeoutMs: APPROVAL_WAIT_MS });
  try {
    const started = await callSite(deps.fetch, site, "/cli-sign-in/browser", {
      body: {
        codeChallenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        redirectUri: listener.redirectUri,
        state,
        ...deps.device(),
      },
    });
    if (started === null) return failed(`Could not reach ${site}.`);
    if (started.status !== 201 || typeof started.body.requestId !== "string") {
      return failed(
        siteMessage(started) ?? "The site would not start a sign-in."
      );
    }
    const page = addressToOpen(new URL(String(started.body.page), site).href, {
      site,
    });
    if (page === null) {
      return failed(
        "The site sent a sign-in page this command line will not open."
      );
    }
    if (!deps.openBrowser(page)) return null;
    deps.logger.info(
      `Opened your browser to sign in to ${site}. If it did not open, visit:\n  ${page.href}`
    );
    const answer = await listener.answer;
    if (answer.kind === "denied") return failed(STATUS_MESSAGES.denied);
    if (answer.kind === "timed-out") return failed(STATUS_MESSAGES.expired);
    return finishedFrom(
      await callSite(
        deps.fetch,
        site,
        `/cli-sign-in/browser/${started.body.requestId}/token`,
        {
          body: { code: answer.code, codeVerifier: verifier },
        }
      ),
      site
    );
  } finally {
    await listener.close();
  }
}

/** The phone way: show the code and the link, then wait for the approval. */
async function phoneSignIn(site: string, deps: LoginDeps): Promise<Finished> {
  const started = await callSite(deps.fetch, site, "/cli-sign-in/phone", {
    body: deps.device(),
  });
  if (started === null) return failed(`Could not reach ${site}.`);
  const { userCode, pollToken, pageWithCode, intervalSeconds, expiresAt } =
    started.body;
  if (
    started.status !== 201 ||
    typeof userCode !== "string" ||
    typeof pollToken !== "string" ||
    typeof pageWithCode !== "string"
  ) {
    return failed(
      siteMessage(started) ?? "The site would not start a phone sign-in."
    );
  }
  const link = addressToOpen(new URL(pageWithCode, site).href, { site });
  if (link === null) {
    return failed(
      "The site sent a sign-in link this command line will not show."
    );
  }
  deps.logger.info(
    `To sign in to ${site}, open this link on a device where you are signed in to its admin:\n` +
      `  ${link.href}\n` +
      `Check that it shows the code ${userCode}, then approve.`
  );
  const ends =
    typeof expiresAt === "string"
      ? Date.parse(expiresAt)
      : deps.now() + APPROVAL_WAIT_MS;
  const everyMs =
    (typeof intervalSeconds === "number" ? intervalSeconds : 5) * 1000;
  while (deps.now() < ends) {
    await deps.sleep(everyMs);
    const answer = await callSite(
      deps.fetch,
      site,
      "/cli-sign-in/phone/token",
      {
        body: { pollToken },
      }
    );
    if (answer?.status === 200 && answer.body.status === "pending") continue;
    return finishedFrom(answer, site);
  }
  return failed(STATUS_MESSAGES.expired);
}

/** Sign in and keep the sign-in; the exit code. */
export async function runLogin(
  given: string,
  options: LoginOptions,
  deps: LoginDeps
): Promise<number> {
  const site = siteOrigin(given);
  if (site === null) {
    deps.logger.error(
      "Give the site's https address, for example `nextly login https://example.com`."
    );
    return 1;
  }
  let finished = options.device ? null : await browserSignIn(site, deps);
  if (finished === null) {
    if (!options.device) {
      deps.logger.info(
        "No browser could be opened here, so sign in by phone instead."
      );
    }
    finished = await phoneSignIn(site, deps);
  }
  if (!finished.ok) {
    deps.logger.error(finished.message);
    return 1;
  }
  const stored = storedFrom(site, finished.tokens);
  if (stored === null) {
    deps.logger.error(
      "The site's answer was not a sign-in this command line can keep."
    );
    return 1;
  }
  const { store, warning } = await deps.openStore();
  if (warning) deps.logger.warn(warning);
  await store.write(stored);
  // Who it is signed in as, so a person signed in to the admin as someone
  // else notices before the command line acts as them.
  const email = finished.tokens.email;
  deps.logger.success(
    typeof email === "string"
      ? `Signed in to ${site} as ${email}.`
      : `Signed in to ${site}.`
  );
  return 0;
}

/** The outside world as a real run meets it. */
function realDeps(cwd: string, logger: LoginDeps["logger"]): LoginDeps {
  return {
    fetch: (url, init) => fetch(url, init),
    openStore: () =>
      openSignInStore({ settingsFolder: settingsFolder(), projectFolder: cwd }),
    openBrowser: address => openInBrowser(address),
    listen: listenForRedirect,
    logger,
    device: () => ({ machine: hostname(), system: `${type()} ${release()}` }),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: Date.now,
  };
}

/** The action of `nextly login`, loaded when it runs. */
export async function loginAction(
  site: string,
  options: LoginOptions,
  command: Command
): Promise<void> {
  const context = createContext(command.optsWithGlobals<GlobalOptions>());
  process.exitCode = await runLogin(
    site,
    options,
    realDeps(context.cwd, context.logger)
  );
}
