/**
 * Whether the credential an approval request was made with still stands:
 * read when the request is approved, to record it, and again before the
 * server runs it.
 *
 * A request runs as its caller, so a caller that was taken away in the
 * meantime takes the run with it: the pass revoked, the sign-in it came
 * from signed out, or the person deactivated (or their sessions ended).
 * Reaching its natural end does not: an agent pass lasts 4 hours and a
 * request may wait one, and the person's approval confirms the run again.
 *
 * Read from the credential store the command door verifies against, row by
 * row as its verifier reads them, and never through a token.
 *
 * @module domains/agent-access/approvals/caller-standing
 */
import type { CliCredentialStore } from "../../../auth/cli-credentials/store";

import type { CallerStanding } from "./types";

/**
 * What reading a caller's standing needs of the credential store.
 *
 * @experimental
 */
export type CallerStandingStore = Pick<
  CliCredentialStore,
  "find" | "standingOf"
>;

/**
 * The standings in which an approved request still runs.
 *
 * @experimental
 */
export const STANDINGS_THAT_RUN: readonly CallerStanding[] = [
  "standing",
  "ended",
];

/**
 * How the credential `credentialId` stands at `now`.
 *
 * @experimental
 */
export async function callerStanding(
  store: CallerStandingStore,
  credentialId: string,
  now: number
): Promise<CallerStanding> {
  const [row] = await store.find([credentialId]);
  if (row === undefined) return "gone";
  // The person first: a deactivation, or sessions ended, also revokes
  // every credential, and is what the person needs to hear.
  const account = await store.standingOf(row.userId);
  if (
    account?.isActive !== true ||
    account.sessionEpoch !== row.sessionEpoch ||
    row.revokedReason === "account-ended"
  ) {
    return "deactivated";
  }
  if (row.familyId !== row.id) {
    // A pass stands only while the sign-in it came from does. Asked before
    // the pass's own row, which signing out revokes with the sign-in.
    const [root] = await store.find([row.familyId]);
    if (root === undefined || root.revokedAt !== null) return "signed-out";
  }
  if (row.revokedAt !== null) {
    return row.purpose === "agent-pass" ? "revoked" : "signed-out";
  }
  return now >= row.endsAt ? "ended" : "standing";
}
