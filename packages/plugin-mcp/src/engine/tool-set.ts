/**
 * The adapter: a door's MCP tools, built once from the operations marked for
 * agents, and served per request for one caller.
 *
 * `buildToolSet` runs when the door starts. It names every tool, gives it a
 * title, a description, its input and output JSON Schemas and its four hints,
 * and checks the names against the adapter's table; any problem stops the
 * door from starting, naming the tool. Nothing about a tool's definition is
 * computed again.
 *
 * `serve` runs per request. It binds the caller, filters the prebuilt list to
 * the tools the caller may use, and answers `tools/list` and `tools/call` on
 * the protocol library's `Server`. A tool the caller may not use is refused
 * exactly as one that doesn't exist. Old names of renamed tools are accepted
 * but never listed. A call is answered within the time limit, or told why not,
 * and one the app cancels ends at once (`./time-limit`).
 *
 * @module tool-set
 * @experimental
 */
import { isDeepStrictEqual } from "node:util";

import {
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type Server,
  type Tool,
} from "@modelcontextprotocol/server";
import { NextlyError } from "nextly/errors";
import { z } from "nextly/zod";

import {
  answerText,
  conciseCut,
  MAX_ANSWER_CHARACTERS,
  VALUES_ARE_DATA_LINE,
  type AnswerContext,
} from "./answers";
import {
  APPROVAL_PAGE_NEXT,
  approvalPageRefusal,
  asksPersonFirst,
  needsApprovalPage,
  REQUIRES_USER_INTERACTION,
  withholdsApprovalPageOperations,
} from "./approvals";
import { decodeCursor, encodeCursor } from "./cursors";
import {
  code,
  errorAnswer,
  logSafely,
  nearestNames,
  newRequestId,
  type ToolLogger,
} from "./errors";
import { hintsFor, type ToolHints } from "./hints";
import {
  declaresTasks,
  JOB_CANCEL_OPERATION,
  JOB_STATUS_OPERATION,
  jobAnswerData,
  jobAnswerLines,
  TASKS_EXTENSION,
  taskIdFor,
  taskIdParts,
  taskStateOf,
  type JobTools,
} from "./jobs";
import {
  nameMapOf,
  type NameMap,
  startUpRefusal,
  TOOL_TABLE,
  type ResolvedName,
  type ToolTableRow,
} from "./names";
import type {
  AgentOperation,
  Door,
  OperationJob,
  OperationOutcome,
  OperationPage,
  OperationSource,
  SchemaResult,
} from "./operation";
import {
  AFTER_KEY,
  DEFAULT_PAGE_SIZE,
  FORMAT_KEY,
  FORMATS,
  isOpenRecord,
  LIMIT_KEY,
  MAX_PAGE_SIZE,
  PAGE_KEY,
  propertiesOf,
  toolSchemas,
  type AnswerFormat,
} from "./schemas";
import { TOOL_TIME_LIMIT_MS, withinLimit } from "./time-limit";

/** The most elements (array entries and object keys) one call's arguments may hold. */
export const DEFAULT_MAX_INPUT_ELEMENTS = 10_000;

/** One tool as the door serves it, built once. */
export interface ServedTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: ToolHints;
  /**
   * Whether it carries Claude Code's "requires user interaction" flag: its
   * operation waits for the site's approval page, on a door that reaches a
   * live site.
   */
  readonly requiresUserInteraction: boolean;
  /** Whether it pages, taking `limit` and `after` and answering with `page`. */
  readonly paged: boolean;
  /** The old names it still answers to, unlisted. */
  readonly oldNames: readonly string[];
  readonly operation: AgentOperation;
  /** Its row in the adapter's table: the inputs it sets itself, and what its answer leaves out. */
  readonly row: ToolTableRow;
  /** The tool's entry in `tools/list`, the same object for every request. */
  readonly definition: Tool;
}

/** What a door decides when it builds its tools. */
export interface ToolSetOptions {
  /** The door these tools are for; only operations that run on it are served. */
  readonly door: Door;
  /** The most elements one call's arguments may hold. */
  readonly maxInputElements?: number;
  /** The longest one call may take, in milliseconds: 55 seconds unless given. */
  readonly timeLimitMs?: number;
}

/** What one request binds: who is calling, and what they may use. */
export interface ToolBinding<Caller> {
  readonly caller: Caller;
  /**
   * Whether this caller may use `operation`. Leaving it out allows every
   * served tool; the operation engine still checks permission on each run.
   */
  allows?(operation: AgentOperation): boolean;
  /** The site's address, such as `https://example.com`, for admin links. */
  readonly adminOrigin?: string;
  readonly logger: ToolLogger;
  /** This request's ID; a fresh one per call when left out. */
  requestId?(): string;
}

/** A door's tools, built once. */
export interface ToolSet<Caller> {
  readonly door: Door;
  /** Every tool the door serves, in the order the operations were given. */
  readonly tools: readonly ServedTool[];
  /**
   * The IDs of the operations marked for agents on this door that the
   * adapter's table does not curate, in the order given: passed over, so
   * they get no tool and no call reaches them.
   */
  readonly passedOver: readonly string[];
  /**
   * Answers `tools/list` and `tools/call` on `server` for one caller. Call it
   * before the server connects; it declares the tools capability.
   */
  serve(server: Server, binding: ToolBinding<Caller>): void;
}

/**
 * Whether `operation` is marked for agents, runs on `door`, and takes no
 * secret input: a secret given in a chat stays in the chat's history, and in
 * whatever the chat app keeps of it.
 */
function servedOn(operation: AgentOperation, door: Door): boolean {
  return (
    operation.chatExposed &&
    operation.doors.includes(door) &&
    (operation.secretInputs ?? []).length === 0
  );
}

/** The operation's summary without a closing full stop, as a title. */
function titleOf(operation: AgentOperation): string {
  return operation.summary.replace(/\.\s*$/, "");
}

