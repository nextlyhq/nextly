"use client";

/**
 * The approval page's state (@experimental): the request read for the page,
 * read again every few seconds while an approved one runs, and the person's
 * decision sent once at a time.
 *
 * A decision the server can't take is never shown as an error. A request
 * decided already (from another device, or by an earlier tap) is read again
 * and shown as it stands, with the tap kept so the page can say when it
 * didn't count. An approval refused while the request still waits keeps the
 * request on screen with why, so the person can still say no.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { isApiError } from "@admin/lib/api/parseApiError";
import {
  decideApproval,
  readApproval,
  type ApprovalHandOver,
  type ApprovalPageView,
} from "@admin/services/approvalsApi";

import type { ApprovalBlocked } from "./approval-words";

/** How often an approved request still running is read again. */
const APPROVAL_RUNNING_READ_MS = 3000;

/** The person's two answers. */
export type ApprovalChoice = "approve" | "refuse";

/** Where the page stands. */
export type ApprovalPageState =
  | { kind: "loading" }
  /** The request could not be read: the connection, or the server. */
  | { kind: "load-failed" }
  /** No such request, or one the person may not decide. */
  | { kind: "not-found" }
  /** Someone else's request: no part of it is shown. */
  | { kind: "not-you"; signedInAs: string }
  | {
      kind: "own";
      view: ApprovalPageView;
      /** Why the last approval wasn't taken, while the request still waits. */
      blocked: ApprovalBlocked | null;
      /** A tap the server answered with the request decided already. */
      tapped: ApprovalChoice | null;
      /** The last answer could not be sent at all. */
      sendFailed: boolean;
      /**
       * The key the approved run handed over, shown once. Kept here, in the
       * page's state, and nowhere else: no cache, no storage, and a read of
       * the request never brings it back.
       */
      handOver: ApprovalHandOver | null;
    };

/** The page's state while it shows the person's own request. */
type OwnState = Extract<ApprovalPageState, { kind: "own" }>;

/** The page's state for `view`, nothing pending. */
function own(view: ApprovalPageView): OwnState {
  return {
    kind: "own",
    view,
    blocked: null,
    tapped: null,
    sendFailed: false,
    handOver: null,
  };
}

/** Why the server refused an approval, from its answer; null where it didn't. */
function blockedBy(error: unknown): ApprovalBlocked | null {
  if (!isApiError(error) || error.status !== 403) return null;
  const reason = error.data?.approvalBlocked;
  if (
    reason === "permission" ||
    reason === "ai-access-off" ||
    reason === "ai-access-locked"
  ) {
    return { reason };
  }
  return { reason: "other", message: error.message };
}

/**
 * The page's state once the decision `choice` on `about` is answered, from
 * `before`, the state it was sent from.
 *
 * - Taken: the request as the answer says it stands.
 * - Decided already (409): read again and shown as it stands, never as an
 *   error, with the tap kept so the page can say whether it counted.
 * - Not found: as for a read.
 * - An approval refused while the request waits (403): why, beside it.
 * - Anything else, the connection included: as before, saying it wasn't sent.
 */
async function answerOf(
  about: string,
  choice: ApprovalChoice,
  before: OwnState
): Promise<ApprovalPageState> {
  try {
    // The key goes beside the request, never inside the view the page reads
    // again, so a later read can't be taken for it.
    const { handOver, ...view } = await decideApproval(
      about,
      choice === "approve"
    );
    return { ...own(view), handOver: handOver ?? null };
  } catch (error: unknown) {
    if (isApiError(error) && error.status === 409) {
      return decidedAlready(about, choice, before);
    }
    if (isApiError(error) && error.status === 404) return { kind: "not-found" };
    const blocked = choice === "approve" ? blockedBy(error) : null;
    if (blocked === null) return unsentAsItStands(about, before);
    return refusedAsItStands(about, blocked, before);
  }
}

/**
 * An answer whose reply never came. It may have reached the site, which may
 * have decided and run the request before the reply was lost, so the request
 * is read again: decided, it is shown as it stands; still open, the page says
 * the answer may not have been sent and offers the answers again (an answer
 * repeated for a request decided since is answered as decided already).
 */
async function unsentAsItStands(
  about: string,
  before: OwnState
): Promise<ApprovalPageState> {
  try {
    const read = await readApproval(about);
    if (read.view !== "own") {
      return { kind: "not-you", signedInAs: read.signedInAs };
    }
    const open =
      read.state === "waiting" || (read.state === "approved" && !read.running);
    return open ? { ...own(read), sendFailed: true } : own(read);
  } catch {
    return { ...before, sendFailed: true };
  }
}

/**
 * A refused approval, against the request as it now stands. The route checks
 * the person may approve before it looks at the request, so a page left open
 * while the request was decided elsewhere is refused rather than told it was
 * decided: it is read again, and the refusal is shown only while the request
 * can still be approved or started.
 */
