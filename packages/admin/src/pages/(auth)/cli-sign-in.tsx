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
  const [state, setState] = useState<CliSignInPageState>(
    requestId ? { kind: "loading" } : { kind: "refused", message: ENDED }
  );
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);

  useEffect(() => {
    if (!requestId) return;
    let current = true;
    describeBrowserSignIn(requestId).then(
      details => current && setState({ kind: "asking", details }),
      (error: unknown) =>
        current &&
        setState({ kind: "refused", message: apiErrorMessage(error, ENDED) })
    );
    return () => {
      current = false;
    };
  }, [requestId]);

  /** Send the choice, then the browser on to the command line with it. */
  async function decide(choice: "approve" | "deny"): Promise<void> {
    setBusy(choice);
    try {
      const redirect =
        choice === "approve"
          ? await approveBrowserSignIn(requestId)
          : await denyBrowserSignIn(requestId);
      setState({ kind: choice === "approve" ? "approved" : "denied" });
      if (redirect) window.location.assign(redirect);
    } catch (error: unknown) {
      setState({ kind: "refused", message: apiErrorMessage(error, ENDED) });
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