/** One tool's definition on `door`, built once, or the problems that stop it being served. */
function servedTool(
  name: string,
  operation: AgentOperation,
  door: Door,
  row: ToolTableRow
): ServedTool | { readonly problems: readonly string[] } {
  const schemas = toolSchemas(name, operation, row);
  if ("problems" in schemas) return schemas;
  const title = titleOf(operation);
  const description = row.description ?? operation.description;
  const annotations = Object.freeze(hintsFor(operation));
  const requiresUserInteraction = asksPersonFirst(operation, door);
  const definition: Tool = Object.freeze({
    name,
    title,
    description,
    inputSchema: schemas.input as Tool["inputSchema"],
    // A long tool's call answers with its background run, not its result,
    // so it lists no output schema; the result is still checked against the
    // operation's own schema when the run ends.
    ...(operation.long === true ? {} : { outputSchema: schemas.output }),
    annotations,
    // Only where it is set, so every other tool's definition is unchanged.
    ...(requiresUserInteraction
      ? { _meta: Object.freeze({ [REQUIRES_USER_INTERACTION]: true }) }
      : {}),
  });
  return Object.freeze({
    name,
    title,
    description,
    inputSchema: schemas.input,
    outputSchema: schemas.output,
    annotations,
    requiresUserInteraction,
    paged: schemas.paged,
    oldNames: Object.freeze(
      (operation.toolNameAliases ?? []).map(alias => alias.name)
    ),
    operation,
    row,
    definition,
  });
}

/** How many elements `value` holds, counting past `max` no further. */
function elementCount(value: unknown, max: number): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    const children: unknown[] = Array.isArray(node)
      ? node
      : Object.keys(node).map(key => (node as Record<string, unknown>)[key]);
    for (const child of children) {
      count++;
      if (count > max) return count;
      if (child !== null && typeof child === "object") stack.push(child);
    }
  }
  return count;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a background run with what the adapter reads of one. */
