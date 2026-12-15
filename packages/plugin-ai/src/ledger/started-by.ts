import type { RunRecord } from "../pipeline/types";

/** How a run started, as the ledger records it. */
export type StartedBy = "admin" | "cli" | "agent" | "bulk" | "api";

/** How a run started, and the bulk job it ran in, when it ran in one. */
export interface RunStart {
  readonly startedBy: StartedBy;
  readonly jobId: string | null;
}

/**
 * How the run `record` describes started: the one place the ledger reads it.
 * Newer versions of Nextly say how each run started (the admin, the command
 * line, an agent, a bulk job and its id, or the API) and this answers from
 * that; this version doesn't, so a run an agent acted in is recorded as the
 * agent's and every other as the API's, with no job.
 *
 * Attribution only: no permission, budget or limit reads it, so how a run
 * says it started never changes what it may do.
 */
export function startedByOf(record: Pick<RunRecord, "agentId">): RunStart {
  return { startedBy: record.agentId === null ? "api" : "agent", jobId: null };
}
