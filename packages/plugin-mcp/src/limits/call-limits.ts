/**
 * How many calls the site's endpoint takes from one credential: 300 reads and
 * 300 changes a minute, counted apart, built in. And how many requests from one
 * signed-in person, whatever they ask: 1,200 `POST`s a minute.
 *
 * - **What counts** is a tool call. Discovery, the opening request and listing
 *   tools count as nothing, so finding out what a server offers never uses up
 *   what may be asked of it. Each call of a request that holds several counts.
 * - **Every `POST`** counts as well, once and whatever becomes of it, one
 *   addressed somewhere else included, for a person signed in without a key and
 *   for an AI app: core takes nothing from their REST budget for it, and
 *   connecting, listing and refused calls would otherwise be without end. High
 *   enough that no agent at work meets it. An API key's own limit counts each of
 *   its requests already. A `GET` or `DELETE`, which the endpoint answers with
 *   `405`, stays under the site's REST limit.
 * - **Who is counted** is whoever core authenticated: an API key by its own id,
 *   an AI app by its connection, which stays the same as its tokens are
 *   renewed, and anyone else by the person. Never anything the client says of itself, such
 *   as its name, or the address it calls from, since it could change either and
 *   begin again.
 * - **Where** is the site's selected limit store, through `ctx.limits`, so
 *   servers that share a store count one budget.
 * - **When the store can't answer**, the calls are refused rather than run
 *   uncounted, as the site's command door refuses them. What runs nothing is
 *   still served, as the REST limit serves while its store is away.
 *
 * Counted before the protocol layer sees the request, for two reasons. A
 * refused call is then never begun; and the answer's headers, which carry
 * `Retry-After`, are sent by that layer before a tool has run.
 *
 * A request's calls are let in together or not at all: its reads and its
 * changes are taken in one step, all of them or none, so a refused request
 * costs its caller nothing and any request costs the store one write. Once let
 * in, each call runs, and may fail, on its own.
 *
 * Only the endpoint counts. `nextly mcp`, the server a coding tool starts on a
 * person's own computer, is reached by nobody else.
 *
 * @module limits/call-limits
 */
import { randomUUID } from "node:crypto";

import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  NextlyError,
  type LimitRule,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

import { CHANGING_TOOLS } from "../tools/changing";

const MINUTE = 60_000;

/** The most calls of one kind a credential may make in a minute. */
const MOST_A_MINUTE = 300;

/**
 * The most calls one request may hold. The protocol library takes as many
 * messages in one request and refuses more itself. Well under a minute's worth,
 * so a request that is refused for want of room always fits after a wait.
 */
const MOST_AT_ONCE = 100;

/** The two kinds of call, by the rule each is counted under. */
const KINDS = {
  "endpoint-reads": "reads",
  "endpoint-changes": "changes",
} as const;

type Rule = keyof typeof KINDS;

const RULES = Object.keys(KINDS) as Rule[];

/**
 * The most `POST`s a signed-in person, or an AI app, may send in a minute,
 * whatever they ask.
 */
export const MOST_REQUESTS_A_MINUTE = 1200;

/** The rule those are counted under. */
const REQUESTS = "endpoint-requests";

/** The most refused calls of one credential recorded one by one in a minute. */
const MOST_REFUSALS_RECORDED = 30;

/**
 * What bounds the records of refused calls, which cost whoever makes them
 * nothing and need no permission:
 *
 * - `calls`: refused calls recorded one by one;
 * - `requests`: requests refused whole, one a minute for each credential and
 *   tool, since such a request takes nothing from what its caller may ask;
 * - `counted`: the one record a minute that says how many more there were.
 */
const REFUSALS = {
  calls: "endpoint-refused-calls",
  requests: "endpoint-refused-requests",
  counted: "endpoint-refusals-counted",
} as const;

const aMinute = (max: number): LimitRule => ({
  type: "window",
  windows: [{ max, perMs: MINUTE }],
});

/** The rules, as `contributes.limits` declares them. */
export const CALL_LIMIT_RULES: Record<
  Rule | typeof REQUESTS | (typeof REFUSALS)[keyof typeof REFUSALS],
  LimitRule
