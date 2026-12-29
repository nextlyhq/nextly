import { describe, expect, it, vi } from "vitest";

import { CALL_LIMIT_RULES, refusalOfCalls } from "../call-limits";

/**
 * What a request to the endpoint is counted as, and by whom. How the counts add up over time is
 * the store's own matter and is shown against a real one in `call-limits.integration.test.ts`.
 */

type Caller = Parameters<typeof refusalOfCalls>[1];
type Entry = { rule: string; key: string };

/** A limiter that admits until `room` reservations are held, and what it was asked. */
function limiter(room = Infinity) {
  const reserved: Entry[] = [];
  let held = 0;
  const reserve = vi.fn(async (entries: readonly Entry[]) => {
    reserved.push(...entries.map(({ rule, key }) => ({ rule, key })));
    if (held >= room) {
      return {
        status: "refused",
        retryAfterMs: 11_400,
        refusedBy: entries.map(entry => entry.rule),
        entries: [],
      };
    }
    held += 1;
    return { status: "admitted", reservation: { id: String(held) } };
  });
  const release = vi.fn(async () => {
    held -= 1;
    return { status: "done" };
  });
  return {
    limits: { reserve, release } as unknown as NonNullable<Caller["limits"]>,
    reserved,
    held: () => held,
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
    const { limits, reserved } = limiter();
    expect(await refusalOfCalls(body, keyCaller(limits))).toBeNull();
    expect(reserved).toEqual([]);
  });

  it("counts a read, a change apart from it, and a tool it doesn't know as a read", async () => {
    const { limits, reserved } = limiter();
    for (const name of [
      "get_review_state",
      "submit_for_review",
      "no_such_tool",
    ]) {
      expect(await refusalOfCalls(call(name), keyCaller(limits))).toBeNull();
    }
    expect(reserved.map(entry => entry.rule)).toEqual([
      "endpoint-reads",
      "endpoint-changes",
      "endpoint-reads",
    ]);
  });

  it("counts each call of a request that holds several", async () => {
    const { limits, reserved } = limiter();
    const body = [
      call("get_workflow", 1),
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      call("get_workflow", 3),
    ];
    expect(await refusalOfCalls(body, keyCaller(limits))).toBeNull();
    expect(reserved).toHaveLength(2);
  });
});

describe("a request that holds more calls than one may", () => {
  const calls = (count: number) =>
    Array.from({ length: count }, (_, i) => call("get_workflow", i + 1));

  it("is refused without asking the store once", async () => {
    const { limits, reserved } = limiter();
    const refusal = await refusalOfCalls(calls(101), keyCaller(limits));
    expect(refusal?.result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "VALIDATION_ERROR" } },
    });
    expect(reserved).toEqual([]);
    // The control: one call fewer is counted, each by itself.
    expect(await refusalOfCalls(calls(100), keyCaller(limits))).toBeNull();
    expect(reserved).toHaveLength(100);
  });
});

describe("who is counted", () => {
  it("is the API key, by its own id", async () => {
    const { limits, reserved } = limiter();
    await refusalOfCalls(call("get_workflow"), keyCaller(limits, "key-7"));
    expect(reserved[0]?.key).toBe("key:key-7");
  });

  it("is the person where the request came on no key, whatever the client calls itself", async () => {
    const { limits, reserved } = limiter();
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
    expect(reserved.map(entry => entry.key)).toEqual([
      "person:sara",
      "person:sara",
    ]);
  });
});

describe("a refusal", () => {
  it("says which limit, how many, and when to try again", async () => {
    const { limits } = limiter(0);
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

  it("covers the whole request, and gives back what its other calls took", async () => {
    const { limits, held } = limiter(2);
    const refusal = await refusalOfCalls(
      [
        call("get_workflow", 1),
        call("get_workflow", 2),
        call("get_workflow", 3),
      ],
      keyCaller(limits)
    );
    expect(refusal).not.toBeNull();
    expect(held()).toBe(0);
  });

  it.each([
    [
      "the store doesn't answer",
      {
        reserve: async () => ({ status: "unavailable" }),
        release: async () => ({ status: "done" }),
      },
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

describe("the numbers", () => {
  it("are 300 a minute, reads and changes apart", () => {
    const window = {
      type: "window",
      windows: [{ max: 300, perMs: 60_000 }],
    };
    expect(CALL_LIMIT_RULES).toEqual({
      "endpoint-reads": window,
      "endpoint-changes": window,
    });
  });
});
