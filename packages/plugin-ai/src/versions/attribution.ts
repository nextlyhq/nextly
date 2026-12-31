import type { AnsweredBy, PipelineRun } from "../pipeline/types";

/** The longest agent name kept, as the tables hold it. */
const AGENT_NAME_MAX = 191;

/** What made a result, as the tables keep it: names and ids alone. */
export interface Attribution {
  readonly taskOwner: string;
  readonly taskName: string;
  readonly taskVersion: number | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly personId: string | null;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly runId: string | null;
}

/** @experimental What made an AI result: the task, the model that answered, and who it was made for. */
export interface AIMadeBy {
  readonly task: {
    readonly owner: string;
    readonly name: string;
    readonly version: number | null;
  };
  readonly provider: string | null;
  readonly model: string | null;
  /** The person the run acted for, by id. */
  readonly personId: string | null;
  /** The agent acting for them, where one did. */
  readonly agent: { readonly id: string; readonly name: string | null } | null;
  readonly runId: string | null;
}

/** What made the result of `run`, whose ledger row is to be `runId`. */
export function attributionOf(
  { task, request }: PipelineRun,
  answeredBy: AnsweredBy,
  runId: string
): Attribution {
  return {
    taskOwner: task.owner,
    taskName: task.name,
    taskVersion: task.version,
    provider: answeredBy.provider,
    model: answeredBy.model,
    personId: request.personId,
    agentId: request.agent?.id ?? null,
    agentName: request.agent?.name?.slice(0, AGENT_NAME_MAX) ?? null,
    runId,
  };
}

/** The attribution a stored row carries, and nothing else of it. */
export function attributionIn(row: Attribution): Attribution {
  return {
    taskOwner: row.taskOwner,
    taskName: row.taskName,
    taskVersion: row.taskVersion,
    provider: row.provider,
    model: row.model,
    personId: row.personId,
    agentId: row.agentId,
    agentName: row.agentName,
    runId: row.runId,
  };
}

/** What made a stored result, as a route answers it. */
export function madeByOf(row: Attribution): AIMadeBy {
  return {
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
    runId: row.runId,
  };
}
