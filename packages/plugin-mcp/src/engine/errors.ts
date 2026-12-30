/**
 * How a refusal or a failure becomes a tool's answer.
 *
 * Every refusal is a tool error (`isError: true`), never a protocol error, so
 * the agent reads it and can act on it. Its text names core's error code,
 * says in one or two plain sentences what to do next, and carries the request
 * ID; its structured content carries the same, beside core's public JSON for
 * the error. The text is built only from constants and from names the caller
 * may use: a `NextlyError`'s public message stays in the structured content,
 * since some quote stored values, and stored text is never written into the
 * answer's own words. What it shows of stored text comes after the sentence
 * that says it is data: where the folders of a shared name are, and what is
 * wrong with each value sent. The rest of the text is bounded by its parts:
 * constants, and a few names and details, each cut.
 *
 * Anything that is not a `NextlyError` is answered as core's internal error,
 * and logged by its kind and call frames only: a driver's or a network
 * error's message can quote a connection string or a token, and a stack's
 * first line repeats that message.
 *
 * @module errors
 * @experimental
 */
import { randomUUID } from "node:crypto";

import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  NextlyError,
  type NextlyErrorCode,
  type NextlyErrorResponseJSON,
} from "nextly/errors";

import {
  escapeInline,
  MAX_ANSWER_CHARACTERS,
  oneLine,
  VALUES_ARE_DATA_LINE,
} from "./answers";

/** Where a tool's unexpected failures are written. */
export interface ToolLogger {
  error(message: string, context: Record<string, unknown>): void;
}

/**
 * Writes one line to `logger`, never throwing. A door's logger is outside the
 * adapter's control, and one that throws mid-answer would otherwise reach the
 * protocol library, which answers with the thrown message: that message would
 * go to the agent, and a tool that changed something would lose its advice not
 * to run again. A logger declared `async` returns a promise whatever its type
 * says, and one that rejects unhandled can end the process before the answer
 * goes out, so a rejection is caught too. Every log call in the adapter goes
 * through here, so none can change what the agent is answered.
 */
export function logSafely(
  logger: ToolLogger,
  message: string,
  context: Record<string, unknown>
): void {
  try {
    const returned: unknown = logger.error(message, context);
    if (isThenable(returned)) returned.then(undefined, ignore);
  } catch {
    // Nothing to do: the answer goes out either way.
  }
}