function isJob(value: unknown): value is OperationJob {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id !== "" &&
    typeof value.operation === "string" &&
    typeof value.state === "string" &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

/** A validation refusal for one input, in core's validation shape. */
function inputRefusal(path: string, message: string): NextlyError {
  return NextlyError.validation({
    errors: [{ path, code: "INVALID_INPUT", message }],
  });
}

/** An issue's path as dotted text, a keyed segment (`{ key }`) by its key. */
function issuePath(path: Issue["path"]): string {
  return (path ?? [])
    .map(part => String(typeof part === "object" ? part.key : part))
    .join(".");
}

/** Standard Schema issues as core's validation refusal. */
type Issue = Extract<SchemaResult, { issues: unknown }>["issues"][number];

function issuesRefusal(issues: readonly Issue[]): NextlyError {
  return NextlyError.validation({
    errors: issues.map(issue => ({
      path: issuePath(issue.path),
      code: "INVALID",
      message: issue.message.endsWith(".")
        ? issue.message
        : `${issue.message}.`,
    })),
  });
}

/** What the call's arguments ask of the adapter, and what goes to the operation. */
interface PreparedCall {
  /**
   * The input as the operation's schema parsed it, whatever value that is: a
   * schema may transform the object it checks into something else.
   */
  readonly input: unknown;
  /**
   * The inputs as the caller sent them, before the operation's schema parsed
   * them: what a cursor is fingerprinted on, both when it is handed out and
   * when it comes back, so defaults a schema fills in can't make the two
   * differ.
   */
  readonly query: Readonly<Record<string, unknown>>;
  readonly format: AnswerFormat;
}

/** A call refused before its operation runs, with the names to suggest. */
interface RefusedCall {
  readonly refused: NextlyError;
  readonly suggestions?: readonly string[];
}

function isRefused(value: object): value is RefusedCall {
  return "refused" in value;
}

/** The refusal for arguments that are too large or not an object, if they are. */
function shapeRefusal(
  args: unknown,
  maxElements: number
): RefusedCall | undefined {
  if (elementCount(args, maxElements) > maxElements) {
    return {
      refused: new NextlyError({
        code: "PAYLOAD_TOO_LARGE",
        publicMessage: `The arguments hold more than ${maxElements} elements, the most one call may send.`,
      }),
    };
  }
  if (args !== undefined && !isRecord(args)) {
    return { refused: inputRefusal("", "The arguments must be an object.") };
  }
  return undefined;
}

/** The refusal for an input the tool doesn't take, with the close names it does. */
function unknownKeyRefusal(
  tool: ServedTool,
  raw: Readonly<Record<string, unknown>>
): RefusedCall | undefined {
  const strict = tool.inputSchema.additionalProperties === false;
  const known = Object.keys(propertiesOf(tool.inputSchema) ?? {});
  // The inputs its row takes away are refused even where the operation's own
  // schema lets any name through.
  const { leftOut = [], fixed = {} } = tool.row;
  const unknownKey = Object.keys(raw).find(
    key =>
      !known.includes(key) &&
      (strict || leftOut.includes(key) || Object.hasOwn(fixed, key))
  );
  if (unknownKey === undefined) return undefined;
  return {
    refused: NextlyError.validation({
      errors: [
        {
          path: unknownKey,
          code: "UNKNOWN_KEY",
          message: "This tool takes no input by this name.",
        },
      ],
    }),
    suggestions: nearestNames(unknownKey, known),
  };
}

/** The answer format the call asks for, the default when it names none. */
function formatOf(
  raw: Readonly<Record<string, unknown>>
): AnswerFormat | RefusedCall {
  // Only a missing value takes the default: an explicit null is refused.
  const format = raw[FORMAT_KEY] === undefined ? FORMATS[0] : raw[FORMAT_KEY];
  return format === "concise" || format === "detailed"
    ? format
    : { refused: inputRefusal(FORMAT_KEY, 'Must be "concise" or "detailed".') };
}

/** The page size the call asks for, the default when it names none. */
function limitOf(
  input: Readonly<Record<string, unknown>>
): number | RefusedCall {
  // Only a missing value takes the default: an explicit null is refused.
  const asked =
    input[LIMIT_KEY] === undefined ? DEFAULT_PAGE_SIZE : input[LIMIT_KEY];
  const valid =
    typeof asked === "number" &&
    Number.isInteger(asked) &&
    asked >= 1 &&
    asked <= MAX_PAGE_SIZE;
  return valid
    ? asked
    : {
        refused: inputRefusal(
          LIMIT_KEY,
          `Must be a whole number from 1 to ${MAX_PAGE_SIZE}.`
        ),
      };
}

/**
 * The operation's own cursor inside the call's `after`, or `undefined` when
 * the call sent none.
 */
function cursorOf(
  tool: ServedTool,
  input: Readonly<Record<string, unknown>>
): { readonly next: string } | RefusedCall | undefined {
  const after = input[AFTER_KEY];
  if (after === undefined) return undefined;
  if (typeof after !== "string") {
    return {
      refused: inputRefusal(
        AFTER_KEY,
        "Must be the `page.next` cursor from an earlier answer."
      ),
    };
  }
  const decoded = decodeCursor(after, tool.name, input);
  if (!("problem" in decoded)) return decoded;
  return {
    refused: inputRefusal(
      AFTER_KEY,
      `The cursor ${decoded.problem}; send \`page.next\` from the previous answer of this tool, with the same other inputs.`
    ),
  };
}

/** For a list tool, sets the call's page size and unwraps its cursor, or answers the refusal. */
function paging(
  tool: ServedTool,
  input: Record<string, unknown>
): RefusedCall | undefined {
  if (!tool.paged) return undefined;
  const limit = limitOf(input);
  if (typeof limit !== "number") return limit;
  input[LIMIT_KEY] = limit;
  const cursor = cursorOf(tool, input);
  if (cursor && isRefused(cursor)) return cursor;
  if (cursor) input[AFTER_KEY] = cursor.next;
  return undefined;
}

/** The call's arguments checked and split, or why they were refused. */
async function prepareCall(
  tool: ServedTool,
  args: unknown,
  maxElements: number
): Promise<PreparedCall | RefusedCall> {
  const shape = shapeRefusal(args, maxElements);
  if (shape) return shape;
  const raw: Readonly<Record<string, unknown>> = isRecord(args) ? args : {};
  const unknownKey = unknownKeyRefusal(tool, raw);
  if (unknownKey) return unknownKey;
  const format = formatOf(raw);
  if (typeof format !== "string") return format;
  // What the tool sets itself is never in `raw`: its schema doesn't take it.
  const input: Record<string, unknown> = { ...raw, ...tool.row.fixed };
  delete input[FORMAT_KEY];
  const pagingRefusal = paging(tool, input);
  if (pagingRefusal) return pagingRefusal;
  const checked = await tool.operation.input["~standard"].validate(input);
  if (checked.issues) return { refused: issuesRefusal(checked.issues) };
  return {
    input: checked.value,
    query: input,
    format,
  };
}

/**
 * The result as the operation's own output schema parsed it, when the outcome
 * keeps the operation's contract: its result meets that schema, and a list
 * tool's outcome says where the list stands. One that doesn't is a defect:
 * logged by what was wrong, never by its values, and answered as an internal
 * error rather than sent on. A list answered with no page would otherwise read
 * as complete, hiding every row after the first page. The parsed value is what
 * the answer carries, so a schema that fills in a default sends it.
 */
async function validResult(
  tool: ServedTool,
  outcome: OperationOutcome,
  logger: ToolLogger,
  requestId: string
): Promise<{ readonly result: unknown } | undefined> {
  const context = { requestId, tool: tool.name, operation: tool.operation.id };
  if (tool.paged && outcome.page === undefined) {
    logSafely(
      logger,
      "@nextlyhq/plugin-mcp: a list operation answered without its page",
      context
    );
    return undefined;
  }
  const checked = await tool.operation.output["~standard"].validate(
    outcome.result
  );
  if (!checked.issues) return { result: checked.value };
  logSafely(
    logger,
    "@nextlyhq/plugin-mcp: an operation's result failed its output schema",
    {
      ...context,
      paths: checked.issues.map(issue => issuePath(issue.path)),
    }
  );
  return undefined;
}

/**
 * The result in the format the call asked for, and the format it is in: the
 * concise cut, or the full result (so `detailed`) whenever the cut would not
 * pass the operation's own schema, or the full result when `detailed` was
 * asked for. The answer's words follow the format the data is in. `chosen`
 * says whether the call named the fields it wants.
 */
async function inFormat(
  tool: ServedTool,
  result: unknown,
  format: AnswerFormat,
  chosen: boolean
): Promise<{ readonly data: unknown; readonly format: AnswerFormat }> {
  // An answer its row keeps whole is the detailed one, whatever was asked.
  if (format !== "concise" || tool.row.whole === true) {
    return { data: result, format: "detailed" };
  }
  const { pageStatedIn } = tool.row;
  const cut = conciseCut(result, tool.outputSchema, chosen);
  // What the row leaves out of the answer is still part of the operation's
  // own result, which the cut is checked as.
  const whole =
    pageStatedIn !== undefined && isRecord(cut) && isRecord(result)
      ? { ...cut, [pageStatedIn]: result[pageStatedIn] }
      : cut;
  const checked = await tool.operation.output["~standard"].validate(whole);
  // A cut that dropped nothing is the full answer, and is called that.
  return checked.issues || isDeepStrictEqual(whole, result)
    ? { data: result, format: "detailed" }
    : { data: cut, format };
}

/**
 * The `page` a list answer carries: the operation's cursor wrapped for this
 * tool and query, the page size the operation used, and its total and
 * truncation when it gave them.
 */
function pageData(
  tool: string,
  page: OperationPage,
  query: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const optional = Object.entries({
    total: page.total,
    truncated: page.truncated,
  }).filter(([, value]) => value !== undefined);
  return {
    next: page.next === null ? null : encodeCursor(tool, query, page.next),
    limit: page.limit,
    ...Object.fromEntries(optional),
  };
}

/** The data an answer carries, and its format: the result in its format, with a list tool's page beside it. */
async function answerData(
  tool: ServedTool,
  result: unknown,
  page: OperationPage | undefined,
  prepared: PreparedCall
): Promise<{ readonly data: unknown; readonly format: AnswerFormat }> {
  const formatted = await inFormat(
    tool,
    result,
    prepared.format,
    prepared.query.fields !== undefined
  );
  // A list outcome always has its page here: `validResult` refused any without one.
  if (!tool.paged || !isRecord(formatted.data) || !page) return formatted;
  const { pageStatedIn } = tool.row;
  return {
    data: {
      ...Object.fromEntries(
        Object.entries(formatted.data).filter(([key]) => key !== pageStatedIn)
      ),
      [PAGE_KEY]: pageData(tool.name, page, prepared.query),
    },
    format: formatted.format,
  };
}

/** What the Markdown answer needs besides the data. */
function answerContext(
  tool: ServedTool,
  format: AnswerFormat,
  adminOrigin: string | undefined,
  resolved: ResolvedName
): AnswerContext {
  const renamed =
    resolved.renamedFrom === undefined
      ? undefined
      : {
          from: resolved.renamedFrom,
          to: resolved.name,
          removableFrom: resolved.removableFrom ?? "",
        };
  return {
    title: tool.title,
    format,
    paged: tool.paged,
    ...(adminOrigin === undefined ? {} : { adminOrigin }),
    ...(renamed ? { renamed } : {}),
    ...leadOf(tool),
  };
}

/** What `tool`'s answer says of the texts in it before any of them. */
function leadOf(tool: ServedTool): Pick<AnswerContext, "lead"> {
  const says =
    tool.row.says ??
    (tool.operation.content === undefined ? undefined : VALUES_ARE_DATA_LINE);
  return says === undefined ? {} : { lead: [says] };
}

/**
 * The refusal for an answer over the cap. A read says how to ask for less. A
 * tool that changes something, or starts a background run, has already run
 * when its answer is measured, so it says so, and points away from calling
 * again, which would make the change twice or start a second run.
 */
function answerTooLarge(tool: ServedTool): NextlyError {
  const limit = `${MAX_ANSWER_CHARACTERS} characters`;
  return new NextlyError({
    code: "PAYLOAD_TOO_LARGE",
    publicMessage:
      afterRunNext(tool) === undefined
        ? `The answer would be longer than ${limit}, so none of it was sent.`
        : `The action ran, but its answer would be longer than ${limit}, so none of it was sent.`,
  });
}

/** What to do after a tool that changes something has run but its answer couldn't be sent. */
const ALREADY_RAN =
  "The action already ran, so don't call it again to see the answer: check what changed with a read tool instead.";

/** What to do after a long tool's run has started but an answer about it couldn't be sent. */
const RUN_STARTED =
  "The background run has already started, so don't call this tool again: that starts another run. Follow this one with the status tool instead.";

/**
 * What every refusal after `tool` has run says to do next, or undefined for
 * a read, which can be called again. A long tool's run has started whatever
 * its hints say, so calling it again would start another.
 */
function afterRunNext(tool: ServedTool): string | undefined {
  if (tool.operation.long === true) return RUN_STARTED;
  return tool.annotations.readOnlyHint ? undefined : ALREADY_RAN;
}

/** What to do after an answer over the cap: ask for less from a read; otherwise, what `afterRunNext` says. */
function answerTooLargeNext(tool: ServedTool): string {
  return (
    afterRunNext(tool) ??
    `Ask for less: ${waysToAskForLess(tool)}, then call again.`
  );
}

/** How a call of `tool` asks for less, naming only inputs the tool takes. */
function waysToAskForLess(tool: ServedTool): string {
  const takes = propertiesOf(tool.inputSchema) ?? {};
  const ways = [
    ...(Object.hasOwn(takes, "fields")
      ? ["name fewer fields with `fields`"]
      : []),
    ...(Object.hasOwn(takes, "field")
      ? ["ask for one field with `field`"]
      : []),
    ...(tool.paged ? [`set a smaller \`${LIMIT_KEY}\``, "add a filter"] : []),
  ];
  // An answer that is never cut has no concise one to ask for.
  if (tool.row.whole !== true && !isOpenRecord(tool.outputSchema)) {
    ways.push('use `format: "concise"`');
  }
  return ways.length > 1
    ? `${ways.slice(0, -1).join(", ")}${ways.length > 2 ? "," : ""} or ${ways.at(-1)}`
    : (ways[0] ?? "send a narrower call");
}

/** What a call whose wait has ended gives back: no one is sent it. */
const UNHEARD: CallToolResult = Object.freeze({ content: [], isError: true });

/** `ms` in words: "55 seconds". */
function inSeconds(ms: number): string {
  const seconds = ms / 1000;
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

/** The refusal of a call that took longer than `limitMs`. */
function tookTooLong(limitMs: number): NextlyError {
  return new NextlyError({
    code: "TOOL_TIMED_OUT",
    statusCode: 504,
    publicMessage: `The call took longer than ${inSeconds(limitMs)}, the most one may take, so it was ended without its answer.`,
  });
}

/**
 * What to do after a call that ran out of time. A read may be called again,
 * for less. A tool that changes something, or starts a background run, may
 * still finish once its operation has `started`, so its caller checks rather
 * than repeats; before that, nothing has run, and calling again is safe.
 */
function tookTooLongNext(tool: ServedTool, started: boolean): string {
  if (!started) return "Nothing was run. Try again in a moment.";
  if (tool.operation.long === true) {
    return "A background run may have started, so don't call this tool again before you have looked for that run.";
  }
  return tool.annotations.readOnlyHint
    ? `Ask for less: ${waysToAskForLess(tool)}, then call again.`
    : "The action may still finish, so don't call it again to be sure: check what changed with a read tool first.";
}

/** The `next` every refusal after `tool` has run carries, as `refuse` takes it. */
function afterRunOf(tool: ServedTool): { readonly next?: string } {
  const next = afterRunNext(tool);
  return next === undefined ? {} : { next };
}

/**
 * `answer` as `tool`'s answer, or, when its text is over the cap, the
 * refusal saying so: every answer a tool gives is measured and sent here.
 */
function sentAnswer(
  server: Server,
  tool: ServedTool,
  answer: { readonly text: string; readonly data: unknown },
  refuse: (error: unknown, extra?: { readonly next?: string }) => CallToolResult
): CallToolResult {
  if (answer.text.length > MAX_ANSWER_CHARACTERS) {
    return refuse(answerTooLarge(tool), { next: answerTooLargeNext(tool) });
  }
  return server.projectCallToolResult(
    {
      content: [{ type: "text", text: answer.text }],
      // Every JSON value, not only objects: the protocol library wraps a
      // list or a single value for the revisions that need an object.
      structuredContent: answer.data,
    },
    // The schema the tool lists, which a long tool's doesn't.
    tool.definition.outputSchema
  );
}

/**
 * This call's request ID: the door's, or a fresh one when the door gives none,
 * gives something that isn't text, or throws. The door's function runs before
 * anything can be answered, so a throw from it, or a value the answer can't
 * write, would reach the protocol library, which sends the thrown message to
 * the agent.
 */
function requestIdFor(binding: ToolBinding<unknown>): string {
  try {
    const given: unknown = binding.requestId?.();
    return typeof given === "string" ? given : newRequestId();
  } catch {
    return newRequestId();
  }
}

/**
 * The row that curates `operation` under `name` in `table`, if one does: a row
 * of that name that names the operation's ID. A door serves only what its table curates, so a
 * tool is opt-in: an operation marked for agents with no row, a row that
 * names no operation yet, or a row naming another operation, all leave the
 * operation passed over rather than stop the door. Every command core adds
 * for its own command line can be marked for agents without the MCP doors
 * refusing to start over it; `__tests__/core-operations.test.ts` lists the
 * core operations each door passes over, so a new one is seen in review, and
 * holds each row that names an operation to one that exists, so a renamed or
 * removed operation is caught there.
 */
function curatingRow(
  table: ReadonlyMap<string, ToolTableRow>,
  name: string,
  operation: AgentOperation
): ToolTableRow | undefined {
  const row = table.get(name);
  return row?.operation === operation.id ? row : undefined;
}

/**
 * The operations `door` serves, each with its tool name, and, on a door that
 * withholds them, the ones that need the approval page, by every name they
 * answer to. A withheld operation gets no tool: a call naming it is refused
 * with where to do it instead, and it never runs. Only what `table` curates is
 * either: every other operation marked for agents on the door is passed over,
 * so a call naming it is answered as a tool that doesn't exist.
 */
function splitWithheld<Caller>(
  source: OperationSource<Caller>,
  door: Door,
  table: readonly ToolTableRow[]
): {
  readonly named: readonly {
    readonly name: string;
    readonly operation: AgentOperation;
    readonly row: ToolTableRow;
  }[];
  readonly withheld: ReadonlyMap<string, AgentOperation>;
  readonly passedOver: readonly string[];
} {
  const withholds = withholdsApprovalPageOperations(door);
  const rows = new Map(table.map(row => [row.name, row]));
  const named: {
    name: string;
    operation: AgentOperation;
    row: ToolTableRow;
  }[] = [];
  const withheld = new Map<string, AgentOperation>();
  const passedOver: string[] = [];
  for (const operation of source.operations) {
    if (!servedOn(operation, door)) continue;
    const name = source.toolNameOf(operation);
    const row = curatingRow(rows, name, operation);
    if (row === undefined) {
      passedOver.push(operation.id);
      continue;
    }
    if (withholds && needsApprovalPage(operation)) {
      withheld.set(name, operation);
      for (const alias of operation.toolNameAliases ?? []) {
        withheld.set(alias.name, operation);
      }
    } else {
      named.push({ name, operation, row });
    }
  }
  return { named, withheld, passedOver };
}

/**
 * The names this door withholds that a served tool answers to as well. A
 * call to one would run the served tool, never meeting the refusal the
 * withheld operation is owed, so the door refuses to start, as it does when
 * two served tools share a name.
 */
function withheldNameClashes(
  withheld: ReadonlyMap<string, AgentOperation>,
  nameMap: NameMap
): string[] {
  return [...withheld].flatMap(([name, operation]) => {
    const served = nameMap.resolve(name);
    return served
      ? [
          `The name "${name}" of "${operation.id}", which this door withholds as it needs the approval page, is also a name of the served tool "${served.name}" ("${served.operation.id}")`,
        ]
      : [];
  });
}

/** The tools that follow a background run, when the door serves both. */
interface JobToolSet {
  readonly status: ServedTool;
  readonly cancel: ServedTool;
}

/** The status and cancel tools among `tools`, or undefined when either is missing. */
function jobToolsOf(tools: readonly ServedTool[]): JobToolSet | undefined {
  const status = tools.find(tool => tool.operation.id === JOB_STATUS_OPERATION);
  const cancel = tools.find(tool => tool.operation.id === JOB_CANCEL_OPERATION);
  return status && cancel ? { status, cancel } : undefined;
}

/**
 * Why `tools` can't be served on `door`, as far as background runs go:
 * - a long tool answers with the tools that follow its run, so a door
 *   serving one must serve both, or its answer would name a tool the app
 *   can't call;
 * - a long tool's result comes whole when its run ends, with no page to
 *   carry, so a long tool may not page.
 */
function jobToolProblems(
  tools: readonly ServedTool[],
  jobTools: JobToolSet | undefined,
  door: Door
): string[] {
  const long = tools.filter(tool => tool.operation.long === true);
  const problems = long
    .filter(tool => tool.paged)
    .map(
      tool =>
        `The long tool "${tool.name}" pages, taking \`${LIMIT_KEY}\` and \`${AFTER_KEY}\`: a long operation's result comes whole when its run ends, so it may not page`
    );
  if (!jobTools && long.length > 0) {
    const names = long.map(tool => `"${tool.name}"`).join(", ");
    problems.push(
      `The long tools ${names} need the operations "${JOB_STATUS_OPERATION}" and "${JOB_CANCEL_OPERATION}" served on the "${door}" door too, to follow their runs`
    );
  }
  return problems;
}

/**
 * The params every Tasks request names its task by, parsed at the boundary
 * with the Zod copy Nextly depends on. Anything else a request carries, an
 * update's responses included, is left out: no Tasks request here reads it.
 */
const TASK_PARAMS = z.object({
  taskId: z.string({ error: "`taskId` must be the task's ID, as text." }),
});

/**
 * Refuses a Tasks request whose own `_meta` envelope doesn't declare the
 * extension, as the extension has a server answer one: Missing Required
 * Client Capability, naming the extension the request would need. An app
 * that didn't declare it follows its long runs through the status and
 * cancel tools instead.
 */
function refuseUndeclared(envelope: unknown, method: string): void {
  if (!declaresTasks(envelope)) {
    throw new MissingRequiredClientCapabilityError(
      { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } },
      `${method} needs the Tasks extension declared on the request.`
    );
  }
}

/**
 * The refusal of a task this caller can't follow: one that doesn't exist and
 * one they may not see get the same answer, as unknown tools do.
 */
function unknownTask(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InvalidParams,
    "Unknown task. Use the `taskId` this server gave when the task started."
  );
}

