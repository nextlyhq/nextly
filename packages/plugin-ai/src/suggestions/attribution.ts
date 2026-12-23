import type { AIRunStartedBy } from "nextly/ai-contract";

/**
 * @experimental What AI made a suggestion or a draft version with: that AI
 * made it (always `origin: "ai"`), the task and its version, the provider and
 * model that answered, the person it ran for, the agent where one acted, how
 * the run started and the API key it came on. Attribution only, never
 * authority: nothing here decides who may do anything.
 */
export interface AIAttribution {
  readonly origin: "ai";
  readonly task: {
    readonly owner: string;
    readonly name: string;
    readonly version: number | null;
  };
  readonly provider: string | null;
  readonly model: string | null;
  /** The person the run acted for, or null for trusted server code. */
  readonly personId: string | null;
  /** The agent acting for the person, where one did. */
  readonly agent: { readonly id: string; readonly name: string | null } | null;
  readonly startedBy: AIRunStartedBy | null;
  /** The API key the run came on, by its id: attribution only. */
  readonly apiKeyId: string | null;
  /** The run, by its ledger id. */
  readonly runId: string | null;
}

/** The columns an attribution is stored in, on a suggestion or a version's origin. */
export interface AttributionColumns {
  readonly taskOwner: string;
  readonly taskName: string;
  readonly taskVersion: number | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly personId: string | null;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly startedBy: string | null;
  readonly madeByKeyId: string | null;
  readonly runId: string | null;
}

const STARTED_BY: ReadonlySet<string> = new Set([
  "admin",
  "cli",
  "agent",
  "bulk",
  "api",
]);

/** A stored row's attribution: the one reading of the columns it is kept in. */
export function attributionOf(row: AttributionColumns): AIAttribution {
  return {
    origin: "ai",
    task: {
      owner: row.taskOwner,
      name: row.taskName,
      version: row.taskVersion,
    },
    provider: row.provider,
    model: row.model,
    personId: row.personId,
    agent:
      row.agentId === null ? null : { id: row.agentId, name: row.agentName },
    startedBy:
      row.startedBy !== null && STARTED_BY.has(row.startedBy)
        ? (row.startedBy as AIRunStartedBy)
        : null,
    apiKeyId: row.madeByKeyId,
    runId: row.runId,
  };
}
