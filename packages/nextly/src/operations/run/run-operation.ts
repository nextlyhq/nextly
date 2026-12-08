/**
 * The one path every operation runs through, whichever door asked:
 *
 * 1. parse the input against the operation's schema;
 * 2. refuse a door the operation does not declare;
 * 3. decide its access (`access.ts`): the person's permission, or one of the
 *    two kinds that run without access checks;
 * 4. plan the run (by reading only): what changes, what it sets off, its
 *    level, an ID and a fingerprint;
 * 5. for a dry run, return the plan; for a run bound to a plan, refuse if the
 *    fresh plan's fingerprint differs;
 * 6. hand the plan to the approval rules, and obey their answer;
 * 7. run the operation's own code, through the service that owns the data.
 *
 * Every check before step 7 is a precondition: each runs before anything is
 * changed, and before any later step reads the site's data. A refusal ends
 * the run with exit 2 and names what to fix; input that does not parse, and a
 * failure, end it with 1. A door renders the outcome its own way.
 *
 * This module is the only caller of an operation's `plan` and `run`: the
 * list's view leaves them out, and its `run` calls this.
 *
 * @module operations/run/run-operation
 * @experimental
 */
import {
  operationDoorRefused,
  operationPlanChanged,
} from "../../cli/errors/areas/operations";
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationAccess,
  OperationDefinition,
  OperationPlan,
} from "../definition";
import type { ListedOperation } from "../list";

import { accessFor } from "./access";
import type { ApprovalQuestion } from "./approval";
import { makePlan } from "./plan";
import {
  RUN_EXIT_CODES,
  type OperationRunDependencies,
  type OperationRunOutcome,
  type OperationRunRequest,
  type OperationRunStatus,
} from "./request";

/** An operation as the list holds it, with its own code, which only this path reads. */
export type RunnableOperation = ListedOperation &
  Pick<OperationDefinition, "plan" | "run">;

/** The outcome `status` ends with, its exit code read from the one table. */
function ended(
  status: OperationRunStatus,
  rest: Omit<OperationRunOutcome, "status" | "exitCode" | "result"> & {
    result?: unknown;
  } = {}
): OperationRunOutcome {
  return { status, exitCode: RUN_EXIT_CODES[status], result: null, ...rest };
}

/** The issues a schema found, as one line each: `path: message`. */
function issueLines(
  issues: ReadonlyArray<{
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
  }>
): string[] {
  return issues.map(issue => {
    const path = (issue.path ?? [])
      .map(part => String(typeof part === "object" ? part.key : part))
      .join(".");
    return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
  });
}

/**
 * The input parsed by `op`'s schema, or the refusal naming what is wrong with
 * it. A schema that throws rather than answers is a failure, not bad input.
 */
async function parsedInput(
  op: RunnableOperation,
  raw: unknown
): Promise<{ value: unknown } | { outcome: OperationRunOutcome }> {
  let result: Awaited<ReturnType<(typeof op.input)["~standard"]["validate"]>>;
  try {
    result = await op.input["~standard"].validate(raw);
  } catch (error) {
    return { outcome: ended("failed", { error }) };
  }
  if (result.issues === undefined) return { value: result.value };
  const lines = issueLines(result.issues);
  return {
    outcome: ended("invalid", {
      error: NextlyError.invalidInput({
        message: `The input for \`nextly ${op.command.join(" ")}\` is not valid. ${lines.join("; ")}.`,
        logContext: { operation: op.id, issues: lines },
      }),
    }),
  };
}

/** Bad input of the request's own shape: a dry run or a binding the operation can't take. */
function requestProblem(
  op: RunnableOperation,
  request: OperationRunRequest
): OperationRunOutcome | undefined {
  const words = `\`nextly ${op.command.join(" ")}\``;
  if (request.dryRun === true && !op.dryRun) {
    return ended("invalid", {
      error: NextlyError.invalidInput({
        message: `${words} offers no dry run. Nothing was read or changed.`,
        logContext: { operation: op.id },
      }),
    });
  }
  if (request.boundTo !== undefined && op.plan === undefined) {
    return ended("invalid", {
      error: NextlyError.invalidInput({
        message: `${words} makes no plan, so a run of it can't be bound to one. Nothing was read or changed.`,
        logContext: { operation: op.id },
      }),
    });
  }
  return undefined;
}

/**
 * The plan for this run, or null for an operation that makes none (a plain
 * read); or the failure that stopped planning.
 */
