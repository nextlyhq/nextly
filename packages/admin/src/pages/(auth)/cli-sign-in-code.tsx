"use client";

/**
 * `/admin/cli-sign-in/code`: where a person approves a phone sign-in
 * (@experimental). `nextly login --device` shows a short code and this
 * page's link, with the code in it; opened without one, the page asks for
 * the code.
 *
 * A signed-in page: a signed-out visitor is asked to sign in and comes back
 * here with the same code. The page shows the code again beside what is
 * asking, to compare with the terminal's before approving. Entering codes
 * is limited per person, and a code works once and for ten minutes.
 */
import { Button, Input } from "@nextlyhq/ui";
import type { FormEvent, JSX } from "react";
import { useEffect, useState } from "react";

import { AuthStatusCard } from "@admin/components/shared/auth/AuthStatusCard";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import {
  approvePhoneSignIn,
  denyPhoneSignIn,
  findPhoneSignIn,
  type CliSignInDetails,
} from "@admin/services/cliSignInApi";

import {
  CliSignInLoading,
  CliSignInOutcome,
  CliSignInRequestCard,
} from "./cli-sign-in-details";

interface CliSignInCodePageProps {
  searchParams?: Record<string, string | string[] | undefined>;
}

type PageState =
  | { kind: "entering"; problem?: string }
  | { kind: "loading" }
  | { kind: "asking"; details: CliSignInDetails }
  | { kind: "approved" | "denied" }
  | { kind: "refused"; message: string };

const NOT_FOUND =
  "No sign-in is waiting for that code. Check the code in your terminal; it lasts ten minutes.";

export default function CliSignInCodePage({
  searchParams,
}: CliSignInCodePageProps): JSX.Element {
  const fromLink =
    typeof searchParams?.code === "string" ? searchParams.code : "";
  const [code, setCode] = useState(fromLink);
  const [state, setState] = useState<PageState>(
    fromLink ? { kind: "loading" } : { kind: "entering" }
  );
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);

  /** Find the sign-in waiting for `typed`. */
  async function find(typed: string): Promise<void> {
    setState({ kind: "loading" });
    try {
      setState({ kind: "asking", details: await findPhoneSignIn(typed) });
    } catch (error: unknown) {
      setState({
        kind: "entering",
        problem: apiErrorMessage(error, NOT_FOUND),
      });
    }
  }

  useEffect(() => {
    if (fromLink) void find(fromLink);
  }, [fromLink]);

  async function decide(choice: "approve" | "deny"): Promise<void> {
    setBusy(choice);
    try {
      if (choice === "approve") await approvePhoneSignIn(code);
      else await denyPhoneSignIn(code);
      setState({ kind: choice === "approve" ? "approved" : "denied" });
    } catch (error: unknown) {
      setState({ kind: "refused", message: apiErrorMessage(error, NOT_FOUND) });
    } finally {
      setBusy(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (code.trim()) void find(code);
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
  if (state.kind !== "entering") return <CliSignInOutcome outcome={state} />;
  return (
    <AuthStatusCard
      title="Sign in a command line"
      description="Enter the code your terminal shows. You will see what is asking before you approve."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <label
          htmlFor="cli-sign-in-code"
          className="text-sm font-medium text-foreground"
        >
          Code
        </label>
        <Input
          id="cli-sign-in-code"
          value={code}
          onChange={event => setCode(event.target.value)}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="BCDF-GHJK"
          aria-invalid={state.problem ? true : undefined}
          aria-describedby={
            state.problem ? "cli-sign-in-code-problem" : undefined
          }
          className="font-mono tracking-widest"
        />
        {state.problem ? (
          <p
            id="cli-sign-in-code-problem"
            role="alert"
            className="text-sm text-destructive"
          >
            {state.problem}
          </p>
        ) : null}
        <Button type="submit" disabled={!code.trim()}>
          Continue
        </Button>
      </form>
    </AuthStatusCard>
  );
}
