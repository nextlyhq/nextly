/**
 * How many calls the site's endpoint takes from one credential: 300 reads and
 * 300 changes a minute, counted apart, built in. And how many requests from one
 * signed-in person, whatever they ask: 1,200 `POST`s a minute.
 *
 * - **What counts** is a tool call. Discovery, the opening request and listing
 *   tools count as nothing, so finding out what a server offers never uses up
 *   what may be asked of it. Each call of a request that holds several counts.
 * - **Every `POST`** counts as well, once and whatever becomes of it, one
 *   addressed somewhere else included, for a person signed in without a key:
 *   core takes nothing from their REST budget for it, and connecting, listing
 *   and refused calls would otherwise be without end. High enough that no agent
 *   at work meets it. An API key's own limit counts each of its requests
 *   already. A `GET` or `DELETE`, which the endpoint answers with `405`, stays
 *   under the site's REST limit.
 * - **Who is counted** is whoever core authenticated: an API key by its own id,
 *   anyone else by the person. Never anything the client says of itself, such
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

import { SUBMIT_FOR_REVIEW_TOOL } from "../tools/submit-for-review";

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

/** The most `POST`s a signed-in person may send in a minute, whatever they ask. */
export const MOST_REQUESTS_A_MINUTE = 1200;

/** The rule those are counted under. */
const REQUESTS = "endpoint-requests";

const aMinute = (max: number): LimitRule => ({
  type: "window",
  windows: [{ max, perMs: MINUTE }],
});

/** The rules, as `contributes.limits` declares them. */
export const CALL_LIMIT_RULES: Record<Rule | typeof REQUESTS, LimitRule> = {
  "endpoint-reads": aMinute(MOST_A_MINUTE),
  "endpoint-changes": aMinute(MOST_A_MINUTE),
  [REQUESTS]: aMinute(MOST_REQUESTS_A_MINUTE),
};

/**
 * The tools that write. Any other name, one no tool has included, is a read, so
 * a test holds this to every tool the endpoint registers.
 */
export const CHANGING_TOOLS: ReadonlySet<string> = new Set([
  SUBMIT_FOR_REVIEW_TOOL,
]);

/** What counting takes from the request's context: who is asking, and the limiter. */
export type CountedCaller = Pick<
  PluginRouteContext,
  "user" | "caller" | "limits"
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

/** The rule each tool call in a JSON-RPC body is counted under. */
function rulesOf(body: unknown): Rule[] {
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
    const name = isRecord(message.params) ? message.params.name : undefined;
    return typeof name === "string" && CHANGING_TOOLS.has(name)
      ? ["endpoint-changes" as const]
      : ["endpoint-reads" as const];
  });
}

/** Whom the calls are counted for (see the module comment). */
function countedAs({ caller, user }: CountedCaller): string {
  const keyId = caller?.apiKeyId;
  if (keyId !== undefined) return `key:${keyId}`;
  // Core authenticates before the endpoint is reached, so there is a person.
  // Were there none, all such calls would share one budget, not have none.
  return user ? `person:${user.id}` : "nobody";
}

/** A refusal as every tool words one: a sentence, and core's own error as data. */
function answerFor(error: NextlyError): CallToolResult {
  return {
    content: [{ type: "text", text: error.publicMessage }],
    structuredContent: { error: error.toResponseJSON(randomUUID()) },
    isError: true,
  };
}

/** Rounded up, and at least one, so a client that waits it out finds room. */
const secondsOf = (retryAfterMs: number): number =>
  Math.max(1, Math.ceil(retryAfterMs / 1000));

function limitReached(
  refusedBy: readonly string[],
  retryAfterMs: number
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
      })
    ),
  };
}

/**
 * Nothing could be counted, so nothing is run. Also what a request's calls get
 * where its body couldn't be read to count them, so none runs uncounted.
 */
export function countUnavailable(): CallRefusal {
  return {
    result: answerFor(
      NextlyError.serviceUnavailable({
        publicMessage:
          "This site can't count calls to its MCP endpoint right now, so nothing in this request was run. Please try again shortly.",
        logContext: { reason: "mcp-call-limit-unavailable" },
      })
    ),
  };
}

function tooManyAtOnce(): CallRefusal {
  return {
    result: answerFor(
      new NextlyError({
        code: "VALIDATION_ERROR",
        publicMessage: `One request may hold at most ${MOST_AT_ONCE} calls. Nothing in this request was run. Send them in several requests.`,
      })
    ),
  };
}

/**
 * Count one request of a signed-in person: null when it may go on, and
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
 * answer they get instead of running.
 */
export async function refusalOfCalls(
  body: unknown,
  caller: CountedCaller
): Promise<CallRefusal | null> {
  const rules = rulesOf(body);
  if (rules.length === 0) return null;
  if (rules.length > MOST_AT_ONCE) return tooManyAtOnce();
  const { limits } = caller;
  if (limits === undefined) return countUnavailable();

  const key = countedAs(caller);
  const entries = RULES.map(each => ({
    rule: each,
    key,
    amount: rules.filter(counted => counted === each).length,
  })).filter(entry => entry.amount > 0);
  const outcome = await limits.reserve(entries);
  if (outcome.status === "admitted") return null;
  return outcome.status === "refused"
    ? limitReached(outcome.refusedBy, outcome.retryAfterMs)
    : countUnavailable();
}