/** Whether `value` is a promise, or anything else with a `then` to call. */
function isThenable(
  value: unknown
): value is { then(fulfilled: undefined, rejected: () => void): unknown } {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** Takes a logger's failure and does nothing with it: the answer goes out either way. */
function ignore(): void {}

/** What to do next, for the codes whose advice is more exact than their status's. */
const NEXT_BY_CODE: Readonly<Partial<Record<NextlyErrorCode, string>>> = {
  STALE_VERSION:
    "The version you sent is not the one the item has now. Read it again, in the language of your change, and make the change against what you read.",
  VERSION_REQUIRED:
    "This change must say which version of the item it changes. Read the item and send its version back with the change.",
  RATE_LIMITED:
    "Too many requests in a short time. Wait (for `error.data.retryAfterSeconds`, where given), then call again.",
  PAYLOAD_TOO_LARGE:
    "The call or its answer is too large. Send less in one call, or ask for less: fewer fields, a smaller page or a filter.",
  NOT_FOUND:
    "Nothing by that name or ID exists, or this connection may not see it. Check the name or ID, looking it up with a list or find tool first.",
  AUTH_REQUIRED:
    "This call needs a signed-in person. Ask the person to connect this app again, then call again.",
  TOKEN_EXPIRED:
    "The sign-in this connection uses has expired. Ask the person to connect this app again, then call again.",
};

/** What to do next where a save of a draft was refused, by why (`error.data.draftRefusal`). */
const NEXT_BY_DRAFT_REFUSAL: Readonly<Record<string, string>> = {
  "open-in-admin":
    "Somebody has it open in the admin, so nothing was saved. Don't call again at once: tell the person, and try again when it is closed there.",
  "would-go-live":
    "This tool saves drafts only, and this change would be live at once, so nothing was saved. Don't call again: tell the person, who can make the change in the admin or have drafts turned on there.",
  "not-allowed":
    "The person this connection acts for may not save this, so nothing was saved. Don't call again: tell them.",
};

/** What to do next where a text would be written over that couldn't be had back. */
const NEXT_ON_TEXT_NOT_KEPT =
  "Nothing was saved, since a text would be written over that couldn't be had back. Change parts of it with `richText` and `edits` that leave most of it as it is. What replaces it, clears it, or takes out a row or a group that holds it, can't be done here: tell the person, who can do it in the admin.";

/** What to do next after a refused save, where its data says more than its code does. */
function nextForRefusedSave(data: unknown): string | undefined {
  const why = fieldOf(data, "draftRefusal");
  if (typeof why === "string" && Object.hasOwn(NEXT_BY_DRAFT_REFUSAL, why)) {
    return NEXT_BY_DRAFT_REFUSAL[why];
  }
  const errors = fieldOf(data, "errors");
  return Array.isArray(errors) &&
    errors.some(each => fieldOf(each, "code") === "TEXT_NOT_KEPT")
    ? NEXT_ON_TEXT_NOT_KEPT
    : undefined;
}

/** What to do next for each status, when the code has no advice of its own. */
const NEXT_BY_STATUS: Readonly<Record<number, string>> = {
  400: "Check the input against the tool's input schema, fix what `error.message` and `error.data` name, and call again.",
  401: "This connection is not signed in. Ask the person to connect this app again, then call again.",
  403: "The person this connection acts for may not do this. Do something the connection allows, or ask a site owner for the access.",
  404: NEXT_BY_CODE.NOT_FOUND ?? "",
  405: "This action isn't available on this item. Use a tool meant for it.",
  409: "The item changed, is busy, or clashes with another. Read it again, then retry with what you read.",
  410: "That has expired or was already used. Call the tool that issued it again to get a new one.",
  413: NEXT_BY_CODE.PAYLOAD_TOO_LARGE ?? "",
  415: "That kind of file or content isn't accepted here. Send one the tool's description allows.",
  416: "The range asked for is outside the item. Ask for a range inside it.",
  422: "The call breaks one of the site's rules. Change the input so it meets the rule `error.data` names, then call again.",
  428: NEXT_BY_CODE.VERSION_REQUIRED ?? "",
  429: NEXT_BY_CODE.RATE_LIMITED ?? "",
};

/** What to do next when the site failed, whatever its status. */
const NEXT_ON_FAILURE =
  "The site couldn't finish this. Try again in a moment; if it keeps failing, give the site owner the request ID.";

/** What to do next for a status nothing more exact covers. */
const NEXT_OTHERWISE =
  "The call was refused. Read `error.code` and `error.data`, change the call, and try again.";

/** What to do next after an error with `code` and HTTP `status`. */
export function nextStepFor(code: string, status: number): string {
  const byCode = (NEXT_BY_CODE as Readonly<Record<string, string | undefined>>)[
    code
  ];
  if (byCode !== undefined) return byCode;
  return (
    NEXT_BY_STATUS[status] ?? (status >= 500 ? NEXT_ON_FAILURE : NEXT_OTHERWISE)
  );
}

/** The number of single-letter insertions, deletions and changes that turn `a` into `b`. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(
        Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, change)
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** The most suggestions one refusal names. */
const MAX_SUGGESTIONS = 3;

/**
 * The names in `choices` closest to `name`, at most three, nearest first:
 * those within a few edits (more for a longer name), or that contain it or
 * are contained in it, ignoring case.
 */
export function nearestNames(
  name: string,
  choices: readonly string[]
): string[] {
  const wanted = name.toLowerCase();
  const reach = Math.max(2, Math.floor(wanted.length / 3));
  // A choice longer than any real name is never suggested.
  return [...new Set(choices)]
    .filter(choice => choice.length <= MAX_NAME_CHARACTERS)
    .map(choice => {
      const lower = choice.toLowerCase();
      const contains =
        wanted.length > 2 && (lower.includes(wanted) || wanted.includes(lower));
      // Edit distance is at least the difference in length, so a choice that
      // differs by more than the reach is out without measuring it: a very
      // long name costs no more than its length.
      const tooFar = Math.abs(lower.length - wanted.length) > reach;
      const distance = contains
        ? 0.5
        : tooFar
          ? Infinity
          : editDistance(wanted, lower);
      return { choice, distance };
    })
    .filter(({ choice, distance }) => choice !== name && distance <= reach)
    .sort((a, b) => a.distance - b.distance || (a.choice < b.choice ? -1 : 1))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ choice }) => choice);
}

/** The kinds of thing an unknown-name refusal may name, each worded in the answer. */
const UNKNOWN_NAME_KINDS: readonly ["field", "collection", "single", "block"] =
  ["field", "collection", "single", "block"] as const;

export type UnknownNameKind = (typeof UNKNOWN_NAME_KINDS)[number];

