/**
 * Following a run held for a person's approval on a saved site, in a
 * terminal: the request and its page are printed (with a QR code), the page
 * is opened in a person's own browser, and the request is read again until it
 * is decided, the person stops waiting (Ctrl-C), or it can no longer be read.
 *
 * Only an address on the site's own origin is opened or put in the QR code:
 * the site sends the link, and a link elsewhere is printed and nothing more.
 *
 * @module cli/approval-wait/follow-on-site
 */
import { NextlyError } from "../../errors/nextly-error";
import type { SiteFetch } from "../commands/login-site";
import { approvalOnSite } from "../door-client/approval-on-site";
import type { ReachedSite } from "../door-client/site-run";
import { addressToOpen, openInBrowser } from "../open-address";
import type { ApprovalState } from "../render/json-document";
import { interruptibleWait } from "../render/wait";

import {
  decidedExitCode,
  decidedLines,
  followApproval,
  heldLines,
  qrLines,
  type Followed,
  type HeldApproval,
  type ItemText,
} from "./index";

/** What following a held run needs, each part replaceable in a test. */
export interface FollowOnSiteDeps {
  readonly fetch: SiteFetch;
  /**
   * The caller's token for each read, renewed when due: a request waits up to an hour, longer
   * than a sign-in's access token lasts. Defaults to the token the run reached the site with.
   */
  readonly token?: () => Promise<string>;
  /** Writes one line for the person, on standard error. */
  readonly write: (line: string) => void;
  readonly open?: (address: URL) => Promise<boolean>;
  readonly qr?: (address: URL) => Promise<string[]>;
  /** Aborted when the person stops waiting. Defaults to Ctrl-C. */
  readonly signal?: AbortSignal;
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** What each operation that ran says it did, in its own words, once the request ran. */
  readonly itemText?: ItemText;
}

/** How a followed held run ends: its exit code, where its request stands, and any error. */
export interface FollowedRun {
  readonly exitCode: number;
  readonly state: ApprovalState;
  readonly errors: readonly unknown[];
}

/** Resolves after `ms`, or at once when `signal` is aborted, whichever comes first. */
function pauseFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Prints the held run's request (`before` first, such as its plan), with its
 * QR code, and opens its page for a person: only an address on the site's
 * own origin is drawn or opened.
 */
async function announceHeld(
  site: ReachedSite,
  approval: HeldApproval,
  before: readonly string[],
  deps: FollowOnSiteDeps
): Promise<void> {
  for (const line of [...before, ...heldLines(approval)]) deps.write(line);
  const address = addressToOpen(approval.link, { site: site.saved.url });
  if (address === null) return;
  for (const line of await (deps.qr ?? qrLines)(address)) deps.write(line);
  // Followed only for a person's own run (`followsHeldRun`), so their browser is the one opened.
  if (await (deps.open ?? openInBrowser)(address)) {
    deps.write("Opened the approval page in your browser.");
  }
}

/** How the run ends once following its request ended as `followed`. */
function endingOf(
  followed: Followed,
  approval: HeldApproval,
  write: (line: string) => void,
  itemText: ItemText | undefined
): FollowedRun {
  if (followed.kind === "decided") {
    for (const line of decidedLines(followed.approval, itemText)) write(line);
    return {
      exitCode: decidedExitCode(followed.approval.state),
      state: followed.approval.state,
      errors: [],
    };
  }
  write(
    followed.state === "approved"
      ? `Stopped waiting. It was approved and its run goes on: ${approval.link}`
      : `Stopped waiting. The request is still open: ${approval.link}`
  );
  // Not ended: the run ends as a held run does, with the last state read.
  return {
    exitCode: 5,
    state: followed.state,
    errors: followed.kind === "lost" ? [followed.error] : [],
  };
}

/** What a wait the person stopped rejects with: the follower reads it as their stop. */
function stoppedWaiting(): NextlyError {
  return NextlyError.internal({
    logContext: { reason: "approval-follow-stopped" },
  });
}

/**
 * `work`, or a rejection as soon as `signal` aborts, whichever comes first. `work` itself goes on:
 * only waiting for it stops.
 */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(stoppedWaiting());
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(stoppedWaiting());
    signal.addEventListener("abort", stop, { once: true });
    work.then(
      value => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(
          error instanceof Error
            ? error
            : NextlyError.internal({
                logContext: { reason: "approval-follow-token-failed" },
              })
        );
      }
    );
  });
}

/**
 * The caller's token for each read, as `deps.token` gives it, each renewal kept so the follower
 * can let it finish: a stop does not wait for a renewal, but a renewal is never cut short, since
 * it rotates the person's sign-in and keeps the new one.
 */
function tokens(deps: FollowOnSiteDeps, site: ReachedSite) {
  let renewing: Promise<unknown> = Promise.resolve();
  return {
    next(stop: AbortSignal): Promise<string> {
      const asked = (deps.token ?? (() => Promise.resolve(site.token)))();
      renewing = asked.catch(() => undefined);
      return untilStopped(asked, stop);
    },
    /** Settles once the last renewal has finished, kept or failed. */
    settled: () => renewing,
  };
}

/**
 * Prints the held run's request (`before` first, such as its plan), opens
 * its page for a person, and follows it on `site` until it ends.
 *
 * @experimental
 */
export async function followHeldRun(
  site: ReachedSite,
  approval: HeldApproval,
  before: readonly string[],
  deps: FollowOnSiteDeps
): Promise<FollowedRun> {
  await announceHeld(site, approval, before, deps);
  deps.write(
    "Waiting for the decision. Press Ctrl-C to stop waiting; the request stays open."
  );
  // Ctrl-C stops the waiting, never the request, as it stops following a background run.
  const interrupt = deps.signal === undefined ? interruptibleWait() : null;
  const signal =
    deps.signal ?? interrupt?.signal ?? new AbortController().signal;
  const token = tokens(deps, site);
  try {
    const followed = await followApproval({
      read: async stop =>
        approvalOnSite(
          site,
          await token.next(stop),
          approval.id,
          deps.fetch,
          stop
        ),
      pause: deps.pause ?? pauseFor,
      signal,
      moved: now => {
        if (now.state === "approved") deps.write("Approved. Running it now.");
      },
    });
    const ending = endingOf(followed, approval, deps.write, deps.itemText);
    // Said at once; the command ends once a renewal under way has kept the new sign-in.
    await token.settled();
    return ending;
  } finally {
    interrupt?.release();
  }
}
