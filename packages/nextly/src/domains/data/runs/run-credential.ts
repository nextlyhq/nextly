/**
 * What a person started a run with, as the run keeps it.
 *
 * A run goes on after the call that asked for it has ended, so it is held to
 * the credential that call was made with: the run records which one, and
 * every pass asks again whether it still stands (`run-as`). Kept is what
 * finds the credential again and nothing that could stand in for it: its
 * kind and its own id, never a token, a hash of one, or the authority it
 * carried.
 *
 * Beside it the run keeps the rights it goes on needing, spelled as stored
 * (a long operation's own permission), and whether its steps act as the
 * person: a run is stopped, rather than guessed about, once its kind says
 * otherwise.
 *
 * @module domains/data/runs/run-credential
 */
import { z } from "zod";

import type { CliCredentialPurpose } from "../../../auth/cli-credentials/purposes";

/** The credentials that have an id of their own. */
const WITH_AN_ID = [
  "api-key",
  "cli-sign-in",
  "agent-pass",
  "ai-app-pass",
] as const satisfies readonly ("api-key" | CliCredentialPurpose)[];

const credentialSchema = z.union([
  z.object({
    // An admin session has no id a request names. What ends it is its
    // person's session epoch moving, so the epoch it was signed at is kept.
    kind: z.literal("session"),
    sessionEpoch: z.number().int().min(0),
  }),
  // The command line on the person's own machine, beside the database: it
  // presents no credential, so the run is held to the person alone.
  z.object({ kind: z.literal("local-owner") }),
  z.object({ kind: z.enum(WITH_AN_ID), id: z.string().min(1) }),
]);

const startedWithSchema = z.object({
  credential: credentialSchema,
  needs: z.array(z.string().min(1)),
  actsAs: z.boolean(),
});

/** The credential a run was started with, found again by what is kept here. */
export type RunCredential = z.infer<typeof credentialSchema>;

/** What a run keeps of its start by a person: the row's `started_with`. */
export type RunStartedWith = z.infer<typeof startedWithSchema>;

/** Who started a run, and with what: what every pass judges again. */
export interface RunStarter {
  readonly startedBy: string;
  readonly credential: RunCredential;
}

/**
 * A row's `started_with` as recorded, or `null` where it holds nothing that
 * can be read: such a run is held to nobody, which is never taken for being
 * held to somebody who stands.
 */
export function startedWithOf(stored: unknown): RunStartedWith | null {
  const read = startedWithSchema.safeParse(stored);
  return read.success ? read.data : null;
}
