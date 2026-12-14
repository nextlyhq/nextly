"use client";

/**
 * `/admin/cli-sign-in?request=…`: where `nextly login` opens the person's
 * browser to approve a command line's sign-in (@experimental).
 *
 * A signed-in page: a signed-out visitor is asked to sign in and comes back
 * here with the same request. Approving sends the browser on to the command
 * line's own listener on this machine, carrying a one-use code it alone can
 * spend; denying sends it there with the denial, so the terminal stops
 * waiting.
 */
import type { JSX } from "react";
import { useEffect, useState } from "react";

import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import {
  approveBrowserSignIn,
  denyBrowserSignIn,
  describeBrowserSignIn,
} from "@admin/services/cliSignInApi";

import {
  CliSignInDecision,
  type CliSignInPageState,
} from "./cli-sign-in-details";

interface CliSignInPageProps {
  searchParams?: Record<string, string | string[] | undefined>;
}

const ENDED =
  "This sign-in has ended or does not exist. Start it again from your terminal.";

export default function CliSignInPage({
  searchParams,
}: CliSignInPageProps): JSX.Element {
  const requestId =
    typeof searchParams?.request === "string" ? searchParams.request : "";
  // Each state is kept with the request it is about, and shown only while
  // the page is on that request: when the address names another, the page
  // shows nothing to decide until that one is looked up, so Approve and
  // Deny always act on the request whose details are on screen.
  const [shown, setShown] = useState<{
    requestId: string;
    state: CliSignInPageState;
  } | null>(null);
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const state: CliSignInPageState = !requestId
    ? { kind: "refused", message: ENDED }
    : shown?.requestId === requestId
      ? shown.state
      : { kind: "loading" };

  useEffect(() => {
    if (!requestId) return;
    let current = true;
    describeBrowserSignIn(requestId).then(
      details =>
        current && setShown({ requestId, state: { kind: "asking", details } }),
      (error: unknown) =>
        current &&
        setShown({
          requestId,
          state: { kind: "refused", message: apiErrorMessage(error, ENDED) },
        })
    );
    return () => {
      current = false;
    };
  }, [requestId]);

  /**
   * Record a decision's answer for `decided`, only while the page still holds
   * that request: one the address has moved on from since is not drawn over
   * the request now shown.
   */
  function settle(decided: string, next: CliSignInPageState): void {
    setShown(current =>
      current?.requestId === decided
        ? { requestId: decided, state: next }
        : current
    );
  }

  /** Send the choice, then the browser on to the command line with it. */
  async function decide(choice: "approve" | "deny"): Promise<void> {
    // The request whose details are on screen, never one the address has
    // moved on to since.
    if (shown?.requestId !== requestId || shown.state.kind !== "asking") return;
    const decided = shown.requestId;
    setBusy(choice);
    try {
      const redirect =
        choice === "approve"
          ? await approveBrowserSignIn(decided)
          : await denyBrowserSignIn(decided);
      settle(decided, { kind: choice === "approve" ? "approved" : "denied" });
      if (redirect) window.location.assign(redirect);
    } catch (error: unknown) {
      settle(decided, {
        kind: "refused",
        message: apiErrorMessage(error, ENDED),
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <CliSignInDecision
      state={state}
      busy={busy}
      onDecide={choice => void decide(choice)}
    />
  );
}
