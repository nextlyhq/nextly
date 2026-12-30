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
  OperationPlanSummary,
  OperationPlanUnit,
  OperationPlanVersion,
  OperationTrigger,
} from "../definition";
import { levelForRun } from "../levels";
import type { ListedOperation } from "../list";

import { fingerprintOf } from "./fingerprint";

/** The part of an operation a plan is made from. */
type Planned = Pick<
  ListedOperation,
  "id" | "version" | "level" | "raise" | "effects"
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
function draftProblem(
  draft: unknown,
  effects: Planned["effects"]
): string | undefined {
  if (!isObject(draft)) return "it answered with something that is not a plan";
  // `Array.from` reads every index, a hole as undefined, where `every` alone
  // would skip a hole and pass the list.
  if (
    !Array.isArray(draft.steps) ||
    !Array.from(draft.steps).every(step => typeof step === "string")
  ) {
    return "its steps are not a list of lines";
  }
  if (
    !Array.isArray(draft.triggers) ||
    !Array.from(draft.triggers).every(isTrigger)
  ) {
    return "its triggers are not a list of webhooks, emails or search updates";
  }
  if (!isObject(draft.target) || Array.isArray(draft.target)) {
    return "its target is not an object";
  }
  if (draft.version !== undefined && !isVersion(draft.version)) {
    return "its version does not name an entry or a Single, and a version, each as text";
  }
  if (
    draft.removesForGood !== undefined &&
    typeof draft.removesForGood !== "boolean"
  ) {
    return "whether it removes data for good is not true or false";
  }
  // A plan can't remove for good what its operation says it never destroys. Held here, so the
  // approval policy's answer from a declaration alone (`mayRefuseForProductionStamp`) covers
  // every run, and a command offering `--production-database` offers it wherever a run needs it.
  if (draft.removesForGood === true && !effects.destroys) {
    return "it says it removes data for good, and its operation declares that it destroys nothing";
  }
  if (
    draft.insteadOfRemoving !== undefined &&
    typeof draft.insteadOfRemoving !== "string"
  ) {
    return "what works instead of removing data for good is not text";
  }
  if (draft.summary !== undefined && !isSummary(draft.summary)) {
    return "its summary is not an action, a whole count, a unit as one and as several, and an optional detail, each as text but the count";
  }
  return undefined;
}

/** Whether `value` is a plan's summary, its count a whole number of zero or more. */
function isSummary(value: unknown): value is OperationPlanSummary {
  return (
    isObject(value) &&
    typeof value.action === "string" &&
    isUnit(value.unit) &&
    typeof value.count === "number" &&
    Number.isInteger(value.count) &&
    value.count >= 0 &&
    (value.detail === undefined || typeof value.detail === "string")
  );
}

/** Whether `value` is a unit's two forms, each as text, and nothing else. */
function isUnit(value: unknown): value is OperationPlanUnit {
  return (
    isObject(value) &&
    Object.keys(value).sort().join(",") === "one,other" &&
    typeof value.one === "string" &&
    typeof value.other === "string"
  );
}

/**
 * Whether `value` names an entry or a Single, and the version read of it,
 * each as text, and nothing else.
 */
function isVersion(value: unknown): value is OperationPlanVersion {
  if (!isObject(value) || typeof value.rev !== "string") return false;
  const keys = Object.keys(value).sort().join(",");
  return keys === "collection,id,rev"
    ? typeof value.collection === "string" && typeof value.id === "string"
    : keys === "rev,single" && typeof value.single === "string";
}

/**
 * `value` frozen at every depth, but for bytes, which can't be frozen and
 * which nothing here writes to.
 */
function deepFrozen<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (ArrayBuffer.isView(value)) return value;
  for (const entry of Object.values(value)) deepFrozen(entry);
  return Object.freeze(value);
}

/**
 * The plan for a run of `op` with the parsed `input`, from what its `plan`
 * answered. What the plan read is kept as a copy of its own, so the
 * operation's code changing the objects it handed back (a row it then
 * updates) leaves the plan, and what its fingerprint describes, as read.
 *
 * @throws NextlyError (`INTERNAL_ERROR`) when the answer is not a plan, and
 * (`INVALID_INPUT`) when its target or the input has no fingerprint.
 */
export function makePlan(
  op: Planned,
  input: unknown,
  draft: OperationPlanDraft
): OperationPlan {
  const problem = draftProblem(draft, op.effects);
  if (problem !== undefined) {
    throw NextlyError.internal({
      logContext: { operation: op.id, problem: `Its plan: ${problem}.` },
    });
  }
  // The fingerprint goes first: it refuses, by name, any value with no stable
  // written form, before the copy below meets one.
  const fingerprint = fingerprintOf({
    operationId: op.id,
    version: op.version,
    input,
    target: draft.target,
    steps: draft.steps,
    triggers: draft.triggers,
    entry: draft.version,
  });
  const read = deepFrozen(
    structuredClone({
      steps: draft.steps,
      triggers: draft.triggers,
      target: draft.target,
      ...(draft.version === undefined ? {} : { version: draft.version }),
      // What the approval rules weigh: whether the run removes data for good,
      // and its summary's count against the bulk number. Neither is in the
      // fingerprint: both follow from what the run would change, which is.
      ...(draft.removesForGood === undefined
        ? {}
        : { removesForGood: draft.removesForGood }),
      ...(draft.insteadOfRemoving === undefined
        ? {}
        : { insteadOfRemoving: draft.insteadOfRemoving }),
      ...(draft.summary === undefined ? {} : { summary: draft.summary }),
    })
  );
  const { level } = levelForRun(op, {
    input,
    target: read.target,
  });
  return Object.freeze({
    id: uuidV7(),
    fingerprint,
    level,
    effects: op.effects,
    ...read,
  });
}
