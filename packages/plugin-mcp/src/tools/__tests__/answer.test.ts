import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import {
  NextlyError,
  type AuthUser,
  type PluginWorkflowsService,
} from "@nextlyhq/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  forCaller,
  INTERNAL_ERROR_TEXT,
  REFUSED_TEXT,
  type ToolCaller,
} from "../answer";
import { registerWorkflowTools } from "../workflows";

/**
 * What an agent is told when a review tool fails: never the failure itself.
 *
 * The protocol library answers a tool that throws with the thrown message as the result's text,
 * so a driver error, a bug or a `NextlyError`'s log context would reach the model verbatim. Each
 * tool catches every error: a `NextlyError` is answered with its public JSON, anything else with
 * one constant sentence, and the original goes to the plugin's log.
 *
 * The seam is the caller every tool is registered with. Tools take the request's context as an
 * argument rather than reading it (so a server answers for the caller it was built for), which
 * is what lets this suite hand them a service that throws, through the real protocol server and
 * handler, with nothing in the product code made replaceable for the test.
 */

/** What a failure must never show the agent: a credential and a query, as a driver might. */
const RAW =
  'connect ECONNREFUSED postgres://admin:hunter2@db.internal/cms: select * from "users"';

/** The person the tools act for. The id is branded by core; a fixed one is enough here. */
const PERSON: AuthUser = {
  id: "person-1" as AuthUser["id"],
  email: "person@example.com",
};

/** A service whose every method fails with `error`. */
function failingWith(error: unknown): PluginWorkflowsService {
  const fail = async (): Promise<never> => {
    throw error;
  };
  return {
    definitionOf: fail,
    reviewState: fail,
    waiting: fail,
    submit: fail,
  };
}

/** A caller whose service fails with `error`, recording what is logged. */
function callerFailingWith(error: unknown) {
  const logged: { message: string; meta?: Record<string, unknown> }[] = [];
  const record = (message: string, meta?: Record<string, unknown>) => {
    logged.push({ message, ...(meta ? { meta } : {}) });
  };
  const caller: ToolCaller = {
    user: PERSON,
    logger: { debug: record, info: record, warn: record, error: record },
    services: { workflows: failingWith(error) },
  };
  return { caller, logged };
}

/** Each tool, with arguments its input accepts, so the call reaches the service. */
const CALLS: [string, Record<string, unknown>][] = [
  ["get_workflow", { collection: "posts" }],
  ["get_review_state", { document: { collection: "posts", id: "1" } }],
  ["list_waiting_for_review", {}],
  [
    "submit_for_review",
    {
      document: { collection: "posts", id: "1" },
      parts: ["en"],
      seen: [{ part: "en", revision: 0, version: "v1" }],
      comment: "Ready",
    },
  ],
];

interface CallBody {
  result?: {
    isError?: boolean;
    content?: { type: string; text: string }[];
    structuredContent?: { error?: Record<string, unknown> };
  };
  error?: { code: number; message: string };
}

/** One tool call, through the protocol server and handler a request reaches. */
async function call(
  caller: ToolCaller,
  name: string,
  args: Record<string, unknown>
): Promise<{ raw: string; body: CallBody }> {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "nextly", version: "0.0.0" });
    registerWorkflowTools(server, caller);
    return server;
  });
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    })
  );
  const raw = await response.text();
  const line = raw
    .split("\n")
    .find(l => l.startsWith("data: ") || l.trimStart().startsWith("{"));
  const json = line?.startsWith("data: ") ? line.slice(6) : (line ?? raw);
  return { raw, body: JSON.parse(json) as CallBody };
}

describe("a review tool that fails tells the agent nothing of the failure", () => {
  it.each(CALLS)(
    "%s: answers a non-Nextly error with the constant sentence, and logs it without its message",
    async (name, args) => {
      const { caller, logged } = callerFailingWith(new Error(RAW));

      const { raw, body } = await call(caller, name, args);

      expect(body.error, JSON.stringify(body.error)).toBeUndefined();
      expect(body.result?.isError).toBe(true);
      expect(body.result?.content).toEqual([
        { type: "text", text: INTERNAL_ERROR_TEXT },
      ]);
      expect(body.result?.structuredContent?.error).toMatchObject({
        code: "INTERNAL_ERROR",
        requestId: expect.any(String),
      });
      // Nothing of the raw message reaches the wire, in any field.
      expect(raw).not.toContain("hunter2");
      expect(raw).not.toContain("ECONNREFUSED");
      // The control: the service was reached and failed, and the operator can find it by the
      // id the answer names and the kind of error. A driver's message can quote a connection
      // string or a token, so the log never carries the message, and so neither does the stack's
      // first line, which repeats it.
      expect(logged).toHaveLength(1);
      const entry = JSON.stringify(logged[0]);
      expect(entry).toContain(
        String(body.result?.structuredContent?.error?.requestId)
      );
      expect(entry).toContain('"name":"Error"');
      expect(entry).not.toContain("hunter2");
      expect(entry).not.toContain("ECONNREFUSED");
    }
  );

  it("answers a thrown value that is not an Error alike, and logs none of it", async () => {
    const { caller, logged } = callerFailingWith(RAW);

    const { raw, body } = await call(caller, "get_workflow", {
      collection: "posts",
    });

    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toBe(INTERNAL_ERROR_TEXT);
    expect(raw).not.toContain("hunter2");
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0])).not.toContain("hunter2");
  });

  it.each(CALLS)(
    "%s: answers a NextlyError with its public JSON, never its log context",
    async (name, args) => {
      const { caller, logged } = callerFailingWith(
        NextlyError.notFound({ logContext: { secret: RAW } })
      );

      const { raw, body } = await call(caller, name, args);

      expect(body.result?.isError).toBe(true);
      expect(body.result?.content).toEqual([
        { type: "text", text: REFUSED_TEXT },
      ]);
      const error = body.result?.structuredContent?.error;
      expect(error).toMatchObject({
        code: "NOT_FOUND",
        message: expect.any(String),
        requestId: expect.any(String),
      });
      expect(error).not.toHaveProperty("logContext");
      expect(raw).not.toContain("hunter2");
      // A deliberate refusal is not a fault: nothing is logged as one.
      expect(logged).toEqual([]);
    }
  );
});

