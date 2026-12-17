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
} from "./index";

/** What following a held run needs, each part replaceable in a test. */
export interface FollowOnSiteDeps {
  readonly fetch: SiteFetch;
  /** Writes one line for the person, on standard error. */
  readonly write: (line: string) => void;
  /** Whether the run is a person's own (not an agent's), whose browser may be opened. */
  readonly person: boolean;
  readonly open?: (address: URL) => Promise<boolean>;
  readonly qr?: (address: URL) => Promise<string[]>;
  /** Aborted when the person stops waiting. Defaults to Ctrl-C. */
  readonly signal?: AbortSignal;
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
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
  if (deps.person && (await (deps.open ?? openInBrowser)(address))) {
    deps.write("Opened the approval page in your browser.");
  }
}

/** How the run ends once following its request ended as `followed`. */
function endingOf(
  followed: Followed,
  approval: HeldApproval,
  write: (line: string) => void
): FollowedRun {
  if (followed.kind === "decided") {
    for (const line of decidedLines(followed.approval)) write(line);
    return {
      exitCode: decidedExitCode(followed.approval.state),
      state: followed.approval.state,
      errors: [],
    };
  }
  write(`Stopped waiting. The request is still open: ${approval.link}`);
  // Still waiting for a person: the run ends as a held run does.
  return {
    exitCode: 5,
    state: "waiting",
    errors: followed.kind === "lost" ? [followed.error] : [],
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
  try {
    const followed = await followApproval({
      read: () => approvalOnSite(site, approval.id, deps.fetch),
      pause: deps.pause ?? pauseFor,
      signal,
      moved: now => {
        if (now.state === "approved") deps.write("Approved. Running it now.");
      },
    });
    return endingOf(followed, approval, deps.write);
  } finally {
    interrupt?.release();
  }
}
