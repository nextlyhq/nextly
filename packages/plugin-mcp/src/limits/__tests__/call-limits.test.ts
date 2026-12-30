import { describe, expect, it, vi } from "vitest";

import {
  CALL_LIMIT_RULES,
  refusalOfCalls,
  waitOfRequests,
} from "../call-limits";

/**
 * What a request to the endpoint is counted as, and by whom. How the counts add up over time is
 * the store's own matter and is shown against a real one in `call-limits.integration.test.ts`.
 */

type Caller = Parameters<typeof refusalOfCalls>[1];
type Entry = { rule: string; key: string; amount?: number };

/** A limiter with `room` for calls under each rule, and every reservation it was asked for. */
function limiter(room: Record<string, number> = {}) {
  const asked: Entry[][] = [];
  const reserve = vi.fn(async (entries: readonly Entry[]) => {
    asked.push(entries.map(entry => ({ ...entry })));
    const refusedBy = entries
      .filter(entry => (entry.amount ?? 1) > (room[entry.rule] ?? Infinity))
      .map(entry => entry.rule);
    return refusedBy.length === 0
      ? { status: "admitted", reservation: {} }
      : { status: "refused", retryAfterMs: 11_400, refusedBy, entries: [] };
  });
  return {
    limits: { reserve } as unknown as NonNullable<Caller["limits"]>,
    asked,
  };
}

const keyCaller = (limits: Caller["limits"], apiKeyId = "key-1"): Caller =>
  ({
    user: { id: "sara" },
    caller: { authMethod: "api-key", apiKeyId },
    limits,
  }) as unknown as Caller;

const call = (name: string, id: number | string = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});

describe("what counts", () => {
  it.each([
    ["the opening request", { jsonrpc: "2.0", id: 1, method: "initialize" }],
    ["discovery", { jsonrpc: "2.0", id: 1, method: "server/discover" }],
    ["listing tools", { jsonrpc: "2.0", id: 1, method: "tools/list" }],
    ["a notification", { jsonrpc: "2.0", method: "notifications/initialized" }],
    ["something that is no message", "tools/call"],
    ["nothing", null],
  ])("%s counts as nothing", async (_name, body) => {
    const { limits, asked } = limiter();
    expect(await refusalOfCalls(body, keyCaller(limits))).toBeNull();
    expect(asked).toEqual([]);
  });

  it("counts a read, a change apart from it, and a tool it doesn't know as a read", async () => {
    const { limits, asked } = limiter();
    for (const name of [
      "get_review_state",
      "submit_for_review",
      "no_such_tool",
    ]) {
      expect(await refusalOfCalls(call(name), keyCaller(limits))).toBeNull();
    }
    expect(asked.flat().map(entry => entry.rule)).toEqual([
      "endpoint-reads",
      "endpoint-changes",
      "endpoint-reads",
    ]);
  });

  it("asks once for a request that holds several, each kind with its own number", async () => {
    const { limits, asked } = limiter();
    const body = [
      call("get_workflow", 1),
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      call("submit_for_review", 3),
      call("get_review_state", 4),
    ];
    expect(await refusalOfCalls(body, keyCaller(limits))).toBeNull();
    expect(asked).toEqual([
      [
        { rule: "endpoint-reads", key: "key:key-1", amount: 2 },
        { rule: "endpoint-changes", key: "key:key-1", amount: 1 },
      ],
    ]);
  });
});

describe("an AI app", () => {
  it("is counted by its connection, its requests and its calls alike, never as a person", async () => {
    const { limits, asked } = limiter();
    const app = {
      user: null,
      caller: null,
      agent: { pass: { connectionId: "c-1", userId: "sara" } },
      limits,
    } as unknown as Caller;
    expect(await waitOfRequests(app)).toBeNull();
    expect(await refusalOfCalls(call("get_workflow"), app)).toBeNull();
    expect(asked.flat().map(entry => entry.key)).toEqual([
      "connection:c-1",
      "connection:c-1",
    ]);
  });
});

describe("a request that holds more calls than one may", () => {
  const calls = (count: number) =>
    Array.from({ length: count }, (_, i) => call("get_workflow", i + 1));

  it("is refused without asking the store once", async () => {
    const { limits, asked } = limiter();
    const refusal = await refusalOfCalls(calls(101), keyCaller(limits));
    expect(refusal?.result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "VALIDATION_ERROR" } },
    });
    expect(asked).toEqual([]);
    // The control: one call fewer is counted.
    expect(await refusalOfCalls(calls(100), keyCaller(limits))).toBeNull();
    expect(asked).toMatchObject([[{ amount: 100 }]]);
  });
});