async function planFor(
  op: RunnableOperation,
  request: OperationRunRequest,
  input: unknown,
  access: OperationAccess
): Promise<{ plan: OperationPlan | null } | { outcome: OperationRunOutcome }> {
  if (op.plan === undefined) return { plan: null };
  try {
    const draft = await op.plan({ door: request.door, access }, input);
    return { plan: makePlan(op, input, draft) };
  } catch (error) {
    return { outcome: ended("failed", { error }) };
  }
}

/** The plan an outcome carries: none for an operation that makes none. */
function withPlan(plan: OperationPlan | null): { plan?: OperationPlan } {
  return plan === null ? {} : { plan };
}

/** A request that passed every check before planning: its parsed input and its access. */
interface Checked {
  readonly input: unknown;
  readonly access: OperationAccess;
}

/**
 * The checks before anything is read: the request's shape, the input, the
 * door, then the access, in that order. Each is a precondition, so a refusal
 * here comes before the operation's own code is called at all.
 */
async function checked(
  op: RunnableOperation,
  request: OperationRunRequest
): Promise<Checked | { outcome: OperationRunOutcome }> {
  const shapeProblem = requestProblem(op, request);
  if (shapeProblem !== undefined) return { outcome: shapeProblem };

  const parsed = await parsedInput(op, request.input);
  if ("outcome" in parsed) return parsed;

  if (!op.doors.includes(request.door)) {
    return {
      outcome: ended("refused", {
        error: operationDoorRefused(op.command, request.door, op.doors),
      }),
    };
  }

  const access = await accessFor(op, request.door, request.caller);
  if (access.kind === "refused") {
    return { outcome: ended("refused", { error: access.error }) };
  }
  return { input: parsed.value, access: access.access };
}

/**
 * What the approval rules are asked: the run's level from its plan (raised
 * by its input and target), or the declared one for a read with no plan.
 */
function approvalQuestion(
  op: RunnableOperation,
  request: OperationRunRequest,
  plan: OperationPlan | null
): ApprovalQuestion {
  return {
    operation: { id: op.id, command: op.command },
    door: request.door,
    caller: request.caller.kind,
    level: plan?.level ?? op.level,
    alwaysAllow: plan?.alwaysAllow ?? op.alwaysAllow,
    effects: op.effects,
    triggers: plan?.triggers ?? [],
    planId: plan?.id ?? null,
  };
}

/** Hands the plan to the approval rules, and runs the operation's own code only if they say so. */
async function decidedAndRun(
  op: RunnableOperation,
  request: OperationRunRequest,
  { input, access }: Checked,
  plan: OperationPlan | null,
  dependencies: OperationRunDependencies
): Promise<OperationRunOutcome> {
  const answer = await dependencies.approval.decide(
    approvalQuestion(op, request, plan)
  );
  if (answer.kind === "hold") {
    return ended("held", { approval: answer.approval, ...withPlan(plan) });
  }
  if (answer.kind === "refuse") {
    return ended("refused", { error: answer.error, ...withPlan(plan) });
  }
  try {
    const result = await op.run({ door: request.door, access, plan }, input);
    return ended("done", { result, ...withPlan(plan) });
  } catch (error) {
    return ended("failed", { error, ...withPlan(plan) });
  }
}

/**
 * Runs `op` as `request` asks, through every step above, and answers how it
 * ended. Never throws for anything the operation's own code does: a failure
 * comes back as the outcome `failed`.
 */
export async function runOperation(
  op: RunnableOperation,
  request: OperationRunRequest,
  dependencies: OperationRunDependencies
): Promise<OperationRunOutcome> {
  const ready = await checked(op, request);
  if ("outcome" in ready) return ready.outcome;

  const planned = await planFor(op, request, ready.input, ready.access);
  if ("outcome" in planned) return planned.outcome;
  const { plan } = planned;

  if (request.dryRun === true) return ended("planned", withPlan(plan));

  // A plan is made for every bound run (`requestProblem` refuses binding an
  // operation that makes none), so the comparison always has one to read.
  if (
    request.boundTo !== undefined &&
    plan?.fingerprint !== request.boundTo.fingerprint
  ) {
    return ended("refused", {
      ...withPlan(plan),
      error: operationPlanChanged(op.command, plan?.id ?? "none"),
    });
  }

  return decidedAndRun(op, request, ready, plan, dependencies);
}
