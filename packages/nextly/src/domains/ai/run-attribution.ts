/**
 * How an AI run started, as core records it on the provider's request: the
 * caller's claim, read as outside input, and the one function that decides
 * which part of it core keeps. Here, beside the service that calls it, so the
 * rule reads as a whole.
 *
 * Attribution only, never authority: nothing in core decides any permission,
 * budget, limit or other question on what this returns.
 */

import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";

import { AI_RUN_STARTED_BY, type AIRunStartedBy } from "./ai-contract";
import type { AICaller, AIRunArgs } from "./ai-service";

/**
 * A bulk job's id as the usage ledger keeps it: at most 64 characters, the
 * ledger column's width, of a safe set, so no free text reaches a report.
 */
const AI_JOB_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * How a run's caller says it started, read as outside input: one of the
 * five, and a job id only beside a bulk claim.
 */
const runClaimSchema = z
  .object({
    startedBy: z
      .enum(AI_RUN_STARTED_BY, {
        error: "startedBy must be admin, cli, agent, bulk or api.",
      })
      .optional(),
    jobId: z
      .string({ error: "jobId must be a string." })
      .regex(AI_JOB_ID, {
        error: "jobId must be 1 to 64 letters, digits, underscores or hyphens.",
      })
      .nullable()
      .optional(),
  })
  .refine(
    claim => (claim.jobId ?? null) === null || claim.startedBy === "bulk",
    {
      path: ["jobId"],
      error: 'jobId is given only with startedBy "bulk".',
    }
  );

/** How a run started, as core records it on the provider's request. */
interface RunAttribution {
  startedBy: AIRunStartedBy;
  jobId: string | null;
}

/**
 * How a run started, as core records it: the caller's claim kept only where
 * core can stand behind it. The one place this is decided.
 *
 * | claim            | session person | API key        | trusted code |
 * | ---------------- | -------------- | -------------- | ------------ |
 * | none or `api`    | api            | api            | api          |
 * | `admin`          | admin          | api            | api          |
 * | `agent`          | api            | api            | api          |
 * | `cli`            | cli            | api            | cli          |
 * | `bulk`, no job   | bulk           | api            | bulk         |
 * | `bulk` with job  | bulk + job     | bulk + job     | bulk + job   |
 *
 * And over all of it: a run with an agent is `"agent"`, whatever is claimed.
 * `"admin"` needs a person signed in; `"agent"` comes only from the agent
 * itself, never a claim; a key's `"bulk"` needs its job. The job id is kept
 * only beside `"bulk"`.
 *
 * Attribution only, never authority: nothing in core decides any permission,
 * budget, limit or other question on what this returns.
 *
 * @throws NextlyError (`VALIDATION_ERROR`) for a claim that is none of the
 *   five, a job id outside its safe set, or a job id without `"bulk"`.
 */
function runAttribution(
  caller: AICaller,
  args: Pick<AIRunArgs, "agent" | "startedBy" | "jobId">
): RunAttribution {
  const parsed = runClaimSchema.safeParse({
    startedBy: args.startedBy,
    jobId: args.jobId,
  });
  if (!parsed.success) {
    // The issue names the field and the rule, never the value given.
    throw NextlyError.validation({
      errors: parsed.error.issues.map(issue => ({
        path: issue.path.join("."),
        code: "AI_RUN_ATTRIBUTION_INVALID",
        message: issue.message,
      })),
      logContext: { reason: "ai-run-attribution-invalid" },
    });
  }
  const { startedBy: claim = "api", jobId = null } = parsed.data;
  const person = caller !== null && caller.authMethod !== "api-key";
  const byKey = caller !== null && !person;
  // Whether this caller's claim is kept, claim by claim: the table above.
  const kept: Readonly<Record<AIRunStartedBy, boolean>> = {
    api: true,
    admin: person,
    agent: false,
    cli: !byKey,
    bulk: !byKey || jobId !== null,
  };
  const hasAgent = args.agent !== null && args.agent !== undefined;
  const startedBy = hasAgent ? "agent" : kept[claim] ? claim : "api";
  return { startedBy, jobId: startedBy === "bulk" ? jobId : null };
}

export { runAttribution, type RunAttribution };