/**
 * The shape an operation's refusal takes in `error.data` to name something
 * that doesn't exist, so the answer can suggest names: what kind of thing it
 * is, the name asked for, and the names the caller may use instead. The
 * operation fills `choices` only with names the caller may read, so a
 * suggestion never reveals one they can't.
 */
export interface UnknownNameData {
  readonly unknown: {
    readonly kind: UnknownNameKind;
    readonly name: string;
    readonly choices: readonly string[];
  };
}

function isUnknownNameKind(value: unknown): value is UnknownNameKind {
  return (UNKNOWN_NAME_KINDS as readonly unknown[]).includes(value);
}

/** The `key` field of `value` when it is an object, else `undefined`. */
function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;
}

function unknownNameOf(data: unknown): UnknownNameData["unknown"] | undefined {
  const unknown = fieldOf(data, "unknown");
  const kind = fieldOf(unknown, "kind");
  const name = fieldOf(unknown, "name");
  const choices = fieldOf(unknown, "choices");
  // A kind the answer has no words for is read as no unknown name at all.
  if (
    !isUnknownNameKind(kind) ||
    typeof name !== "string" ||
    !Array.isArray(choices)
  ) {
    return undefined;
  }
  const names = choices.filter(
    (choice): choice is string => typeof choice === "string"
  );
  return { kind, name, choices: names };
}

/**
 * The folders of a shared name (`error.data.sharedName`): how many have it,
 * and a line for each one the refusal names, its ID and where it is, on one
 * line with its markup escaped. Undefined for a refusal that names none, and
 * for a kind the answer has no words for.
 */
function sharedNameOf(
  data: unknown
): { readonly all: number; readonly lines: readonly string[] } | undefined {
  const shared = fieldOf(data, "sharedName");
  const choices = fieldOf(shared, "choices");
  if (fieldOf(shared, "kind") !== "folder" || !Array.isArray(choices)) {
    return undefined;
  }
  const lines = choices.flatMap((choice: unknown) => {
    const id = fieldOf(choice, "id");
    const path = fieldOf(choice, "path");
    return typeof id === "string" && typeof path === "string"
      ? [`- ID ${code(id)}, at ${escapeInline(path)}`]
      : [];
  });
  if (lines.length === 0) return undefined;
  // The refusal can name fewer than have the name.
  const count = fieldOf(shared, "count");
  const all = Number.isSafeInteger(count) ? Number(count) : 0;
  return { all: Math.max(all, lines.length), lines };
}

/**
 * What a name that several folders have adds to the answer, in at most `room`
 * characters. The paths hold names that people typed, so they come after the
 * sentence that says so.
 *
 * Escaping can double a path, so the lines are measured as they are written:
 * one that doesn't fit is left out, and the answer says how many are and
 * where else a folder's ID stands.
 */
function sharedNameLines(data: unknown, room: number): string[] {
  const shared = sharedNameOf(data);
  if (shared === undefined) return [];
  const { all, lines } = shared;
  const says =
    "Several folders have the name you gave. Send the ID of the one you mean in its place.";
  const leftOut = (left: number) =>
    `Left out here: ${left} of the ${all} folders with this name. An item in the one you mean gives its ID as \`folderId\`.`;
  // Each line takes its break as well, and the words around them are counted
  // whole, the blank lines between them too.
  let space =
    room -
    ["", says, "", VALUES_ARE_DATA_LINE, "", "", leftOut(all), ""].join("\n")
      .length;
  const shown = lines.filter(line => {
    const fits = line.length + 1 <= space;
    if (fits) space -= line.length + 1;
    return fits;
  });
  return [
    "",
    says,
    ...(shown.length === 0 ? [] : ["", VALUES_ARE_DATA_LINE, "", ...shown]),
    ...(shown.length === all ? [] : ["", leftOut(all - shown.length)]),
  ];
}

/** The most of a refusal's details its text holds; the data holds them all. */
const MAX_DETAILS = 20;
const MAX_DETAIL_CHARACTERS = 300;

/** A detail on one line, its markup escaped, cut to {@link MAX_DETAIL_CHARACTERS}. */
const detail = (text: string): string =>
  escapeInline(
    text.length > MAX_DETAIL_CHARACTERS
      ? `${text.slice(0, MAX_DETAIL_CHARACTERS)}…`
      : text
  );

/**
 * What a refusal says is wrong with each value that was sent (`error.data.errors`), and what it
 * says of an entry that somebody has open or changed. Those words can quote what is stored, a
 * choice's name or what the call sent, so they come after the sentence that says so.
 */
