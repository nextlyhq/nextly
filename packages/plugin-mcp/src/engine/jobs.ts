/**
 * Long operations: how a door answers a call that started a background run,
 * and how the app follows the run.
 *
 * A long operation starts its run in the background, and the engine answers
 * at once with the run's ID, state and progress (the outcome's `job`). What
 * the app gets depends on what it can follow:
 *
 * - An app that declares the Tasks extension on the call gets a task. The
 *   door answers `tasks/get` and `tasks/cancel` by running the status and
 *   cancel operations through the engine, as the same caller, so who may
 *   read or stop a run is decided where every other permission is. Nothing
 *   is kept in the door between requests: the task's ID names the tool, the
 *   format its answer was asked in and the run, and the run's record holds
 *   the rest.
 * - Every other app gets the run's ID, state and progress, and the names of
 *   the status and cancel tools to call next.
 *
 * @module jobs
 * @experimental
 */
import { CLIENT_CAPABILITIES_META_KEY } from "@modelcontextprotocol/server";

import { oneLine } from "./answers";
import type { OperationJob } from "./operation";
import { FORMATS, type AnswerFormat } from "./schemas";

/** The operation that reports a background run's state, progress and outcome. */
export const JOB_STATUS_OPERATION = "jobs.get";

/** The operation that asks a background run to stop. */
export const JOB_CANCEL_OPERATION = "jobs.cancel";

/** The Tasks extension's identifier, as apps and servers declare it. */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/**
 * How often an app should ask after a task, in milliseconds. Background runs
 * move in steps of seconds at least, so asking more often learns nothing.
 */
const TASK_POLL_INTERVAL_MS = 5_000;

/**
 * A task's status, as the Tasks extension names them. A task here is never
 * `failed`, which the extension keeps for a fault of the protocol itself: a
 * run that ran and failed is a completed task whose result is a tool error.
 */
type TaskStatus = "working" | "completed" | "cancelled";

/** The run states that end a run, and the task status each becomes. */
const FINAL_STATUS: Readonly<Record<string, TaskStatus>> = {
  done: "completed",
  // Its result is the tool error the call would have answered at once.
  failed: "completed",
  cancelled: "cancelled",
};

/**
 * The task status for a run in `state`. Only the states that end a run are
 * named; every other one (queued, running, paused, waiting for approval)
 * means the run is still under way, so the task is still working.
 */
function taskStatusOf(state: string): TaskStatus {
  return FINAL_STATUS[state] ?? "working";
}

/** Whether `value` is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether the request whose `_meta` envelope is `envelope` declares the Tasks
 * extension. Protocol revision 2026-07-28 carries the client's capabilities
 * on each request; a request without them, as on earlier revisions, declares
 * nothing, and gets no task.
 */
export function declaresTasks(envelope: unknown): boolean {
  if (!isRecord(envelope)) return false;
  const capabilities = envelope[CLIENT_CAPABILITIES_META_KEY];
  if (!isRecord(capabilities)) return false;
  const extensions = capabilities.extensions;
  return isRecord(extensions) && isRecord(extensions[TASKS_EXTENSION]);
}

/**
 * Between the parts of a task's ID. A tool name is lower-case letters,
 * digits and underscores, and a format is one word, so neither holds one;
 * the run's ID, last, may.
 */
const TASK_ID_SEPARATOR = ":";

/** What a task's ID names. */
export interface TaskIdParts {
  readonly tool: string;
  /** The format the call asked its answer in, which the finished result is given in. */
  readonly format: AnswerFormat;
  readonly jobId: string;
}

/**
 * The ID of the task following `jobId`, started by `tool` with its answer
 * asked in `format`: all three, so a later request finds the tool, the run
 * and how to write the result with nothing kept in the door. The ID grants
 * nothing: reading or stopping the run is the engine's decision.
 */
export function taskIdFor(
  tool: string,
  format: AnswerFormat,
  jobId: string
): string {
  return [tool, format, jobId].join(TASK_ID_SEPARATOR);
}