async function refusedAsItStands(
  about: string,
  blocked: ApprovalBlocked,
  before: OwnState
): Promise<ApprovalPageState> {
  try {
    const read = await readApproval(about);
    if (read.view !== "own") {
      return { kind: "not-you", signedInAs: read.signedInAs };
    }
    const open =
      read.state === "waiting" || (read.state === "approved" && !read.running);
    return open ? { ...own(read), blocked, sendFailed: false } : own(read);
  } catch {
    // Unread: the refusal is still true of what the page shows.
    return { ...before, blocked, sendFailed: false };
  }
}

/** The request read again after a decision found it decided already. */
async function decidedAlready(
  about: string,
  choice: ApprovalChoice,
  before: OwnState
): Promise<ApprovalPageState> {
  try {
    const read = await readApproval(about);
    return read.view === "own"
      ? { ...own(read), tapped: choice }
      : { kind: "not-you", signedInAs: read.signedInAs };
  } catch {
    return { ...before, sendFailed: true };
  }
}

/**
 * The request `id` for the page, and the person's decision on it.
 *
 * @experimental
 */
export function useApprovalRequest(id: string): {
  state: ApprovalPageState;
  /** Which answer is being sent, while it is. */
  busy: ApprovalChoice | null;
  /** How many decisions have been answered: the page moves focus on each. */
  answered: number;
  decide: (choice: ApprovalChoice) => void;
  retry: () => void;
} {
  // Each state is kept with the request it is about, so a page whose address
  // moves on shows nothing to decide until the new request is read.
  const [shown, setShown] = useState<{
    id: string;
    state: ApprovalPageState;
  } | null>(null);
  const [busy, setBusy] = useState<ApprovalChoice | null>(null);
  const [answered, setAnswered] = useState(0);
  const [attempt, setAttempt] = useState(0);
  // Moved on by a running request's read that failed, so the next is made.
  const [missedRead, setMissedRead] = useState(0);
  // Held outside state, so a second tap in the same moment sends nothing.
  const sending = useRef(false);

  const state: ApprovalPageState =
    shown?.id === id ? shown.state : { kind: "loading" };

  /** Show `next` for `about`, only while the page is still on it. */
  const settle = useCallback((about: string, next: ApprovalPageState) => {
    setShown(current =>
      current?.id === about ? { id: about, state: next } : current
    );
  }, []);

  useEffect(() => {
    // A page whose address moved to another request keeps nothing of the one
    // it showed, so coming back to that one shows it as read again, never as
    // it was on screen: a key shown once is gone for good.
    setShown(previous => (previous?.id === id ? previous : null));
    let current = true;
    readApproval(id).then(
      read => {
        if (!current) return;
        setShown({
          id,
          state:
            read.view === "not-you"
              ? { kind: "not-you", signedInAs: read.signedInAs }
              : own(read),
        });
      },
      (error: unknown) => {
        if (!current) return;
        setShown({
          id,
          state:
            isApiError(error) && error.status === 404
              ? { kind: "not-found" }
              : { kind: "load-failed" },
        });
      }
    );
    return () => {
      current = false;
    };
  }, [id, attempt]);

  // An approved request still running is read again until it ends. A read
  // that fails leaves the page as it is, and the next one tries again. One
  // approved but not running was never taken up: reading it again changes
  // nothing, so the page offers to start it instead.
  const runningView =
    state.kind === "own" &&
    state.view.state === "approved" &&
    state.view.running
      ? state.view
      : null;
  useEffect(() => {
    if (runningView === null) return;
    let current = true;
    const timer = setTimeout(() => {
      readApproval(id).then(
        read => {
          if (!current || read.view !== "own") return;
          setShown(previous =>
            previous?.id === id && previous.state.kind === "own"
              ? { id, state: { ...previous.state, view: read } }
              : previous
          );
        },
        () => {
          // Kept as shown; the view is unchanged, so the next read is asked
          // for here.
          if (current) setMissedRead(n => n + 1);
        }
      );
    }, APPROVAL_RUNNING_READ_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, runningView, missedRead]);

  const decide = useCallback(
    (choice: ApprovalChoice) => {
      if (sending.current) return;
      if (shown?.id !== id || shown.state.kind !== "own") return;
      const before: OwnState = shown.state;
      const about = id;
      sending.current = true;
      setBusy(choice);
      void (async () => {
        try {
          settle(about, await answerOf(about, choice, before));
        } finally {
          sending.current = false;
          setBusy(null);
          setAnswered(n => n + 1);
        }
      })();
    },
    [id, shown, settle]
  );

  const retry = useCallback(() => setAttempt(n => n + 1), []);

  return { state, busy, answered, decide, retry };
}
