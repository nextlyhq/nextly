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
} from "@admin/services/cliSignInApi";

import {
  CliSignInDecision,
  CliSignInFrame,
  type CliSignInPageState,
} from "./cli-sign-in-details";

interface CliSignInCodePageProps {
  searchParams?: Record<string, string | string[] | undefined>;
}

type PageState = { kind: "entering"; problem?: string } | CliSignInPageState;

const NOT_FOUND =
  "No sign-in is waiting for that code. Check the code in your terminal; it lasts ten minutes.";

/** Where the person types the code their terminal shows. */
function CodeEntryCard({
  code,
  problem,
  onChange,
  onSubmit,
}: {
  code: string;
  problem?: string;
  onChange: (code: string) => void;
  onSubmit: () => void;
}): JSX.Element {
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (code.trim()) onSubmit();
  }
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
          onChange={event => onChange(event.target.value)}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="BCDF-GHJK"
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? "cli-sign-in-code-problem" : undefined}
          className="font-mono tracking-widest"
        />
        {problem ? (
          <p
            id="cli-sign-in-code-problem"
            role="alert"
            className="text-sm text-destructive"
          >
            {problem}
          </p>
        ) : null}
        <Button type="submit" disabled={!code.trim()}>
          Continue
        </Button>
      </form>
    </AuthStatusCard>
  );
}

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

  // The code the link carried is looked up once, as the page opens.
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

  if (state.kind === "entering") {
    return (
      <CliSignInFrame>
        <CodeEntryCard
          code={code}
          problem={state.problem}
          onChange={setCode}
          onSubmit={() => void find(code)}
        />
      </CliSignInFrame>
    );
  }
  return (
    <CliSignInDecision
      state={state}
      busy={busy}
      onDecide={choice => void decide(choice)}
    />
  );
}