function detailLines({
  code: refusedAs,
  message,
  data,
}: NextlyErrorResponseJSON): string[] {
  const errors = fieldOf(data, "errors");
  const problems = (Array.isArray(errors) ? errors : []).flatMap(
    (each: unknown) => {
      const [path, said, needs] = ["path", "message", "needs"].map(key =>
        fieldOf(each, key)
      );
      if (typeof path !== "string" || typeof said !== "string") return [];
      const at = path === "" ? "" : `${code(path)}: `;
      const wanted =
        typeof needs === "string" ? ` Needs: ${detail(needs)}` : "";
      return [`- ${at}${detail(said)}${wanted}`];
    }
  );
  const more = problems.length - MAX_DETAILS;
  const lines = [
    ...(typeof fieldOf(data, "draftRefusal") === "string" ||
    refusedAs === "STALE_VERSION"
      ? [`- ${detail(message)}`]
      : []),
    ...problems.slice(0, MAX_DETAILS),
    ...(more > 0 ? [`- and ${more} more, in the data`] : []),
  ];
  return lines.length === 0
    ? []
    : ["", "What was refused:", "", VALUES_ARE_DATA_LINE, "", ...lines];
}

/** The longest name an answer repeats; longer ones are cut, marked with "…". */
const MAX_NAME_CHARACTERS = 200;

/**
 * A name as inline code, on one line and with backticks it holds made
 * harmless, cut to {@link MAX_NAME_CHARACTERS}: a caller can send a name of any
 * length, and the answer's text repeats it.
 */
export function code(name: string): string {
  const shown =
    name.length > MAX_NAME_CHARACTERS
      ? `${name.slice(0, MAX_NAME_CHARACTERS)}…`
      : name;
  return `\`${oneLine(shown).replace(/`/g, "'")}\``;
}

/** What the error answer carries in structured content. */
export interface ErrorAnswerData {
  readonly error: NextlyErrorResponseJSON & {
    readonly next: string;
    readonly suggestions?: readonly string[];
    /** Set, in place of `data`, when the details were too long to send. */
    readonly detailsLeftOut?: string;
  };
}

/** What a caller of {@link errorAnswer} adds to the error itself. */
export interface ErrorAnswerOptions {
  readonly requestId: string;
  readonly logger: ToolLogger;
  /** The tool that failed, for the log. */
  readonly tool: string;
  /** Advice that replaces the code's own, for a refusal the adapter made. */
  readonly next?: string;
  /** Names to suggest when the refusal names nothing itself. */
  readonly suggestions?: readonly string[];
}

/** A line of a stack that names a call frame (`    at …`). */
const FRAME_LINE = /^\s+at\s/;

/**
 * Where `error` was thrown: its stack's call frames, without the message line
 * V8 puts first, which can quote a secret.
 */
function framesOf(error: Error): string[] {
  const frames: string[] = [];
  for (const line of (error.stack ?? "").split("\n")) {
    if (FRAME_LINE.test(line)) frames.push(line.trim());
  }
  return frames;
}

/**
 * Logs a server-side `NextlyError` under the answer's request ID, so the ID the
 * answer gives the site owner matches a log entry: the door's route never sees
 * an error the adapter has answered. Only what finds the failure: its code, the
 * reason core's log context names (a string, or nothing), the tool and the
 * request ID. Never its log message, the rest of its log context or its cause,
 * which can hold a value from the call or the database: the stdio server's log
 * is its standard error, which a coding tool saves to log files of its own.
 * Refusals below 500 are expected answers and stay quiet, as they do at core's
 * boundary. Reading the reason is guarded as well as writing the line, since a
 * log context can hold anything.
 */
function logServerFailure(
  error: NextlyError,
  options: ErrorAnswerOptions
): void {
  let reason: unknown;
  try {
    reason = error.logContext?.reason;
  } catch {
    reason = undefined;
  }
  logSafely(
    options.logger,
    "@nextlyhq/plugin-mcp: a tool failed on the server",
    {
      tool: options.tool,
      code: error.code,
      ...(typeof reason === "string" ? { reason } : {}),
      requestId: options.requestId,
    }
  );
}

/**
 * `error` as a `NextlyError`: itself (logged when it is a server failure), or
 * core's internal error for anything else, which is logged by its kind and
 * call frames, never its message.
 */
function refusalFor(error: unknown, options: ErrorAnswerOptions): NextlyError {
  if (NextlyError.is(error)) {
    if (error.statusCode >= 500) logServerFailure(error, options);
    return error;
  }
  logSafely(options.logger, "@nextlyhq/plugin-mcp: a tool failed", {
    requestId: options.requestId,
    tool: options.tool,
    error: failureOf(error),
  });
  return NextlyError.internal();
}

