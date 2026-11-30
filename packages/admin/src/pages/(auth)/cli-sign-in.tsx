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
  type CliSignInDetails,
} from "@admin/services/cliSignInApi";

import {
  CliSignInLoading,
  CliSignInOutcome,
  CliSignInRequestCard,
} from "./cli-sign-in-details";

interface CliSignInPageProps {
  searchParams?: Record<string, string | string[] | undefined>;
}

type PageState =
  | { kind: "loading" }
  | { kind: "asking"; details: CliSignInDetails }
  | { kind: "approved" | "denied" }
  | { kind: "refused"; message: string };

const ENDED =
  "This sign-in has ended or does not exist. Start it again from your terminal.";

export default function CliSignInPage({
  searchParams,
}: CliSignInPageProps): JSX.Element {
  const requestId =
    typeof searchParams?.request === "string" ? searchParams.request : "";
  const [state, setState] = useState<PageState>(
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

  if (state.kind === "loading") return <CliSignInLoading />;
  if (state.kind === "asking") {
    return (
      <CliSignInRequestCard
        details={state.details}
        busy={busy}
        onApprove={() => void decide("approve")}
        onDeny={() => void decide("deny")}
      />
    );
  }
  return <CliSignInOutcome outcome={state} />;
}
