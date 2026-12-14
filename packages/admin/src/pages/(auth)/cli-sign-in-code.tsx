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
import { useEffect, useRef, useState } from "react";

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
  // The code whose sign-in is on screen: Approve and Deny send this one,
  // never a code typed or linked since.
  const [shownCode, setShownCode] = useState<string | null>(null);
  // Which lookup is the latest: an earlier one that answers late is
  // dropped, so it never replaces the sign-in a later one found.
  const latest = useRef(0);

  /** Find the sign-in waiting for `typed`. */
  async function find(typed: string): Promise<void> {
    const lookup = ++latest.current;
    setShownCode(null);
    setState({ kind: "loading" });
    try {
      const details = await findPhoneSignIn(typed);
      if (lookup !== latest.current) return;
      setShownCode(typed);
      setState({ kind: "asking", details });
    } catch (error: unknown) {
      if (lookup !== latest.current) return;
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
    if (shownCode === null) return;
    // The answer is shown only while the page is still on this code: once a
    // later lookup has begun, it owns the page, and the decision, sent for
    // the code that was on screen, is not drawn over it.
    const lookup = latest.current;
    setBusy(choice);
    try {
      if (choice === "approve") await approvePhoneSignIn(shownCode);
      else await denyPhoneSignIn(shownCode);
      if (lookup !== latest.current) return;
      setState({ kind: choice === "approve" ? "approved" : "denied" });
    } catch (error: unknown) {
      if (lookup !== latest.current) return;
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