/**
 * What the log says about a thrown value that is not a `NextlyError`: an
 * error's name and call frames, or the value's type. An error's `name` and
 * `stack` can be getters that throw themselves, so reading them is guarded
 * too: answering a failure must not fail.
 */
function failureOf(error: unknown): Record<string, unknown> {
  try {
    return error instanceof Error
      ? { name: String(error.name), frames: framesOf(error) }
      : { type: typeof error };
  } catch {
    return { type: typeof error };
  }
}

/** The answer's line about close names, or none when it has none to name. */
function suggestionLine(
  unknown: UnknownNameData["unknown"] | undefined,
  suggestions: readonly string[]
): string | undefined {
  const close = suggestions.map(code).join(", ");
  if (!unknown)
    return suggestions.length > 0
      ? `Close names you may use: ${close}.`
      : undefined;
  const missing = `No ${unknown.kind} is called ${code(unknown.name)}`;
  return suggestions.length > 0
    ? `${missing}. Close names you may use: ${close}.`
    : `${missing}, and none you may use is close to it.`;
}

/**
 * `data` as JSON carries it, when that fits the answer cap: a copy through
 * JSON, so the answer holds exactly what the wire would (a function or a
 * symbol in a refusal's details is dropped here rather than later). Data with
 * no JSON (a BigInt or a cycle) can't be sent either: `undefined`, as for data
 * too long to send.
 */
function sendable(data: ErrorAnswerData): ErrorAnswerData | undefined {
  try {
    const text = JSON.stringify(data);
    return text.length <= MAX_ANSWER_CHARACTERS
      ? (JSON.parse(text) as ErrorAnswerData)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `data` as the answer sends it, never over the answer cap: whole when it
 * fits; otherwise without the refusal's details (`data`), which then say so;
 * and if even that is too long (a public message, a code or a suggestion of
 * that size), as the code, the next step and the request ID alone, with
 * constant words in place of the rest. A refusal is never a way to send more
 * than an answer may.
 */
function withinCap(data: ErrorAnswerData): ErrorAnswerData {
  const whole = sendable(data);
  if (whole) return whole;
  const { data: _details, ...rest } = data.error;
  const withoutDetails = sendable({
    error: { ...rest, detailsLeftOut: DETAILS_LEFT_OUT },
  });
  if (withoutDetails) return withoutDetails;
  return {
    error: {
      code: rest.code.slice(0, MAX_CODE_CHARACTERS),
      message: "The refusal was too long to send.",
      requestId: rest.requestId,
      next: rest.next,
      detailsLeftOut: DETAILS_LEFT_OUT,
    },
  };
}

/** What a refusal says when its details were left out for length. */
const DETAILS_LEFT_OUT = `The details of this refusal were left out: they were longer than ${MAX_ANSWER_CHARACTERS} characters, or not data an answer can carry. Fix the first problems you can find and call again, or send less in one call.`;

/** The longest error code an answer repeats. Core's are under 50 characters. */
const MAX_CODE_CHARACTERS = 100;

/** The tool error answering `error`. */
export function errorAnswer(
  error: unknown,
  options: ErrorAnswerOptions
): CallToolResult {
  const { requestId } = options;
  const refusal = refusalFor(error, options);
  const json = refusal.toResponseJSON(requestId);
  const next =
    options.next ??
    nextForRefusedSave(json.data) ??
    nextStepFor(json.code, refusal.statusCode);
  const unknown = unknownNameOf(json.data);
  const suggestions = unknown
    ? nearestNames(unknown.name, unknown.choices)
    : [...(options.suggestions ?? [])];
  const close = suggestionLine(unknown, suggestions);
  const data = withinCap({
    error: {
      ...json,
      next,
      ...(suggestions.length > 0 ? { suggestions } : {}),
    },
  });
  const before = [
    `**Refused: ${code(json.code)}**`,
    "",
    next,
    ...(close === undefined ? [] : ["", close]),
  ];
  // Left out where the details were too long to send, as the data is.
  const details = "data" in data.error ? detailLines(json) : [];
  const after = [
    "",
    `Request ID: ${code(requestId)}. \`structuredContent.error\` has the same, with the details as data.`,
  ];
  // What the rest leaves of the cap, and nothing where the details were too
  // long to send as data: the text then lists none of them either.
  const room =
    "data" in data.error
      ? MAX_ANSWER_CHARACTERS -
        [...before, ...details, ...after].join("\n").length
      : 0;
  const lines = [
    ...before,
    ...sharedNameLines(json.data, room),
    ...details,
    ...after,
  ];
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { ...data },
    isError: true,
  };
}

/** A fresh request ID, for a door that has none of its own. */
export function newRequestId(): string {
  return randomUUID();
}