describe("how long a tool may work for an AI app", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A call of `tool` whose work never ends, and what it was answered so far. */
  function endless(tool: string, agent?: ToolCaller["agent"]) {
    vi.useFakeTimers();
    const { caller } = callerFailingWith(new Error(RAW));
    const heard: { error?: { code: string; message: string } }[] = [];
    void forCaller(
      { ...caller, ...(agent === undefined ? {} : { agent }) },
      tool,
      () => new Promise<never>(() => {})
    ).then(({ structuredContent }) =>
      heard.push(structuredContent as (typeof heard)[number])
    );
    return heard;
  }

  /** An agent that lets every call work, as the person of this suite. */
  const agent = {
    asPerson: (work: (as: { user: AuthUser }) => Promise<unknown>) =>
      work({ user: PERSON }),
  } as unknown as NonNullable<ToolCaller["agent"]>;

  it("is 55 seconds, and a change that outlasts them is told it may still finish", async () => {
    for (const [tool, mayFinish] of [
      ["get_review_state", false],
      ["submit_for_review", true],
    ] as const) {
      const heard = endless(tool, agent);
      await vi.advanceTimersByTimeAsync(54_999);
      expect(heard, tool).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(heard, tool).toHaveLength(1);
      expect(heard[0]?.error?.code).toBe("TOOL_TIMED_OUT");
      expect(heard[0]?.error?.message).toContain("55 seconds");
      expect(heard[0]?.error?.message.includes("may still finish")).toBe(
        mayFinish
      );
      vi.useRealTimers();
    }
  });

  describe("where one request makes several calls", () => {
    /** An agent that makes one call after another, as core's does. */
    function inOrder() {
      let before: Promise<unknown> = Promise.resolve();
      return {
        asPerson: (work: (as: { user: AuthUser }) => Promise<unknown>) => {
          const mine = before.then(() => work({ user: PERSON }));
          before = mine.catch(() => undefined);
          return mine;
        },
      } as unknown as NonNullable<ToolCaller["agent"]>;
    }

    /** Two calls of one request, the second asked `later`: the first ends when it is told, the second at once. */
    async function twoCalls(later: number) {
      vi.useFakeTimers();
      const { caller } = callerFailingWith(new Error(RAW));
      const one = { ...caller, agent: inOrder() };
      const said = { content: [], structuredContent: { said: "done" } };
      let end: () => void = () => {};
      const answers: Record<string, unknown> = {};
      const second = vi.fn(async () => said);
      const heard = (name: string, call: ReturnType<typeof forCaller>) =>
        void call.then(({ structuredContent }) => {
          answers[name] = structuredContent;
        });
      heard(
        "first",
        forCaller(
          one,
          "submit_for_review",
          () => new Promise(resolve => (end = () => resolve(said)))
        )
      );
      await vi.advanceTimersByTimeAsync(later);
      heard("second", forCaller(one, "get_review_state", second));
      return { answers, second, endFirst: () => end() };
    }

    it("a call never overtakes one that outlasted its time, and is made once that has ended", async () => {
      const { answers, second, endFirst } = await twoCalls(30_000);
      await vi.advanceTimersByTimeAsync(40_000);
      // Its app has been answered; its work goes on.
      expect(answers.first).toMatchObject({
        error: { code: "TOOL_TIMED_OUT" },
      });
      expect(second).not.toHaveBeenCalled();
      endFirst();
      await vi.advanceTimersByTimeAsync(0);
      expect(second).toHaveBeenCalledOnce();
      expect(answers.second).toEqual({ said: "done" });
    });

    it("a call that waited 55 seconds for its turn is told nothing was done, and is never begun", async () => {
      const { answers, second, endFirst } = await twoCalls(0);
      await vi.advanceTimersByTimeAsync(55_000);
      expect(answers.first).toMatchObject({
        error: { message: expect.stringContaining("may still finish") },
      });
      expect(answers.second).toMatchObject({
        error: {
          code: "TOOL_TIMED_OUT",
          message: expect.stringContaining("nothing was done"),
        },
      });
      endFirst();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(second).not.toHaveBeenCalled();
    });
  });

  it("isn't bounded for any other caller", async () => {
    const heard = endless("get_review_state");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(heard).toEqual([]);
  });
});
