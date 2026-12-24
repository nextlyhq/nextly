/**
 * The approval policy's answer as the run path takes it, for the doors that
 * ask the policy: a run goes ahead, and a refusal or a run that waits for
 * the approval page ends as a refusal in the command line's own terms,
 * before anything is changed.
 *
 * A door that keeps approval requests holds a run that needs the page
 * itself (`api/command-door/run`); anywhere else such a run is refused under
 * `APPROVALS_NOT_AVAILABLE`, naming the page and the run's group.
 *
 * @module domains/agent-access/policy/approval-answer
 * @experimental
 */

import { approvalPageNotAvailable } from "../../../cli/errors/areas/operations";
import { toCliError } from "../../../cli/errors/from-thrown";
import { NextlyError } from "../../../errors/nextly-error";
import type { RiskLevel } from "../../../operations/definition";
import type { ApprovalAnswer } from "../../../operations/run/approval";
import {
  AI_ACCESS_LEVEL_LABELS,
  type AIAccessLevel,
} from "../../ai/ai-contract";

import { APPROVAL_GROUP_LABELS } from "./approval-list";
import type { PolicyAnswer } from "./policy";

/** What a caller may run up to each level, as a refusal says it. */
const MAY_RUN_UP_TO: Readonly<Record<RiskLevel, string>> = Object.freeze({
  read: "reads",
  draft: "reads and drafts",
  change: "reads, drafts and changes",
  critical: "every level",
});

/**
 * `answer`, the policy's, for a run of `command` at the AI access level
 * `setting` (as the level is in force, Off under the lock), as the run path
 * takes it.
 *
 * @experimental
 */
export function approvalAnswerOf(
  answer: PolicyAnswer,
  run: {
    readonly command: readonly string[];
    readonly level: RiskLevel;
    readonly setting: AIAccessLevel;
  }
): ApprovalAnswer {
  switch (answer.kind) {
    case "run":
      return { kind: "run" };
    case "approval-page":
      return {
        kind: "refuse",
        error: approvalPageNotAvailable(
          run.command,
          answer.group === null ? null : APPROVAL_GROUP_LABELS[answer.group]
        ),
      };
    case "refuse":
      return {
        kind: "refuse",
        // The run path reads a refusal in the command line's own terms.
        error: toCliError(
          answer.code === "AI_ACCESS_LEVEL_EXCEEDED"
            ? NextlyError.aiAccessLevelExceeded({
                setting: AI_ACCESS_LEVEL_LABELS[run.setting],
                agentsMayRun:
                  answer.cap === undefined
                    ? "nothing"
                    : MAY_RUN_UP_TO[answer.cap],
                command: `nextly ${run.command.join(" ")}`,
                level: run.level,
              })
            : NextlyError.approvalPolicyRefusal({
                code: answer.code,
                message: answer.reason,
              })
        ),
      };
  }
}
