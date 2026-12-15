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

import { NextlyError } from "../../errors/nextly-error";
import { createContext, type GlobalOptions } from "../context";
import { reportDryRun } from "../dry-run";
import type { CliError } from "../errors";
import {
  phoneSignInOff,
  signInAccountRefused,
  signInDenied,
  signInNotFinished,
  signInNotStarted,
  signInPageNotOnSite,
  signInSiteNotHttps,
  signInSiteUnreachable,
  signInTimedOut,
} from "../errors/areas/sign-in";
import {
  openSignInStore,
  type SignInStore,
  type StoredSignIn,
} from "../keychain";
import { withRenewalLock } from "../keychain/renewal-lock";
import { settingsFolder } from "../local-settings";
import { addressToOpen, openInBrowser, signInOrigin } from "../open-address";
import { siteAddressOf } from "../saved-sites";
import type { Logger } from "../utils/logger";

import { listenForRedirect } from "./login-loopback";
import {
  callSite,
  siteMessage,
  terminalText,
  type SiteAnswer,
  type SiteFetch,
} from "./login-site";
import { inMemory, type SiteSignOut, signOutOnSite } from "./logout";

/** How long the command line waits for the person to approve. */
const APPROVAL_WAIT_MS = 10 * 60_000;

/** What `nextly login` runs with: the outside world, replaceable in tests. */
export interface LoginDeps {
  fetch: SiteFetch;
  /** The person's settings folder, where a renewal takes its lock. */
  settingsFolder: string;
  /**
   * How long to wait for the site's lock before giving up: the lock's own
   * thirty seconds unless a test asks for less.
   */
  lockWaitMs?: number;
  openStore: () => Promise<{ store: SignInStore; warning: string | null }>;
  /** Whether a browser opened: false sends the person to phone sign-in. */
  openBrowser: (address: URL) => boolean | Promise<boolean>;
  listen: typeof listenForRedirect;
  logger: Pick<Logger, "info" | "warn" | "error" | "success" | "debug">;
  device: () => { machine: string; system: string };
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface LoginOptions {
  /** Sign in by phone even where a browser could be opened. */
  device?: boolean;
  /** Say what it would do; sign in to nothing and keep nothing. */
  dryRun?: boolean;
}

/** What a finish step's answer means when it did not sign in, by its status. */
const REFUSED_BY_STATUS: Record<string, (site: string) => CliError> = {
  denied: signInDenied,
  expired: signInTimedOut,
  "phone-sign-in-off": phoneSignInOff,
  "account-refused": signInAccountRefused,
};

/**
 * The answer of a step that should have finished the sign-in: the sign-in
 * the site handed over, or the error saying why it did not.
 */
function finishedFrom(
  answer: SiteAnswer | null,
  site: string
): Record<string, unknown> {
  if (answer === null) throw signInSiteUnreachable(site);
  const status = answer.body.status;
  if (answer.status === 200 && status === "signed-in") return answer.body;
  const refused =
    typeof status === "string" ? REFUSED_BY_STATUS[status] : undefined;
  throw refused ? refused(site) : signInNotFinished(site, siteMessage(answer));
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

/** A page or link the site sent, opened or shown only on the site itself. */
function onSite(site: string, given: unknown): URL {
  const address =
    typeof given === "string"
      ? addressToOpen(new URL(given, site).href, { site })
      : null;
  if (address === null) throw signInPageNotOnSite(site);
  return address;
}

/**
 * The browser way: the sign-in the site handed over, or null when no
 * browser could be opened, so the caller offers phone sign-in instead.
 */
async function browserSignIn(
  site: string,
  deps: LoginDeps
): Promise<Record<string, unknown> | null> {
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
    if (started === null) throw signInSiteUnreachable(site);
    const { requestId } = started.body;
    if (started.status !== 201 || typeof requestId !== "string") {
      throw signInNotStarted(site, siteMessage(started));
    }
    const page = onSite(site, started.body.page);
    if (!(await deps.openBrowser(page))) return null;
    deps.logger.info(
      `Opened your browser to sign in to ${site}. If it did not open, visit:\n  ${page.href}`
    );
    const answer = await listener.answer;
    if (answer.kind === "denied") throw signInDenied(site);
    if (answer.kind === "timed-out") throw signInTimedOut(site);
    return finishedFrom(
      await callSite(
        deps.fetch,
        site,
        `/cli-sign-in/browser/${requestId}/token`,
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

/** A phone sign-in the site started: what to show, and how to wait for it. */
interface StartedPhoneSignIn {
  userCode: string;
  pollToken: string;
  link: URL;
  /** When the sign-in ends unapproved, in milliseconds. */
  endsAt: number;
  everyMs: number;
}

/** A phone sign-in's code as the site shows it: four letters, a dash, four. */
const USER_CODE_SHAPE = /^[A-Z]{4}-[A-Z]{4}$/;

/**
 * How long to wait between polls: the site's interval, kept between a
 * second and a minute, so a site that asks for none never has the command
 * poll it in a tight loop, and one that asks for hours never stops it.
 */
function pollEveryMs(intervalSeconds: unknown): number {
  const seconds =
    typeof intervalSeconds === "number" && Number.isFinite(intervalSeconds)
      ? Math.min(Math.max(intervalSeconds, 1), 60)
      : 5;
  return seconds * 1000;
}

/** Ask the site to start a phone sign-in, and read its answer. */
async function startPhoneSignIn(
  site: string,
  deps: LoginDeps
): Promise<StartedPhoneSignIn> {
  const started = await callSite(deps.fetch, site, "/cli-sign-in/phone", {
    body: deps.device(),
  });
  if (started === null) throw signInSiteUnreachable(site);
  // The one refusal a site answers a phone sign-in's start with as a
  // conflict: its configuration turns phone sign-in off.
  if (started.status === 409) throw phoneSignInOff(site);
  const { userCode, pollToken, pageWithCode, intervalSeconds } = started.body;
  // The code is printed for the person to compare: only one of its shape,
  // eight letters, is, so nothing else the site sends reaches the terminal.
  if (
    started.status !== 201 ||
    typeof userCode !== "string" ||
    !USER_CODE_SHAPE.test(userCode) ||
    typeof pollToken !== "string"
  ) {
    throw signInNotStarted(site, siteMessage(started));
  }
  return {
    userCode,
    pollToken,
    link: onSite(site, pageWithCode),
    // This machine's own ten minutes, never the site's expiresAt: that is by
    // the site's clock, and a machine whose clock runs ahead would end the
    // wait before its first poll. The site answers "expired" by its own
    // clock when the sign-in ends there.
    endsAt: deps.now() + APPROVAL_WAIT_MS,
    everyMs: pollEveryMs(intervalSeconds),
  };
}

/** The phone way: show the code and the link, then wait for the approval. */
async function phoneSignIn(
  site: string,
  deps: LoginDeps
): Promise<Record<string, unknown>> {
  const started = await startPhoneSignIn(site, deps);
  deps.logger.info(
    `To sign in to ${site}, open this link on a device where you are signed in to its admin:\n` +
      `  ${started.link.href}\n` +
      `Check that it shows the code ${started.userCode}, then approve.`
  );
  while (deps.now() < started.endsAt) {
    // Never past the wait's own end.
    await deps.sleep(
      Math.min(started.everyMs, Math.max(started.endsAt - deps.now(), 0))
    );
    const answer = await callSite(
      deps.fetch,
      site,
      "/cli-sign-in/phone/token",
      {
        body: { pollToken: started.pollToken },
      }
    );
    if (answer?.status === 200 && answer.body.status === "pending") continue;
    return finishedFrom(answer, site);
  }
  throw signInTimedOut(site);
}

/**
 * Sign in and keep the sign-in. A sign-in that does not finish ends in a
 * CLI error naming why; with `--dry-run`, says what it would do and does
 * none of it: no call to the site and nothing kept.
 */
export async function runLogin(
  given: string,
  options: LoginOptions,
  deps: LoginDeps
): Promise<void> {
  const site = signInOrigin(given);
  if (site === null) throw signInSiteNotHttps("login");
  // Where the sign-in will be kept, and what it replaces, before the site is
  // asked for anything: a store that refuses, or a damaged sign-in file,
  // then ends the command before a sign-in is made that nothing could keep.
  const { store, warning } = await deps.openStore();
  const earlier = await store.readEach(site);
  if (options.dryRun) {
    reportLoginDryRun(site, options, store, earlier.length > 0, deps);
    return;
  }
  const tokens = await signInOneWay(site, options, deps);
  const stored = storedFrom(site, tokens);
  if (stored === null) throw signInNotFinished(site, null);
  if (warning) deps.logger.warn(warning);
  const displaced = await keepReplacing(store, stored, deps);
  for (const each of displaced) await signOutEarlier(each, deps);
  // Who it is signed in as, so a person signed in to the admin as someone
  // else notices before the command line acts as them.
  const email =
    typeof tokens.email === "string" ? terminalText(tokens.email) : "";
  deps.logger.success(
    email !== "" ? `Signed in to ${site} as ${email}.` : `Signed in to ${site}.`
  );
}

/** What `--dry-run` says `nextly login` would do, doing none of it. */
function reportLoginDryRun(
  site: string,
  options: LoginOptions,
  store: SignInStore,
  replacesEarlier: boolean,
  deps: LoginDeps
): void {
  reportDryRun(deps.logger, {
    changes: [
      {
        action: "run",
        target: options.device
          ? `a phone sign-in to ${site}`
          : `a sign-in to ${site} through the browser, or by phone where no browser opens`,
      },
      { action: "write", target: `the sign-in to ${store.location}` },
      ...(replacesEarlier
        ? [
            {
              action: "run",
              target: `a revoke of the earlier sign-in on ${site}`,
            },
          ]
        : []),
    ],
  });
}

/** Sign in through the browser, or by phone where none opens or asked to. */
async function signInOneWay(
  site: string,
  options: LoginOptions,
  deps: LoginDeps
): Promise<Record<string, unknown>> {
  const tokens = options.device ? null : await browserSignIn(site, deps);
  if (tokens !== null) return tokens;
  if (!options.device) {
    deps.logger.info(
      "No browser could be opened here, so sign in by phone instead."
    );
  }
  return phoneSignIn(site, deps);
}

/**
 * Keep the new sign-in as the site's only one, and give back what it
 * displaced, to be signed out. Kept under the site's own lock, as a renewal
 * is: what it replaces is read there, at the moment of replacing, so two
 * logins to one site that overlap each sign out exactly what the other kept
 * before it. A keep that fails is undone (`undoUnkept`), then thrown.
 */
async function keepReplacing(
  store: SignInStore,
  stored: StoredSignIn,
  deps: LoginDeps
): Promise<StoredSignIn[]> {
  let kept: { displaced: StoredSignIn[]; failure: Error | null };
  try {
    kept = await withRenewalLock(
      deps.settingsFolder,
      stored.issuer,
      async () => {
        const displaced = await store.readEach(stored.issuer);
        try {
          await store.replace(stored);
          return { displaced, failure: null };
        } catch (error) {
          // Kept as thrown, to end the command with once the lock is given
          // back.
          return { displaced, failure: asError(error) };
        }
      },
      deps.lockWaitMs === undefined ? {} : { waitMs: deps.lockWaitMs }
    );
  } catch (error) {
    // The lock was never had (another command held it past the wait), or
    // what it would replace could not be read: nothing was replaced, and
    // the new sign-in is kept nowhere, so it is revoked before the command
    // ends.
    await signOutKeptNowhere(stored, deps).catch(() => undefined);
    throw asError(error);
  }
  if (kept.failure === null) return kept.displaced;
  // Signed out outside the lock, which a renewal made to sign out takes.
  await undoUnkept(store, stored, kept.displaced, deps);
  throw kept.failure;
}

/** What was thrown, as an error: anything else is named as one. */
function asError(thrown: unknown): Error {
  return thrown instanceof Error
    ? thrown
    : NextlyError.internal({ logContext: { reason: "sign-in-not-kept" } });
}

/**
 * After a keep failed: nothing here holds the new sign-in, so nothing could
 * ever revoke it later. Revoke it now with the access token just issued,
 * and remove it where a write got far enough to put it. A replace can fail
 * after clearing an earlier sign-in (the keychain took the new one, and the
 * fallback file after it failed): with no copy of it kept any more, it is
 * signed out on the site too. One the store still holds is left as it was.
 */
async function undoUnkept(
  store: SignInStore,
  stored: StoredSignIn,
  displaced: StoredSignIn[],
  deps: LoginDeps
): Promise<void> {
  await signOutKeptNowhere(stored, deps).catch(() => undefined);
  if (await stillHeld(store, stored)) {
    await store.remove(stored.issuer).catch(() => false);
  }
  for (const each of displaced) {
    if (!(await stillHeld(store, each))) {
      await signOutEarlier(each, deps).catch(() => undefined);
    }
  }
}

/**
 * Sign out, on the site, the sign-in a new one has just replaced here: with
 * no copy kept any more, nothing else could ever revoke it. Renewed first
 * when its access token is due, in memory only, so the new sign-in already
 * kept is never written over. A sign-out that fails is said, and the new
 * sign-in stands; one that throws fails the same way, so the earlier copies
 * after it are still signed out.
 */
async function signOutEarlier(
  earlier: StoredSignIn,
  deps: LoginDeps
): Promise<void> {
  // Only the renewal made first can throw (the site's lock held past its
  // wait), and then the site was never asked to revoke it.
  const onSite = await signOutOnSite(earlier, {
    store: inMemory(earlier),
    settingsFolder: deps.settingsFolder,
    fetch: deps.fetch,
    now: deps.now,
    lockWaitMs: deps.lockWaitMs,
  }).catch(() => null);
  if (onSite !== null && onSite.kind !== "not-revoked") return;
  deps.logger.warn(
    `Your earlier sign-in to ${earlier.site} could not be revoked: ${whyNotRevoked(onSite)}. ` +
      "It ends on its own 90 days after it was made, or after 30 days unused."
  );
}

/** Why an earlier sign-in was not revoked; null when its renewal threw. */
function whyNotRevoked(
  onSite: Extract<SiteSignOut, { kind: "not-revoked" }> | null
): string {
  if (onSite === null) return "it could not be renewed first";
  if (onSite.redirect !== null) return "the site answered with a redirect";
  return onSite.status !== null
    ? `the site answered ${onSite.status}`
    : "the site could not be reached";
}

/** Whether `store` still holds `signIn`; one it cannot read holds nothing. */
async function stillHeld(
  store: Pick<SignInStore, "readEach">,
  signIn: StoredSignIn
): Promise<boolean> {
  const held = await store.readEach(signIn.issuer).catch(() => []);
  return held.some(kept => kept.credentialId === signIn.credentialId);
}

/** Sign out, on the site, a sign-in made just now that could not be kept. */
async function signOutKeptNowhere(
  signIn: StoredSignIn,
  deps: LoginDeps
): Promise<void> {
  await signOutOnSite(signIn, {
    store: inMemory(signIn),
    settingsFolder: deps.settingsFolder,
    fetch: deps.fetch,
    now: deps.now,
  });
}

/** The outside world as a real run meets it. */
function realDeps(cwd: string, logger: LoginDeps["logger"]): LoginDeps {
  return {
    fetch: (url, init) => fetch(url, init),
    settingsFolder: settingsFolder(),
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
  // A site the project saves may be named by its saved name.
  const address = await siteAddressOf(site, context.cwd);
  await runLogin(address, options, realDeps(context.cwd, context.logger));
}