/** What a task's ID names, or undefined when it names no tool, format and run. */
export function taskIdParts(taskId: string): TaskIdParts | undefined {
  const first = taskId.indexOf(TASK_ID_SEPARATOR);
  const second = taskId.indexOf(TASK_ID_SEPARATOR, first + 1);
  if (first <= 0 || second < 0 || second === taskId.length - 1) {
    return undefined;
  }
  const format = FORMATS.find(each => each === taskId.slice(first + 1, second));
  if (format === undefined) return undefined;
  return {
    tool: taskId.slice(0, first),
    format,
    jobId: taskId.slice(second + 1),
  };
}

/** How far the run has got, in words, or undefined when its record says nothing. */
function progressText(job: OperationJob): string | undefined {
  const { stage, done, total } = job.progress ?? {};
  const counted =
    typeof done === "number"
      ? typeof total === "number"
        ? `${done} of ${total} done`
        : `${done} done`
      : undefined;
  const parts = [stage, counted].filter(
    (part): part is string => typeof part === "string" && part !== ""
  );
  return parts.length > 0 ? parts.join(": ") : undefined;
}

/** The most characters a task's status message holds. */
const MAX_STATUS_MESSAGE_CHARACTERS = 200;

/**
 * How far the run has got, as a task's status message: on one line and cut
 * to {@link MAX_STATUS_MESSAGE_CHARACTERS}, since it is the engine's text,
 * which can carry anything a run's data does, and no answer cap measures it.
 */
function statusMessageOf(job: OperationJob): string | undefined {
  const progress = progressText(job);
  if (progress === undefined) return undefined;
  const line = oneLine(progress);
  return line.length > MAX_STATUS_MESSAGE_CHARACTERS
    ? `${line.slice(0, MAX_STATUS_MESSAGE_CHARACTERS - 1)}…`
    : line;
}

/** A task as the Tasks extension describes one, without its outcome. */
export interface TaskState {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly statusMessage?: string;
  readonly createdAt: string;
  readonly lastUpdatedAt: string;
  /** The run's record keeps it, so the task has no end of its own. */
  readonly ttlMs: null;
  readonly pollIntervalMs: number;
}

/** The task following `job` under `taskId`. */
export function taskStateOf(taskId: string, job: OperationJob): TaskState {
  const statusMessage = statusMessageOf(job);
  return {
    taskId,
    status: taskStatusOf(job.state),
    ...(statusMessage === undefined ? {} : { statusMessage }),
    createdAt: job.createdAt,
    lastUpdatedAt: job.updatedAt,
    ttlMs: null,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
  };
}

/** The tools an app without tasks calls to follow a run, by name. */
export interface JobTools {
  readonly status: string;
  readonly cancel: string;
}

/**
 * What a call of a long operation answers an app without tasks: the run, as
 * far as the engine reported it, and the tools that follow it.
 */
export function jobAnswerData(
  job: OperationJob,
  tools: JobTools
): Record<string, unknown> {
  return {
    job: {
      id: job.id,
      state: job.state,
      ...(job.progress === undefined ? {} : { progress: job.progress }),
    },
    statusTool: tools.status,
    cancelTool: tools.cancel,
  };
}

/** The lines that tell an app without tasks how to follow the run `job`. */
export function jobAnswerLines(
  job: OperationJob,
  tools: JobTools,
  codeSpan: (text: string) => string
): string[] {
  const id = JSON.stringify({ id: job.id });
  const progress = progressText(job);
  return [
    // The progress is the engine's text, which can carry anything a run's
    // data does, so it is written as inline code, never as the answer's own
    // Markdown.
    `This runs in the background as ${codeSpan(job.id)}, which is ${codeSpan(job.state)}${progress === undefined ? "" : ` (${codeSpan(progress)})`}.`,
    "",
    `Call ${codeSpan(tools.status)} with ${codeSpan(id)} to see its progress and, once it ends, its outcome; call ${codeSpan(tools.cancel)} with the same to stop it. Don't call this tool again to check on it: that starts another run.`,
  ];
}
