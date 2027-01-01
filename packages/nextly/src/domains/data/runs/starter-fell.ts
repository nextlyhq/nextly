/**
 * What a run says once whoever started it no longer stands, or before it
 * starts. In a module of its own that imports only types, since the doors that report runs read it too,
 * and judging a starter (`run-as`) loads most of the access decision.
 *
 * @module domains/data/runs/starter-fell
 */
import type { RunAsRefusal } from "./run-as";
import type { RunCredential } from "./run-credential";

/**
 * @experimental The code a run fails with when the person who started it, or
 * the sign-in, pass or API key they started it with, no longer stands at its
 * next pass or step. It begins the run's `error`.
 */
export const RUN_STARTER_NO_LONGER_STANDS = "RUN_STARTER_NO_LONGER_STANDS";

/** The run's `error` when its starter no longer stands: the code, and no detail. */
export const STARTER_FELL_ERROR = `${RUN_STARTER_NO_LONGER_STANDS}: The person who started this run, or the sign-in, pass or API key they started it with, can no longer run it, or it can no longer be held to them, so it stopped before its next step.`;

/**
 * The run's `error` where a person started it and it doesn't say with what,
 * as a run an earlier version of Nextly recorded doesn't.
 */
export const STARTED_WITH_UNKNOWN_ERROR = `${RUN_STARTER_NO_LONGER_STANDS}: This run was recorded without the sign-in, pass or API key it was started with, as earlier versions of Nextly recorded one, so it can't be held to it, and it stopped before its next step. Start it again.`;

/** What a person asked with, as a refused start names it. */
const ASKED_WITH: Partial<Record<RunCredential["kind"], string>> = {
  "agent-pass": "The agent's pass",
  "cli-sign-in": "The sign-in",
  "api-key": "The API key",
};

/** The causes that end what a person asked with, and nothing of theirs beside it. */
const CREDENTIAL_OVER: ReadonlySet<RunAsRefusal> = new Set<RunAsRefusal>([
  "credential-revoked",
  "credential-ended",
  "key-revoked",
  "key-expired",
]);

/**
 * What a start refused for `cause` says, where a new credential of the same
 * `kind` is the way on; undefined for any other cause, whose refusal says no more.
 */
export function endedCredentialMessage(
  kind: RunCredential["kind"],
  cause: RunAsRefusal
): string | undefined {
  const what = ASKED_WITH[kind];
  return what === undefined || !CREDENTIAL_OVER.has(cause)
    ? undefined
    : `${what} this was asked with has ended, so a long run can't be started with it. Ask again with a new one.`;
}