> = {
  "endpoint-reads": aMinute(MOST_A_MINUTE),
  "endpoint-changes": aMinute(MOST_A_MINUTE),
  [REQUESTS]: aMinute(MOST_REQUESTS_A_MINUTE),
  [REFUSALS.calls]: aMinute(MOST_REFUSALS_RECORDED),
  [REFUSALS.requests]: aMinute(1),
  [REFUSALS.counted]: aMinute(1),
};

/** What counting takes from the request's context: who is asking, and the limiter. */
export type CountedCaller = Pick<
  PluginRouteContext,
  "user" | "caller" | "agent" | "limits"
>;

/** The answer to the calls of a request there was no room for. */
export interface CallRefusal {
  /** What each of its calls is answered with. */
  readonly result: CallToolResult;
  /** Whole seconds until there is room; absent where that isn't known. */
  readonly retryAfterSeconds?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A tool call as the caller sent it: nothing of it is checked. */
export interface SentCall {
  readonly id: unknown;
  /** The name it calls, or null where that is no text. */
  readonly name: string | null;
  readonly input: unknown;
  /** The call's own `_meta`. */
  readonly meta: unknown;
}

/** The tool calls in a JSON-RPC body, in their order: what counts, and what is recorded. */
export function callsIn(body: unknown): SentCall[] {
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  return messages.flatMap(message => {
    // A message without an id is a notification, which runs no tool.
    if (
      !isRecord(message) ||
      message.method !== "tools/call" ||
      message.id === undefined
    ) {
      return [];
    }
    const sent: Record<string, unknown> = isRecord(message.params)
      ? message.params
      : {};
    const { name, arguments: input, _meta: meta } = sent;
    return [
      {
        id: message.id,
        name: typeof name === "string" ? name : null,
        input,
        meta,
      },
    ];
  });
}

/** The rule each tool call in a JSON-RPC body is counted under. */
const rulesOf = (body: unknown): Rule[] =>
  callsIn(body).map(({ name }) =>
    name !== null && CHANGING_TOOLS.has(name)
      ? "endpoint-changes"
      : "endpoint-reads"
  );

/** Whom the calls are counted for (see the module comment). */
export function countedAs({ caller, user, agent }: CountedCaller): string {
  if (agent !== undefined) return `connection:${agent.pass.connectionId}`;
  const keyId = caller?.apiKeyId;
  if (keyId !== undefined) return `key:${keyId}`;
  // Core authenticates before the endpoint is reached, so there is a person.
  // Were there none, all such calls would share one budget, not have none.
  return user ? `person:${user.id}` : "nobody";
}

/** A refusal as every tool words one: a sentence, and core's own error as data. */
function answerFor(error: NextlyError, requestId: string): CallToolResult {
  return {
    content: [{ type: "text", text: error.publicMessage }],
    structuredContent: { error: error.toResponseJSON(requestId) },
    isError: true,
  };
}

/** Rounded up, and at least one, so a client that waits it out finds room. */
const secondsOf = (retryAfterMs: number): number =>
  Math.max(1, Math.ceil(retryAfterMs / 1000));

function limitReached(
  refusedBy: readonly string[],
  retryAfterMs: number,
  requestId: string
): CallRefusal {
  const seconds = secondsOf(retryAfterMs);
  const reached = RULES.filter(each => refusedBy.includes(each))
    .map(each => `${MOST_A_MINUTE} ${KINDS[each]}`)
    .join(" and ");
  return {
    retryAfterSeconds: seconds,
    result: answerFor(
      new NextlyError({
        code: "RATE_LIMITED",
        publicMessage: `Limit reached: this site's MCP endpoint takes at most ${reached} a minute from one credential. Nothing in this request was run. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`,
        publicData: { retryAfterSeconds: seconds },
      }),
      requestId
    ),
  };
}

/**
 * Nothing could be counted, so nothing is run. Also what a request's calls get
 * where its body couldn't be read to count them, so none runs uncounted.
 */
export function countUnavailable(
  requestId: string = randomUUID()
): CallRefusal {
  return {
    result: answerFor(
      NextlyError.serviceUnavailable({
        publicMessage:
          "This site can't count calls to its MCP endpoint right now, so nothing in this request was run. Please try again shortly.",
        logContext: { reason: "mcp-call-limit-unavailable" },
      }),
      requestId
    ),
  };
}

function tooManyAtOnce(requestId: string): CallRefusal {
  return {
    result: answerFor(
      new NextlyError({
        code: "VALIDATION_ERROR",
        publicMessage: `One request may hold at most ${MOST_AT_ONCE} calls. Nothing in this request was run. Send them in several requests.`,
      }),
      requestId
    ),
  };
}

/**
 * Count one request of a signed-in person or an AI app: null when it may go on, and
 * otherwise the seconds to wait. Asked before anything else is read or counted,
 * and never given back.
 */
export async function waitOfRequests(
  caller: CountedCaller
): Promise<number | null> {
  if (caller.caller?.apiKeyId !== undefined || !caller.limits) return null;
  const outcome = await caller.limits.reserve([
    { rule: REQUESTS, key: countedAs(caller) },
  ]);
  return outcome.status === "refused" ? secondsOf(outcome.retryAfterMs) : null;
}

/**
 * Count the tool calls in `body`, the parsed body of a request to the endpoint:
 * null when there was room for them all, or there were none, and otherwise the
 * answer they get instead of running, which names the request by `requestId`.
 */
export async function refusalOfCalls(
  body: unknown,
  caller: CountedCaller,
  requestId: string = randomUUID()
): Promise<CallRefusal | null> {
  const rules = rulesOf(body);
  if (rules.length === 0) return null;
  if (rules.length > MOST_AT_ONCE) return tooManyAtOnce(requestId);
  const { limits } = caller;
  if (limits === undefined) return countUnavailable(requestId);

  const key = countedAs(caller);
  const entries = RULES.map(each => ({
    rule: each,
    key,
    amount: rules.filter(counted => counted === each).length,
  })).filter(entry => entry.amount > 0);
  const outcome = await limits.reserve(entries);
  if (outcome.status === "admitted") return null;
  return outcome.status === "refused"
    ? limitReached(outcome.refusedBy, outcome.retryAfterMs, requestId)
    : countUnavailable(requestId);
}

/** What `reserve` answers, or undefined where it can't: a refused call stays refused. */
async function counted<T>(reserve: () => Promise<T>): Promise<T | undefined> {
  try {
    return await reserve();
  } catch {
    return undefined;
  }
}

/** Whether `caller` has room for `amount` more under one of the refusals' rules. */
async function hasRoom(
  rule: string,
  caller: CountedCaller,
  amount: number
): Promise<boolean> {
  const { limits } = caller;
  if (limits === undefined) return false;
  const entries = [{ rule, key: countedAs(caller), amount }];
  const outcome = await counted(() => limits.reserve(entries));
  return outcome?.status === "admitted";
}

/** Whether `rows` more refused calls of this caller are recorded one by one. */
export function refusalsFit(
  rows: number,
  caller: CountedCaller
): Promise<boolean> {
  return hasRoom(REFUSALS.calls, caller, rows);
}

/** Whether it is time for a record of how many more were refused. */
export function mayCountRefusals(caller: CountedCaller): Promise<boolean> {
  return hasRoom(REFUSALS.counted, caller, 1);
}

/**
 * Those of `tools`, called in a request refused whole, that are the first of
 * their kind in this minute for this caller; `null` stands for every name that is
 * no tool. Undefined while the limiter can't say: what nobody counts has no
 * bound, so nothing of such a request is recorded.
 */
export async function firstRefusedOf(
  tools: readonly (string | null)[],
  caller: CountedCaller
): Promise<ReadonlySet<string | null> | undefined> {
  const { limits } = caller;
  if (tools.length === 0 || limits === undefined) return undefined;
  const who = countedAs(caller);
  const outcome = await counted(() =>
    limits.reserve(
      // Not enforced, so one tool told already keeps none of the others back.
      tools.map(tool => ({
        rule: REFUSALS.requests,
        key: `${who}:${tool ?? ""}`,
        enforce: false,
      }))
    )
  );
  if (outcome?.status !== "admitted") return undefined;
  const { entries } = outcome.reservation;
  return new Set(tools.filter((_, at) => entries[at]?.counted === true));
}
