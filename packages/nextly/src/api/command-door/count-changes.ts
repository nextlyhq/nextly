/**
 * Counting what an agent changes through the command door
 * (`domains/agent-access/limits/agent-changes`): asked once the door's approval
 * rules have let a run go ahead, or are about to hold it for a person, and
 * before anything is changed or held.
 *
 * @module api/command-door/count-changes
 * @experimental
 */
import type { CliError } from "../../cli/errors/cli-error";
import { toCliError } from "../../cli/errors/from-thrown";
import {
  AGENT_CHANGES_MINUTES,
  changesAreCounted,
  changesOf,
  MOST_AGENT_CHANGES,
  neverFits,
  type AgentChangeLimit,
  type CountedRun,
  type RunsWhen,
} from "../../domains/agent-access/limits/agent-changes";
import type { AgentCredential } from "../../domains/agent-access/limits/counted-as";
import type { PolicyEnvironment } from "../../domains/agent-access/policy/policy";
import type { CommandDoorCredentialKind } from "../../domains/command-door/door-level";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationRunActivity } from "../../operations/run/activity";
import type {
  ApprovalDecider,
  ApprovalQuestion,
} from "../../operations/run/approval";

import type { CommandDoorCaller } from "./authenticate";

/**
 * What counting runs came to: why they may not go on, or no error, with how to
 * give the count back where none of them comes to be held or to begin
 * (`AgentChangesVerdict.giveBack`).
 */
export type TakenChanges =
  | { readonly error: CliError }
  | { readonly error: null; readonly giveBack?: () => Promise<void> };

/**
 * Counts what `runs`, asked for together, would change, now or once a person
 * approves them. Counts nothing for a caller, or on a site, the limit isn't
 * for.
 */
export type TakeChanges = (
  runs: readonly CountedRun[],
  when: RunsWhen
) => Promise<TakenChanges>;

/** What the count needs of a call. */
export interface CountedCall {
  readonly caller: CommandDoorCaller;
  readonly credential: CommandDoorCredentialKind;
  readonly environment: PolicyEnvironment;
  readonly changes: AgentChangeLimit;
}

/** The credential of `caller`, as the limit counts by it. */
function credentialOf(caller: CommandDoorCaller): AgentCredential {
  return {
    credentialId:
      caller.kind === "api-key"
        ? caller.key.apiKeyId
        : caller.credential.credentialId,
  };
}

/** How `call`'s changes are counted. */
export function changesTakenFor(call: CountedCall): TakeChanges {
  const { caller, credential, environment, changes } = call;
  if (!changesAreCounted(credential, environment)) {
    return () => Promise.resolve({ error: null });
  }
  return async (runs, when) => {
    const asked = changesOf(runs);
    const verdict = await changes.take(credentialOf(caller), asked, when);
    if (verdict.status === "admitted") {
      return { error: null, giveBack: verdict.giveBack };
    }
    if (verdict.status === "never-fits") {
      return { error: toCliError(tooManyAtOnce(asked)) };
    }
    return {
      error: toCliError(
        verdict.status === "unavailable"
          ? NextlyError.agentChangesNotCounted()
          : NextlyError.agentChangeLimitReached({
              most: MOST_AGENT_CHANGES,
              minutes: AGENT_CHANGES_MINUTES,
              asked,
              left: verdict.left,
              // Whole seconds, at least one, as `Retry-After` takes them.
              retryAfterSeconds: Math.max(
                1,
                Math.ceil(verdict.retryAfterMs / 1000)
              ),
            })
      ),
    };
  };
}

/** The refusal of runs that count as `asked`, more than ever fit at once. */
function tooManyAtOnce(asked: number): NextlyError {
  return NextlyError.agentChangesNeverFit({
    most: MOST_AGENT_CHANGES,
    minutes: AGENT_CHANGES_MINUTES,
    asked,
  });
}

/**
 * Why `runs` could never run at once as `call`'s agent, however long it
 * waited, or null: what a dry run says of them, which counts nothing.
 */
export function neverAtOnce(
  { credential, environment }: Pick<CountedCall, "credential" | "environment">,
  runs: readonly CountedRun[]
): NextlyError | null {
  const asked = changesOf(runs);
  return changesAreCounted(credential, environment) && neverFits(asked, "now")
    ? tooManyAtOnce(asked)
    : null;
}

/** The run of `operation` a question to the rules is about, as the limit counts it. */
export function runAsked(
  operation: CountedRun["operation"],
  question: ApprovalQuestion
): CountedRun {
  return {
    operation,
    level: question.level,
    items: question.plan?.items ?? null,
  };
}

/**
 * `rules`, with a run of `operation` they let go ahead counted before it does. A dry run goes
 * no further than its plan, so it is never counted; nor is a run they refuse.
 * One they hold was counted before it was held.
 */
export function countingRuns(
  rules: ApprovalDecider,
  operation: CountedRun["operation"],
  take: TakeChanges
): ApprovalDecider {
  return Object.freeze({
    async decide(question: ApprovalQuestion) {
      const answer = await rules.decide(question);
      if (answer.kind !== "run" || question.dryRun) return answer;
      const { error } = await take([runAsked(operation, question)], "now");
      return error === null ? answer : { kind: "refuse" as const, error };
    },
  });
}

/** `rules`, telling `began` of each run they let go ahead, before it does. */
export function tellingOfRuns(
  rules: ApprovalDecider,
  began: () => void
): ApprovalDecider {
  return Object.freeze({
    async decide(question: ApprovalQuestion) {
      const answer = await rules.decide(question);
      if (answer.kind === "run" && !question.dryRun) began();
      return answer;
    },
  });
}

/**
 * `activity`, writing one row for a limit `call`'s agent keeps running into in
 * its 10 minutes, rather than one for each try.
 */
export function oneRowPerLimit(
  activity: OperationRunActivity,
  { caller, changes }: Pick<CountedCall, "caller" | "changes">
): OperationRunActivity {
  return {
    ...activity,
    async record(row) {
      if (
        row.reason === "AGENT_CHANGE_LIMIT_REACHED" &&
        !(await changes.firstRefusal(credentialOf(caller)))
      ) {
        return;
      }
      await activity.record(row);
    },
  };
}