/**
 * The refusal of a Tasks request whose status or cancel run failed with
 * `error`: a run the engine won't show this caller, or that doesn't exist,
 * is an unknown task; anything else is logged, by its code only.
 */
function taskRefusal(
  error: unknown,
  binding: ToolBinding<unknown>,
  tool: string
): ProtocolError {
  if (
    NextlyError.is(error) &&
    (error.statusCode === 403 || error.statusCode === 404)
  ) {
    return unknownTask();
  }
  logSafely(
    binding.logger,
    "@nextlyhq/plugin-mcp: a run's status or cancel operation failed",
    { tool, ...(NextlyError.is(error) ? { code: error.code } : {}) }
  );
  return new ProtocolError(
    ProtocolErrorCode.InternalError,
    "The task's state couldn't be read. Try again in a moment."
  );
}

/**
 * A failed run's outcome: the tool error its call would have answered had
 * the run failed at once, with the engine's code and words, bounded, in the
 * error answer every refused call gets. The Tasks extension has a run that
 * ran and failed reported this way, as a completed task, and keeps a failed
 * task for a fault of the protocol itself.
 */
function failedRunAnswer(
  binding: ToolBinding<unknown>,
  tool: ServedTool,
  job: OperationJob
): CallToolResult {
  return errorAnswer(
    new NextlyError({
      code: cut(
        job.failure?.code ?? "INTERNAL_ERROR",
        MAX_FAILURE_CODE_CHARACTERS
      ),
      publicMessage: cut(
        job.failure?.message ?? "The background run failed.",
        MAX_FAILURE_MESSAGE_CHARACTERS
      ),
    }),
    {
      requestId: requestIdFor(binding),
      logger: binding.logger,
      tool: tool.name,
    }
  );
}

