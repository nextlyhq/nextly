/**
 * Cases for the refusals of the one path every operation runs through, and of the command line's
 * runner before it. Each is raised through its
 * helper in `cli/errors/areas/operations.ts`, with the values the run path and the approval rules
 * pass it.
 *
 * @module cli/__tests__/error-cases/operations
 */
import {
  approvalRequestsNeedSignIn,
  approvalsNotAvailable,
  backgroundRunCancelled,
  backgroundRunFailed,
  backgroundRunNotFound,
  backgroundRunSteerRefused,
  backgroundRunStopped,
  operationDoorNotAvailable,
  operationDoorRefused,
  operationLiveDatabaseRefused,
  operationOutsideProject,
  operationNeedsPerson,
  operationPageOnly,
  operationNotTrusted,
  operationPlanChanged,
  operationStoppedAtChangedTarget,
  runConfirmationRequired,
  runDeclined,
} from "../../errors/areas/operations";

import { approvalAnswerOf } from "../../../domains/agent-access/policy/approval-answer";
import {
  decide,
  type PolicyCaller,
  type PolicyInput,
} from "../../../domains/agent-access/policy/policy";
import { personOnlyRefusal } from "../../../domains/command-door/door-level";
import { NextlyError } from "../../../errors/nextly-error";

import type { ErrorCases } from "./types";

/**
 * The refusal the approval policy answers `input` with, as a door hands it to the run path, for
 * a run of `nextly media orphans`.
 */
function policyRefusal(input: Partial<PolicyInput>): unknown {
  const question: PolicyInput = {
    operation: {
      id: "media.orphans",
      level: "change",
      effects: {
        destroys: false,
        idempotent: true,
        outside: false,
        spendsAi: false,
      },
    },
    plan: null,
    caller: "agent-pass",
    door: "site",
    environment: "production",
    aiAccess: "full",
    locked: false,
    ...input,
  };
  const answer = approvalAnswerOf(decide(question), {
    command: ["media", "orphans"],
    level: question.operation.level,
    setting: question.locked ? "off" : question.aiAccess,
  });
  return answer.kind === "refuse" ? answer.error : answer;
}

export const OPERATION_CASES = {
  // As the project road ends a run that asks before it writes (`run/cli-local-question`).
  RUN_DECLINED: () =>
    runDeclined(
      ["migrations", "snapshot"],
      "Bring the configuration to exactly what the hand-written migrations make, run `nextly migrations snapshot` again, and only then make further changes."
    ),
  RUN_CONFIRMATION_REQUIRED: () =>
    runConfirmationRequired(["migrations", "snapshot"]),
  OPERATION_DOOR_REFUSED: () =>
    operationDoorRefused(["migrate"], "site", ["local", "deploy"]),
  OPERATION_NEEDS_PERSON: () => operationNeedsPerson(["media", "orphans"]),
  APPROVALS_NOT_AVAILABLE: () =>
    approvalsNotAvailable(["media", "orphans"], "critical", "site"),
  // As the command door's approval rules refuse an agent pass's change at Read only.
  AI_ACCESS_LEVEL_EXCEEDED: () => policyRefusal({ aiAccess: "read-only" }),
  // As the command door refuses an agent's change past what one may make on a live site.
  AGENT_CHANGE_LIMIT_REACHED: () =>
    NextlyError.agentChangeLimitReached({
      most: 100,
      minutes: 10,
      asked: 12,
      left: 4,
      retryAfterSeconds: 180,
    }),
  // As it refuses one while the site's limit store doesn't answer.
  AGENT_CHANGES_NOT_COUNTED: () => NextlyError.agentChangesNotCounted(),
  // As the approval policy refuses an agent pass through the command door at Off.
  RUN_REFUSED_AI_ACCESS_OFF: () => policyRefusal({ aiAccess: "off" }),
  // As the approval policy refuses a change of 40 items on the live site, with no safety copy.
  SAFETY_COPY_NOT_AVAILABLE: () =>
    policyRefusal({ caller: "api-key", plan: { items: 40 } }),
  // As the approval policy refuses an agent pass asked about on this machine's own door.
  CALLER_NOT_ON_DOOR: () => policyRefusal({ door: "local" }),
  // As the approval policy refuses the command line on this machine asked about a live site.
  NOT_A_LOCAL_DATABASE: () =>
    policyRefusal({ caller: "local-cli", door: "local" }),
  // As the approval policy refuses a data-losing run on this machine's door, on a database
  // stamped production and reached at a local address, without the run's leave.
  PRODUCTION_DATABASE_REFUSED: () =>
    policyRefusal({
      caller: "local-cli",
      door: "local",
      environment: "local",
      databaseStamp: "production",
      operation: {
        id: "media.orphans",
        level: "change",
        effects: {
          destroys: true,
          idempotent: true,
          outside: false,
          spendsAi: false,
        },
      },
    }),
  // As the approval policy refuses a caller of a kind it does not know.
  UNKNOWN_CALLER: () =>
    policyRefusal({ caller: "robot" as unknown as PolicyCaller }),
  // As the command door's approval rules refuse an agent pass an act kept for a person.
  OPERATION_KEPT_FOR_PERSON: () =>
    personOnlyRefusal("agent-pass", {
      command: ["media", "orphans"],
      personOnly: true,
    }),
  OPERATION_PAGE_ONLY: () => operationPageOnly(["api-keys", "request"]),
  APPROVAL_REQUESTS_NEED_SIGN_IN: () =>
    approvalRequestsNeedSignIn(["approvals", "list"]),
  OPERATION_NOT_TRUSTED: () =>
    operationNotTrusted(["media", "orphans"], "maintenance"),
  OPERATION_PLAN_CHANGED: () => operationPlanChanged(["events", "abandon"]),
  OPERATION_STOPPED_AT_CHANGED_TARGET: () =>
    operationStoppedAtChangedTarget(["events", "abandon"]),
  OPERATION_LIVE_DATABASE_REFUSED: () =>
    operationLiveDatabaseRefused(
      ["media", "orphans"],
      "db.example.com:5432/shop · PostgreSQL",
      true
    ),
  OPERATION_DOOR_NOT_AVAILABLE: () =>
    operationDoorNotAvailable(["media", "orphans"]),
  OPERATION_OUTSIDE_PROJECT: () =>
    operationOutsideProject(
      ["media", "orphans"],
      "/srv/projects/shop",
      "/srv/projects/blog"
    ),
  BACKGROUND_RUN_NOT_FOUND: () =>
    backgroundRunNotFound(
      ["jobs", "get"],
      "0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10"
    ),
  BACKGROUND_RUN_STEER_REFUSED: () =>
    backgroundRunSteerRefused(
      ["jobs", "cancel"],
      "0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10"
    ),
  BACKGROUND_RUN_FAILED: () =>
    backgroundRunFailed(
      "0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10",
      "The storage bucket refused the upload."
    ),
  BACKGROUND_RUN_CANCELLED: () =>
    backgroundRunCancelled("0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10"),
  BACKGROUND_RUN_STOPPED: () =>
    backgroundRunStopped("0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10", "paused"),
} satisfies ErrorCases;
