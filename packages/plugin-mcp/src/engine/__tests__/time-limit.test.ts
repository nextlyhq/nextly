/**
 * How a tool call's wait ends: with its answer, at the time limit, or when the
 * app cancels it. First the wait itself, then a call through the official SDK
 * client over the stdio server's own code, on operations that never answer
 * until the test lets them.
 *
 * What separates a correct limit from a plausible broken one: a write told to
 * call again although it may still finish; an operation started after its call
 * was over; a cancelled call the server goes on waiting for; a late failure
 * left unhandled; and a server that answers nothing more after either.
 */
import { DEFAULT_REQUEST_TIMEOUT_MSEC } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  linesNotProtocol,
  pipeClient,
  stdioPipes,
} from "../../__tests__/stdio-streams";
import { TOOL_TIME_LIMIT_MS, withinLimit } from "../../limits/time-limit";
import { serveToolSet } from "../../stdio/serve";
import type {
  AgentOperation,
  OperationOutcome,
  OperationSource,
} from "../operation";
import { toolSetWithTable } from "../tool-set";

import { FIXTURE_NAMES, FIXTURE_TABLE, KIND_OPERATIONS } from "./fixtures";

const never = (): AbortSignal => new AbortController().signal;

describe("the wait for a call", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is 55 seconds, less than the protocol library's client waits", () => {
    expect(TOOL_TIME_LIMIT_MS).toBe(55_000);
    expect(TOOL_TIME_LIMIT_MS).toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MSEC);
  });

  it("ends with the answer, and tells the work nothing", async () => {
    let signal: AbortSignal | undefined;
    const end = await withinLimit(
      ended => {
        signal = ended;
        return Promise.resolve("answer");
      },
      1_000,
      never()
    );
    expect(end).toEqual({ kind: "answered", answer: "answer" });
    expect(signal?.aborted).toBe(false);
  });

  it("ends at the limit and not before, and tells the work", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let end: unknown;
    void withinLimit(
      ended => {
        signal = ended;
        return new Promise(() => {});
      },
      1_000,
      never()
    ).then(value => {
      end = value;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(end).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(end).toEqual({ kind: "timed-out" });
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends as soon as it is cancelled, leaving no timer", async () => {
    vi.useFakeTimers();
    const cancel = new AbortController();
    let signal: AbortSignal | undefined;
    const waiting = withinLimit(
      ended => {
        signal = ended;
        return new Promise(() => {});
      },
      1_000,
      cancel.signal
    );
    cancel.abort();
    // No time passes: the timers are the test's own.
    expect(await waiting).toEqual({ kind: "cancelled" });
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts nothing for a call already cancelled", async () => {
    const work = vi.fn(() => Promise.resolve("answer"));
    expect(await withinLimit(work, 1_000, AbortSignal.abort())).toEqual({
      kind: "cancelled",
    });
    expect(work).not.toHaveBeenCalled();
  });

  it("takes a failure that comes after the wait has ended", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      let fail: (error: Error) => void = () => {};
      const end = await withinLimit(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
        1,
        never()
      );
      expect(end).toEqual({ kind: "timed-out" });
      fail(new Error("too late"));
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

const LIMIT_MS = 40;

/** An operation whose input takes as long to check as the test holds it. */
const SLOW_TO_CHECK: AgentOperation = {
  ...KIND_OPERATIONS.update_thing!,
  input: z.object({ id: z.string() }).refine(async () => {
    await new Promise(resolve => setTimeout(resolve, LIMIT_MS * 2));
    return true;
  }),
};

const OPERATIONS = [
  KIND_OPERATIONS.get_thing!,
  KIND_OPERATIONS.create_draft!,
  SLOW_TO_CHECK,
];

/** The fixture tools over stdio, where a run of `{ id: "held" }` waits for `release`. */
async function served() {
  const runs: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const source: OperationSource<null> = {
    operations: OPERATIONS,
    toolNameOf: operation => FIXTURE_NAMES.get(operation.id) ?? operation.id,
    run: async (operation, input): Promise<OperationOutcome> => {
      const { id } = z.object({ id: z.string() }).parse(input);
      runs.push(`${operation.id} ${id}`);
      if (id === "held") await held;
      return { result: { id, done: true } };
    },
  };
  const pipes = stdioPipes();
  const logged: unknown[] = [];
  const door = await serveToolSet(
    toolSetWithTable(
      source,
      { door: "local", timeLimitMs: LIMIT_MS },
      FIXTURE_TABLE
    ),
    {
      version: "0.0.0-fixture",
      caller: null,
      toolNameOf: source.toolNameOf,
      setupOnly: false,
      logger: { error: (_message, context) => logged.push(context) },
      input: pipes.input,
      output: pipes.output,
    }
  );
  const client = await pipeClient(pipes);
  return {
    client,
    pipes,
    runs,
    logged,
    release,
    close: async () => {
      release();
      await client.close();
      await door.closed;
    },
  };
}

type Served = Awaited<ReturnType<typeof served>>;

/** The text and the error of a call's answer. */
async function answered(at: Served, name: string, id: string) {
  const result = await at.client.callTool({ name, arguments: { id } });
  const [first] = result.content as { text: string }[];
  return {
    isError: result.isError,
    text: first?.text ?? "",
    error: (result.structuredContent as { error?: Record<string, unknown> })
      ?.error,
  };
}

describe("a tool call that takes too long", () => {
  it("is answered with a tool error that says so, and how a read asks for less", async () => {
    const at = await served();
    const { isError, text, error } = await answered(at, "get_thing", "held");
    expect(isError).toBe(true);
    expect(text).toContain("**Refused: `TOOL_TIMED_OUT`**");
    expect(text).toContain("Ask for less");
    expect(error).toMatchObject({
      code: "TOOL_TIMED_OUT",
      message: expect.stringContaining("took longer than 0.04 seconds"),
      requestId: expect.any(String),
    });
    // The site owner finds it by the same request ID.
    expect(at.logged).toEqual([
      {
        tool: "get_thing",
        code: "TOOL_TIMED_OUT",
        requestId: error?.requestId,
      },
    ]);
    // The control: the next call on the same connection is answered.
    expect((await answered(at, "get_thing", "quick")).isError).not.toBe(true);
    await at.close();
    expect(linesNotProtocol(at.pipes.written())).toEqual([]);
  });

  it("never tells a write that started to be called again", async () => {
    const at = await served();
    const { text } = await answered(at, "create_draft", "held");
    expect(at.runs).toEqual(["drafts.create held"]);
    expect(text).toContain("may still finish, so don't call it again");
    expect(text).not.toMatch(/then call again|Try again/);
    await at.close();
  });

  it("starts no operation once its call is over", async () => {
    const at = await served();
    const { text } = await answered(at, "update_thing", "late");
    expect(text).toContain("Nothing was run.");
    // Past the check of the input, which is where the run would have started.
    await new Promise(resolve => setTimeout(resolve, LIMIT_MS * 3));
    expect(at.runs).toEqual([]);
    await at.close();
  });
});

describe("a tool call the app cancels", () => {
  it("gets no answer, and starts nothing that had not started", async () => {
    const at = await served();
    for (const [name, id] of [
      ["get_thing", "held"],
      ["update_thing", "late"],
    ] as const) {
      const cancel = new AbortController();
      const call = at.client.callTool(
        { name, arguments: { id } },
        { signal: cancel.signal }
      );
      const ended = expect(call).rejects.toThrow();
      await new Promise(resolve => setTimeout(resolve, 5));
      const before = at.pipes.written();
      cancel.abort("not needed");
      await ended;
      await new Promise(resolve => setTimeout(resolve, LIMIT_MS * 3));
      // Neither the limit nor the run answers a call no one waits for.
      expect(at.pipes.written()).toBe(before);
    }
    expect(at.runs).toEqual(["things.get held"]);
    expect(at.logged).toEqual([]);
    expect((await answered(at, "get_thing", "quick")).isError).not.toBe(true);
    await at.close();
  });
});