/**
 * The most characters a failed run's message and code hold in its tool
 * error. The engine's failure can carry anything a run met, and a task's
 * answer passes no answer cap, so each is bounded here.
 */
const MAX_FAILURE_MESSAGE_CHARACTERS = 1_000;
const MAX_FAILURE_CODE_CHARACTERS = 100;

/** `text`, cut to `max` characters with an ellipsis when it is longer. */
function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The answer to a call, by `name`, of an operation that needs the approval
 * page, on a door that withholds them: refused before anything runs, saying
 * where it can be done instead.
 */
function approvalPageAnswer(
  binding: ToolBinding<unknown>,
  name: string
): CallToolResult {
  return errorAnswer(approvalPageRefusal(), {
    requestId: requestIdFor(binding),
    logger: binding.logger,
    tool: name,
    next: APPROVAL_PAGE_NEXT,
  });
}

/**
 * Builds a door's tools from `source`, once: a tool for each operation the
 * adapter's own table curates, which no door can replace, and every other
 * operation marked for agents passed over (`passedOver`). Throws
 * (`INVALID_INPUT`) with every problem found when a curated tool can't be
 * served: a bad name or old name, a schema that can't describe itself.
 */
export function buildToolSet<Caller>(
  source: OperationSource<Caller>,
  options: ToolSetOptions
): ToolSet<Caller> {
  return toolSetWithTable(source, options, TOOL_TABLE);
}

