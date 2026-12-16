/**
 * Starting a long operation's background run: the hand-off at the run step.
 *
 * A long operation's own code answers its run's input instead of doing the work; the run path
 * records the run here, on the site's run record, under the run kind registered with the
 * operation's ID, for the site's jobs runner (`runs_in: jobs`) on every door. A door that answers
 * at once hands back the run's ID; the command line then drives the run's passes itself while it
 * waits (`drive.ts`), and anything else that runs the site's jobs carries on once it stops.
 *
 * @module operations/long/start
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";
import type { Door, OperationRunInput } from "../definition";
import type { ListedOperation } from "../list";

import { jobOf, type OperationJob } from "./job";
import type { OperationRunRecord } from "./runs";

/** Whether `value` is JSON: what a run's input must be to be stored and handed back unchanged. */
function isJson(value: unknown): boolean {
  if (value === null) return true;
  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object":
      if (Array.isArray(value)) return value.every(isJson);
      return isJsonObject(value);
    default:
      return false;
  }
}

/** Whether `value` is a plain JSON object, as a run's input is stored. */
function isJsonObject(value: unknown): value is OperationRunInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every(isJson);
}

/** What starting a long operation's run takes. */
export interface StartBackgroundRun {
  readonly record: Pick<OperationRunRecord, "start">;
  readonly operation: ListedOperation;
  /** What the operation's own code answered: its run's input. */
  readonly input: unknown;
  /** The person the run acts for, by account ID, where a person asked. */
  readonly startedBy: string | null;
  /** The fingerprint of the plan the run went ahead on, where it had one. */
  readonly planDigest: string | null;
  /** The door the run was started through, which its job is reported to. */
  readonly door: Door;
}

/**
 * Records the background run of a long operation and answers it as the doors report it.
 *
 * @throws NextlyError (`INTERNAL_ERROR`) when the operation's code answered no run input: a JSON
 *   object is the one thing its `run` may answer.
 */
export async function startBackgroundRun(
  start: StartBackgroundRun
): Promise<OperationJob> {
  if (!isJsonObject(start.input)) {
    throw NextlyError.internal({
      logContext: {
        reason: "long-operation-run-input",
        operation: start.operation.id,
      },
    });
  }
  const run = await start.record.start({
    kind: start.operation.id,
    input: start.input,
    runsIn: "jobs",
    startedBy: start.startedBy,
    planDigest: start.planDigest,
  });
  return jobOf(run, start.operation, start.door);
}
