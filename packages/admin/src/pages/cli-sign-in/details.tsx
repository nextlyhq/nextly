"use client";

/**
 * What both command line sign-in pages show of the sign-in they ask about,
 * and their two choices (@experimental).
 *
 * A command line on another device is asking to sign in as the person: its
 * machine name, its system, roughly where it asked from and when, and, for a
 * phone sign-in, the code to compare with the terminal's. The person approves
 * only a sign-in they started themselves; the page says so before the
 * buttons, since a link to this page can be sent by anyone. Approve takes a
 * press only from a person with the page in front of them
 * (`usePersonsPress`); Deny answers at once.
 */
import { Button } from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { Loader2 } from "@admin/components/icons";
import { AuthStatusCard } from "@admin/components/shared/auth/AuthStatusCard";
import { PressNoteLine } from "@admin/components/shared/PressNoteLine";
import { usePersonsPress } from "@admin/hooks/usePersonsPress";
import type { CliSignInDetails } from "@admin/services/cliSignInApi";

/** When the command line asked, in the reader's own clock and words. */
function askedAt(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 py-2 border-b border-border last:border-b-0">
      <dt className="w-28 shrink-0 text-muted-foreground">{term}</dt>
      <dd className="text-foreground break-words min-w-0">{children}</dd>
    </div>
  );
}

interface CliSignInRequestCardProps {
  details: CliSignInDetails;
  /** Which choice is being sent, while it is. */
  busy: "approve" | "deny" | null;
  onApprove: () => void;
  onDeny: () => void;
}

/** The sign-in a command line asks for, and Approve or Deny. */
function CliSignInRequestCard({
  details,
  busy,
  onApprove,
  onDeny,
}: CliSignInRequestCardProps): JSX.Element {
  const approve = usePersonsPress("Approve", onApprove);
  return (
    <AuthStatusCard
      title="Sign in a command line?"
      description="A command line on another device is asking to sign in to this site as you. Approve only if you started this sign-in yourself."
    >
      <dl className="mb-8 text-sm">
        {details.userCode ? (
          <Detail term="Code">
            <span className="font-mono text-lg tracking-widest">
              {details.userCode}
            </span>
            <span className="block text-muted-foreground">
              Check that it matches the code in your terminal.
            </span>
          </Detail>
        ) : null}
        <Detail term="Machine">{details.machine ?? "Not given"}</Detail>
        <Detail term="System">{details.system ?? "Not given"}</Detail>
        <Detail term="Place">{details.place ?? "Place unknown"}</Detail>
        <Detail term="Asked">{askedAt(details.startedAt)}</Detail>
      </dl>
      <div className="flex flex-wrap gap-3">
        <Button
          ref={approve.buttonRef}
          onClick={approve.onClick}
          disabled={busy !== null}
        >
          {busy === "approve" ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : null}
          Approve
        </Button>
        <Button variant="outline" onClick={onDeny} disabled={busy !== null}>
          {busy === "deny" ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : null}
          Deny
        </Button>
      </div>
      <div className={approve.note === null ? undefined : "mt-3"}>
        <PressNoteLine note={approve.note} />
      </div>
    </AuthStatusCard>
  );
}

/** A sign-in page waiting for the site's answer. */
function CliSignInLoading(): JSX.Element {
  return (
    <AuthStatusCard
      title="Sign in a command line"
      description="Reading the sign-in request..."
    >
      <Loader2
        className="h-6 w-6 animate-spin text-primary"
        aria-hidden="true"
      />
    </AuthStatusCard>
  );
}

/** How a sign-in page ends: approved, denied, or refused with the site's words. */
function CliSignInOutcome({
  outcome,
}: {
  outcome: { kind: "approved" | "denied" | "refused"; message?: string };
}): JSX.Element {
  if (outcome.kind === "approved") {
    return (
      <AuthStatusCard
        title="Command line signed in"
        description="Approved. Return to your terminal; it finishes signing in on its own. You can close this tab."
      />
    );
  }
  if (outcome.kind === "denied") {
    return (
      <AuthStatusCard
        title="Sign-in denied"
        description="The command line was not signed in. If you did not start this sign-in, someone may have sent you the link: nothing was given to them."
      />
    );
  }
  return (
    <AuthStatusCard
      title="This sign-in cannot continue"
      description={
        outcome.message ?? "Start the sign-in again from your terminal."
      }
    />
  );
}

/** Where a sign-in page stands, once it is past asking for a code. */
export type CliSignInPageState =
  | { kind: "loading" }
  | { kind: "asking"; details: CliSignInDetails }
  | { kind: "approved" | "denied" }
  | { kind: "refused"; message: string };

/**
 * The space a sign-in page's card sits in. The page is drawn inside the
 * admin's frame, under its header, where nothing else spaces it: the card
 * keeps clear of the header and, on a phone, of the screen's edges.
 */
export function CliSignInFrame({ children }: { children: ReactNode }) {
  return <div className="px-4 py-10 sm:py-16">{children}</div>;
}

/** A sign-in page's card for where it stands, in its frame. */
export function CliSignInDecision(props: {
  state: CliSignInPageState;
  busy: "approve" | "deny" | null;
  onDecide: (choice: "approve" | "deny") => void;
}): JSX.Element {
  return (
    <CliSignInFrame>
      <CliSignInDecisionCard {...props} />
    </CliSignInFrame>
  );
}

/** The card for where a sign-in page stands: loading, asking, or how it ended. */
function CliSignInDecisionCard({
  state,
  busy,
  onDecide,
}: {
  state: CliSignInPageState;
  busy: "approve" | "deny" | null;
  onDecide: (choice: "approve" | "deny") => void;
}): JSX.Element {
  if (state.kind === "loading") return <CliSignInLoading />;
  if (state.kind === "asking") {
    return (
      <CliSignInRequestCard
        details={state.details}
        busy={busy}
        onApprove={() => onDecide("approve")}
        onDeny={() => onDecide("deny")}
      />
    );
  }
  return <CliSignInOutcome outcome={state} />;
}
