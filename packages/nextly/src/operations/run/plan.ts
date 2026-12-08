/**
 * A run's plan, made from what the operation's own `plan` read: the run's
 * level (the declared one, raised by the rules the input and target meet), an
 * ID, and a fingerprint of what it would change.
 *
 * @module operations/run/plan
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";
import { uuidV7 } from "../../utils/uuid-v7";
import type {
  OperationPlan,
  OperationPlanDraft,
  OperationTrigger,
} from "../definition";
import { levelForRun } from "../levels";
import type { ListedOperation } from "../list";

import { fingerprintOf } from "./fingerprint";

/** The part of an operation a plan is made from. */
type Planned = Pick<
  ListedOperation,
  "id" | "version" | "level" | "alwaysAllow" | "raise" | "effects"
>;

const TRIGGER_KINDS: ReadonlySet<string> = new Set([
  "webhook",
  "email",
  "search",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTrigger(value: unknown): value is OperationTrigger {
  return (
    isObject(value) &&
    typeof value.kind === "string" &&
    TRIGGER_KINDS.has(value.kind) &&
    (value.count === undefined || typeof value.count === "number") &&
    (value.detail === undefined || typeof value.detail === "string")
  );
}

/**
 * Why `draft` is not a plan the run path can read, or undefined. A plugin's
 * `plan` may be plain JavaScript, and a target that is not an object would
 * give a fingerprint of nothing.
 */
function draftProblem(draft: unknown): string | undefined {
  if (!isObject(draft)) return "it answered with something that is not a plan";
  if (
    !Array.isArray(draft.steps) ||
    !draft.steps.every(step => typeof step === "string")
  ) {
    return "its steps are not a list of lines";
  }
  if (!Array.isArray(draft.triggers) || !draft.triggers.every(isTrigger)) {
    return "its triggers are not a list of webhooks, emails or search updates";
  }
  if (!isObject(draft.target) || Array.isArray(draft.target)) {
    return "its target is not an object";
  }
  return undefined;
}

/**
 * The plan for a run of `op` with the parsed `input`, from what its `plan`
 * answered.
 *
 * @throws NextlyError (`INTERNAL_ERROR`) when the answer is not a plan, and
 * (`INVALID_INPUT`) when its target or the input has no fingerprint.
 */
export function makePlan(
  op: Planned,
  input: unknown,
  draft: OperationPlanDraft
): OperationPlan {
  const problem = draftProblem(draft);
  if (problem !== undefined) {
    throw NextlyError.internal({
      logContext: { operation: op.id, problem: `Its plan: ${problem}.` },
    });
  }
  const { level, alwaysAllow } = levelForRun(op, {
    input,
    target: draft.target,
  });
  return Object.freeze({
    id: uuidV7(),
    fingerprint: fingerprintOf({
      operationId: op.id,
      version: op.version,
      input,
      target: draft.target,
      steps: draft.steps,
      triggers: draft.triggers,
    }),
    level,
    alwaysAllow,
    effects: op.effects,
    steps: Object.freeze([...draft.steps]),
    triggers: Object.freeze([...draft.triggers]),
    target: draft.target,
  });
}