describe("who is counted", () => {
  it("is the API key, by its own id", async () => {
    const { limits, asked } = limiter();
    await refusalOfCalls(call("get_workflow"), keyCaller(limits, "key-7"));
    expect(asked[0]?.[0]?.key).toBe("key:key-7");
  });

  it("is the person where the request came on no key, whatever the client calls itself", async () => {
    const { limits, asked } = limiter();
    const person = {
      user: { id: "sara" },
      caller: { authMethod: "session" },
      limits,
    } as unknown as Caller;
    for (const clientInfo of [{ name: "one" }, { name: "another" }]) {
      await refusalOfCalls(
        { ...call("get_workflow"), _meta: { clientInfo } },
        person
      );
    }
    expect(asked.flat().map(entry => entry.key)).toEqual([
      "person:sara",
      "person:sara",
    ]);
  });
});

describe("a refusal", () => {
  it("says which limit, how many, and when to try again", async () => {
    const { limits } = limiter({ "endpoint-reads": 0 });
    const refusal = await refusalOfCalls(
      call("get_workflow"),
      keyCaller(limits)
    );
    // Whole seconds, rounded up: a client that waits them finds room.
    expect(refusal?.retryAfterSeconds).toBe(12);
    const sentence =
      "Limit reached: this site's MCP endpoint takes at most 300 reads a minute from one credential. Nothing in this request was run. Try again in 12 seconds.";
    expect(refusal?.result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: sentence }],
      structuredContent: {
        error: {
          code: "RATE_LIMITED",
          message: sentence,
          data: { retryAfterSeconds: 12 },
        },
      },
    });
  });

  it.each([
    [{ "endpoint-reads": 0 }, "at most 300 reads a minute"],
    [{ "endpoint-changes": 0 }, "at most 300 changes a minute"],
    [
      { "endpoint-reads": 0, "endpoint-changes": 0 },
      "at most 300 reads and 300 changes a minute",
    ],
  ])("names the limits reached where %j is the room", async (room, words) => {
    const refusal = await refusalOfCalls(
      [call("get_workflow", 1), call("submit_for_review", 2)],
      keyCaller(limiter(room).limits)
    );
    expect(refusal?.result.content).toMatchObject([
      { text: expect.stringContaining(words) as string },
    ]);
  });

  it.each([
    [
      "the store doesn't answer",
      { reserve: async () => ({ status: "unavailable" }) },
    ],
    ["there is no limiter", undefined],
  ])("is given where %s, with no time to wait", async (_name, limits) => {
    const refusal = await refusalOfCalls(
      call("get_workflow"),
      keyCaller(limits as unknown as Caller["limits"])
    );
    expect(refusal?.retryAfterSeconds).toBeUndefined();
    expect(refusal?.result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "SERVICE_UNAVAILABLE" } },
    });
  });
});

describe("a signed-in person's requests", () => {
  const person = (limits: Caller["limits"]): Caller =>
    ({
      user: { id: "sara" },
      caller: { authMethod: "session" },
      limits,
    }) as unknown as Caller;

  it("are counted one by one, under a rule of their own", async () => {
    const { limits, asked } = limiter();
    expect(await waitOfRequests(person(limits))).toBeNull();
    expect(asked).toEqual([
      [{ rule: "endpoint-requests", key: "person:sara" }],
    ]);
  });

  it("are refused past the limit, with the seconds to wait", async () => {
    const { limits } = limiter({ "endpoint-requests": 0 });
    expect(await waitOfRequests(person(limits))).toBe(12);
  });

  it("are not counted for an API key, whose own limit counts every request", async () => {
    const { limits, asked } = limiter({ "endpoint-requests": 0 });
    expect(await waitOfRequests(keyCaller(limits))).toBeNull();
    expect(asked).toEqual([]);
  });

  it("are let through while the store doesn't answer: their calls are refused then", async () => {
    const away = {
      reserve: async () => ({ status: "unavailable" }),
    } as unknown as Caller["limits"];
    expect(await waitOfRequests(person(away))).toBeNull();
    expect(
      await refusalOfCalls(call("get_workflow"), person(away))
    ).not.toBeNull();
  });
});

describe("the numbers", () => {
  it("are 300 a minute, reads and changes apart, and 1,200 requests of a person", () => {
    const window = (max: number) => ({
      type: "window",
      windows: [{ max, perMs: 60_000 }],
    });
    expect(CALL_LIMIT_RULES).toEqual({
      "endpoint-reads": window(300),
      "endpoint-changes": window(300),
      "endpoint-requests": window(1200),
      "endpoint-refused-calls": window(30),
      "endpoint-refused-requests": window(1),
      "endpoint-refusals-counted": window(1),
    });
  });
});