/**
 * {@link buildToolSet} against `table` instead of the adapter's own, for the
 * engine's tests, whose fixture operations have no row there. The engine's
 * entry point doesn't export it, and `__tests__/entry.test.ts` keeps the rest
 * of the plugin importing the engine only through that entry, so a door can't
 * serve a tool the reviewed table doesn't name.
 */
export function toolSetWithTable<Caller>(
  source: OperationSource<Caller>,
  options: ToolSetOptions,
  table: readonly ToolTableRow[]
): ToolSet<Caller> {
  const maxInputElements =
    options.maxInputElements ?? DEFAULT_MAX_INPUT_ELEMENTS;
  const timeLimitMs = options.timeLimitMs ?? TOOL_TIME_LIMIT_MS;
  const { named, withheld, passedOver } = splitWithheld(
    source,
    options.door,
    table
  );

  const names = nameMapOf(named, table);
  const problems = [
    ...names.problems,
    ...withheldNameClashes(withheld, names.map),
  ];
  const tools: ServedTool[] = [];
  for (const { name, operation, row } of named) {
    const tool = servedTool(name, operation, options.door, row);
    if ("problems" in tool) problems.push(...tool.problems);
    else tools.push(tool);
  }
  const jobTools = jobToolsOf(tools);
  problems.push(...jobToolProblems(tools, jobTools, options.door));
  if (problems.length > 0) throw startUpRefusal(problems);
  const nameMap = names.map;
  const byName = new Map(tools.map(tool => [tool.name, tool]));

  /**
   * Runs `tool` for `binding`'s caller and answers, or answers the refusal.
   * `tasks` says whether the call declared the Tasks extension, which a long
   * tool answers with a task. The operation is not started once `wait.ended`
   * has aborted, and `wait.starting` is called as it starts.
   */
  async function call(
    server: Server,
    binding: ToolBinding<Caller>,
    resolved: ResolvedName,
    tool: ServedTool,
    args: unknown,
    tasks: boolean,
    requestId: string,
    wait: { readonly ended: AbortSignal; starting(): void }
  ): Promise<CallToolResult> {
    const refuse = (
      error: unknown,
      extra: {
        readonly next?: string;
        readonly suggestions?: readonly string[];
      } = {}
    ): CallToolResult =>
      errorAnswer(error, {
        requestId,
        logger: binding.logger,
        tool: tool.name,
        ...extra,
      });
    let prepared: PreparedCall;
    let outcome: OperationOutcome;
    try {
      const checked = await prepareCall(tool, args, maxInputElements);
      if (isRefused(checked)) {
        return refuse(checked.refused, {
          ...(checked.suggestions ? { suggestions: checked.suggestions } : {}),
        });
      }
      prepared = checked;
      // The wait ended while the input was checked: nothing runs.
      if (wait.ended.aborted) return UNHEARD;
      wait.starting();
      outcome = await source.run(
        tool.operation,
        prepared.input,
        binding.caller
      );
    } catch (error) {
      return refuse(error);
    }
    // From here the operation has run: a tool that changes something, or
    // starts a background run, must not be told to try again whatever goes
    // wrong now, or the change is made twice, or a second run starts.
    const afterRun = afterRunOf(tool);
    if (tool.operation.long === true) {
      try {
        return startedAnswer(
          server,
          {
            binding,
            resolved,
            tool,
            outcome,
            requestId,
            tasks,
            format: prepared.format,
          },
          refuse,
          afterRun
        );
      } catch (error) {
        return refuse(error, afterRun);
      }
    }
    try {
      return await answerFor(
        server,
        { binding, resolved, tool, prepared, outcome, requestId },
        refuse,
        afterRun
      );
    } catch (error) {
      return refuse(error, afterRun);
    }
  }

  /**
   * {@link call} within the time limit, and only until the app cancels it. A
   * cancelled call has no answer: the protocol library sends none for it,
   * whatever this gives back.
   */
  async function callInTime(
    server: Server,
    binding: ToolBinding<Caller>,
    resolved: ResolvedName,
    tool: ServedTool,
    args: unknown,
    tasks: boolean,
    cancelled: AbortSignal
  ): Promise<CallToolResult> {
    const requestId = requestIdFor(binding);
    let started = false;
    const starting = (): void => {
      started = true;
    };
    const end = await withinLimit(
      ended =>
        call(server, binding, resolved, tool, args, tasks, requestId, {
          ended,
          starting,
        }),
      timeLimitMs,
      cancelled
    );
    if (end.kind === "answered") return end.answer;
    if (end.kind === "cancelled") return UNHEARD;
    return errorAnswer(tookTooLong(timeLimitMs), {
      requestId,
      logger: binding.logger,
      tool: tool.name,
      next: tookTooLongNext(tool, started),
    });
  }

  /**
   * The answer for an operation that has run: its result checked against its
   * own schema, put in the asked format, measured against the cap, and sent.
   * Every refusal here carries `afterRun`, so a tool that changed something is
   * never told to try again.
   */
  async function answerFor(
    server: Server,
    run: {
      readonly binding: ToolBinding<Caller>;
      readonly resolved: ResolvedName;
      readonly tool: ServedTool;
      readonly prepared: PreparedCall;
      readonly outcome: OperationOutcome;
      readonly requestId: string;
    },
    refuse: (
      error: unknown,
      extra?: { readonly next?: string }
    ) => CallToolResult,
    afterRun: { readonly next?: string }
  ): Promise<CallToolResult> {
    const { binding, resolved, tool, prepared, outcome, requestId } = run;
    const valid = await validResult(tool, outcome, binding.logger, requestId);
    if (!valid) return refuse(NextlyError.internal(), afterRun);
    const { data, format } = await answerData(
      tool,
      valid.result,
      outcome.page,
      prepared
    );
    const context = answerContext(tool, format, binding.adminOrigin, resolved);
    const text = answerText(data, context);
    return sentAnswer(
      server,
      tool,
      {
        // Written out and as data, the same values stand in it twice: one too
        // long for that is sent as data alone, so that it is sent at all.
        text:
          text.length > MAX_ANSWER_CHARACTERS
            ? answerText(data, { ...context, dataAlone: true })
            : text,
        data,
      },
      refuse
    );
  }

  /**
   * The answer for a long tool's call, once its run has started: a task for
   * an app that declared the Tasks extension on the call; for any other, the
   * run as far as the engine reported it, and the tools that follow it.
   */
  function startedAnswer(
    server: Server,
    run: {
      readonly binding: ToolBinding<Caller>;
      readonly resolved: ResolvedName;
      readonly tool: ServedTool;
      readonly outcome: OperationOutcome;
      readonly requestId: string;
      readonly tasks: boolean;
      /** The format the call asked its answer in, which the task's ID keeps for the finished result. */
      readonly format: AnswerFormat;
    },
    refuse: (
      error: unknown,
      extra?: { readonly next?: string }
    ) => CallToolResult,
    afterRun: { readonly next?: string }
  ): CallToolResult {
    const { binding, resolved, tool, outcome, requestId, tasks, format } = run;
    const job = outcome.job;
    // Both are checked at start-up and by the engine; a run without them, or
    // one another operation started, is a defect, answered as one rather
    // than sent on.
    if (!isJob(job) || job.operation !== tool.operation.id || !jobTools) {
      logSafely(
        binding.logger,
        "@nextlyhq/plugin-mcp: a long operation answered without its run",
        { requestId, tool: tool.name, operation: tool.operation.id }
      );
      return refuse(NextlyError.internal(), afterRun);
    }
    if (tasks) {
      return {
        // The protocol library adds an empty `content` to every tool
        // answer; stated here, so the task is the same object either way.
        content: [],
        resultType: "task",
        ...taskStateOf(taskIdFor(tool.name, format, job.id), job),
      };
    }
    const names: JobTools = {
      status: jobTools.status.name,
      cancel: jobTools.cancel.name,
    };
    const data = jobAnswerData(job, names);
    const text = answerText(data, {
      ...answerContext(tool, "detailed", binding.adminOrigin, resolved),
      lead: jobAnswerLines(job, names, code),
    });
    return sentAnswer(server, tool, { text, data }, refuse);
  }

  /**
   * The answer the call of `tool` would have given had its run finished at
   * once: the run's result, checked against the operation's own schema and
   * written in the format the call asked for, which the task's ID kept. A
   * run that answered no valid result is refused as a defect, never sent on.
   */
  async function finishedAnswer(
    server: Server,
    binding: ToolBinding<Caller>,
    tool: ServedTool,
    job: OperationJob,
    format: AnswerFormat
  ): Promise<CallToolResult> {
    const requestId = requestIdFor(binding);
    const refuse = (
      error: unknown,
      extra: { readonly next?: string } = {}
    ): CallToolResult =>
      errorAnswer(error, {
        requestId,
        logger: binding.logger,
        tool: tool.name,
        ...extra,
      });
    // The run has ended: never told to call the tool again, which would
    // start another.
    const afterRun = afterRunOf(tool);
    try {
      return await answerFor(
        server,
        {
          binding,
          resolved: { operation: tool.operation, name: tool.name },
          tool,
          prepared: { input: undefined, query: {}, format },
          outcome: { result: job.result },
          requestId,
        },
        refuse,
        afterRun
      );
    } catch (error) {
      return refuse(error, afterRun);
    }
  }

  /**
   * Answers the Tasks extension's requests for `binding`'s caller. Each runs
   * the status or cancel operation through the engine as that caller, and
   * only for a caller who may use that operation (`allowed`), so who may
   * read or stop a run is decided where every other permission is, not by
   * whether the caller may still start one. Nothing is kept here: the task's
   * ID names the tool, the format and the run.
   */
  function serveTasks(
    server: Server,
    binding: ToolBinding<Caller>,
    allowed: (operation: AgentOperation) => boolean,
    jobs: JobToolSet
  ): void {
    /** The long tool, format and run `taskId` names, or the refusal of one that names none this door serves. */
    const followed = (
      taskId: string
    ): {
      readonly tool: ServedTool;
      readonly jobId: string;
      readonly format: AnswerFormat;
    } => {
      const parts = taskIdParts(taskId);
      // Through the name map, so a task started under a tool's old name is
      // still followed after the tool is renamed.
      const resolved = parts ? nameMap.resolve(parts.tool) : undefined;
      const tool = resolved ? byName.get(resolved.name) : undefined;
      if (!parts || !tool || tool.operation.long !== true) {
        throw unknownTask();
      }
      return { tool, jobId: parts.jobId, format: parts.format };
    };

    /** Runs `jobTool`'s operation on the run `jobId` as the caller, and gives back the run as it reports it. */
    const runJob = async (
      jobTool: ServedTool,
      jobId: string
    ): Promise<OperationJob> => {
      // A caller who may not use the status or cancel operation can't follow
      // a run through it, and hears what any unknown task gets.
      if (!allowed(jobTool.operation)) throw unknownTask();
      const checked = await jobTool.operation.input["~standard"].validate({
        id: jobId,
      });
      if (checked.issues) throw unknownTask();
      let outcome: OperationOutcome;
      try {
        outcome = await source.run(
          jobTool.operation,
          checked.value,
          binding.caller
        );
      } catch (error) {
        throw taskRefusal(error, binding, jobTool.name);
      }
      if (!isJob(outcome.job) || outcome.job.id !== jobId) {
        logSafely(
          binding.logger,
          "@nextlyhq/plugin-mcp: a run's status or cancel operation answered without the run",
          { tool: jobTool.name, operation: jobTool.operation.id }
        );
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          "The task's state couldn't be read. Try again in a moment."
        );
      }
      return outcome.job;
    };

    /**
     * The run `taskId` names, read through the status operation, when that
     * run is the one the task's tool started: one another tool started is
     * an unknown task under this ID.
     */
    const followedRun = async (
      taskId: string
    ): Promise<{
      readonly tool: ServedTool;
      readonly job: OperationJob;
      readonly format: AnswerFormat;
    }> => {
      const { tool, jobId, format } = followed(taskId);
      const job = await runJob(jobs.status, jobId);
      if (job.operation !== tool.operation.id) throw unknownTask();
      return { tool, job, format };
    };

    server.setRequestHandler(
      "tasks/get",
      { params: TASK_PARAMS },
      async (params, context) => {
        refuseUndeclared(context.mcpReq.envelope, "tasks/get");
        const { tool, job, format } = await followedRun(params.taskId);
        const state = taskStateOf(params.taskId, job);
        if (state.status === "completed") {
          return {
            resultType: "complete",
            ...state,
            // The answer the call would have given, as the protocol revision
            // that has tasks writes a tool's answer: marked complete. The
            // protocol library marks only the outermost result it sends.
            result: {
              resultType: "complete",
              ...(job.state === "failed"
                ? failedRunAnswer(binding, tool, job)
                : await finishedAnswer(server, binding, tool, job, format)),
            },
          };
        }
        return { resultType: "complete", ...state };
      }
    );
    server.setRequestHandler(
      "tasks/cancel",
      { params: TASK_PARAMS },
      async (params, context) => {
        refuseUndeclared(context.mcpReq.envelope, "tasks/cancel");
        // Which run the task follows is checked before anything is stopped.
        const { job } = await followedRun(params.taskId);
        await runJob(jobs.cancel, job.id);
        return { resultType: "complete" };
      }
    );
    // No long tool asks the app for input, so no task ever has any
    // outstanding: an update is acknowledged and its responses ignored, as
    // the extension has a server do with responses it didn't ask for.
    server.setRequestHandler(
      "tasks/update",
      { params: TASK_PARAMS },
      (params, context) => {
        refuseUndeclared(context.mcpReq.envelope, "tasks/update");
        followed(params.taskId);
        if (!allowed(jobs.status.operation)) throw unknownTask();
        return { resultType: "complete" };
      }
    );
  }

  return Object.freeze({
    door: options.door,
    tools: Object.freeze(tools),
    passedOver: Object.freeze(passedOver),
    serve(server: Server, binding: ToolBinding<Caller>): void {
      const allowed = (operation: AgentOperation): boolean =>
        binding.allows?.(operation) ?? true;
      // A long tool answers with the tools that follow its run, so it is
      // shown only to a caller who may use both.
      const followsRuns =
        jobTools !== undefined &&
        allowed(jobTools.status.operation) &&
        allowed(jobTools.cancel.operation);
      // Filtered once for this request: the definitions themselves are the
      // ones built at start-up.
      const visible = tools.filter(
        tool =>
          allowed(tool.operation) &&
          (tool.operation.long !== true || followsRuns)
      );
      const visibleNames = new Set(visible.map(tool => tool.name));
      // Whether this door serves a long tool at all, to anyone: a task one
      // started is followed by whoever may use the status and cancel tools,
      // even after losing the right to start another.
      const servesLong = tools.some(tool => tool.operation.long === true);
      server.registerCapabilities({
        tools: { listChanged: false },
        // Only where a long tool is served, to a caller who may follow its
        // runs: no other tool answers with a task.
        ...(servesLong && followsRuns
          ? { extensions: { [TASKS_EXTENSION]: {} } }
          : {}),
      });
      server.setRequestHandler("tools/list", () => ({
        tools: visible.map(tool => tool.definition),
      }));
      server.setRequestHandler("tools/call", async (request, context) => {
        const resolved = nameMap.resolve(request.params.name);
        const tool = resolved ? byName.get(resolved.name) : undefined;
        if (!resolved || !tool || !visibleNames.has(tool.name)) {
          // An operation this door withholds, called by a caller who may use
          // it: refused with where to do it instead, before anything runs.
          const held = withheld.get(request.params.name);
          if (held && allowed(held)) {
            return approvalPageAnswer(binding, request.params.name);
          }
          // One answer for a tool that doesn't exist and one this caller may
          // not use, so a refusal tells nobody what else the door serves.
          const close = nearestNames(request.params.name, [...visibleNames]);
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            close.length > 0
              ? `Unknown tool. Close names you may use: ${close.join(", ")}. Call tools/list for every tool you may use.`
              : "Unknown tool. Call tools/list for every tool you may use."
          );
        }
        return callInTime(
          server,
          binding,
          resolved,
          tool,
          request.params.arguments,
          declaresTasks(context.mcpReq.envelope),
          context.mcpReq.signal
        );
      });
      if (servesLong && jobTools) {
        serveTasks(server, binding, allowed, jobTools);
      }
    },
  });
}
