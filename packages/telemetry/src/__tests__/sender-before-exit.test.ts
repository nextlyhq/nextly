import { spawn, type ChildProcess } from "node:child_process";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  openToolsUsage,
  type ExitRequest,
  type ToolsUsageOptions,
} from "../index.js";

import { MACHINE_ID } from "./usage-helpers.js";

// The send a process `exit` listener makes, where nothing can be awaited:
// the request is handed to a process of its own and waited for
// synchronously, within what is left of the run's 2 seconds. While it waits
// this process's own event loop is stopped, so the receivers here run in a
// process of their own too.

const run = {
  command: "migrate:status",
  alias: false,
  environment: "local",
  exit_code: 1,
  duration_ms: 12,
} as const;

function cliSession(extra: Partial<ToolsUsageOptions<"cli">> = {}) {
  return openToolsUsage({
    source: "cli",
    nextlyVersion: "1.2.3",
    distinctId: MACHINE_ID,
    machineEnabled: true,
    env: {},
    ...extra,
  });
}

/**
 * A receiver in a process of its own, which writes each body it receives
 * on its standard output; `silent` accepts and never answers.
 */
async function receiverProcess(silent = false): Promise<{
  endpoint: string;
  /** Each body received, with when it arrived (`Date.now()`). */
  bodies(): Promise<{ at: number; body: unknown }[]>;
  child: ChildProcess;
}> {
  const source = `
    const { createServer } = require("node:http");
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", c => (raw += c));
      req.on("end", () => {
        process.stdout.write("BODY " + Date.now() + " " + raw + "\\n");
        if (!${String(silent)}) res.end("{}");
      });
    });
    server.listen(0, "127.0.0.1", () => {
      process.stdout.write("PORT " + server.address().port + "\\n");
    });`;
  const child = spawn(process.execPath, ["-e", source], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let out = "";
  child.stdout?.setEncoding("utf8").on("data", chunk => (out += chunk));
  const port = await vi.waitFor(
    () => {
      const found = /PORT (\d+)/.exec(out);
      if (!found) throw new Error("the receiver has not started");
      return found[1];
    },
    { timeout: 10_000, interval: 20 }
  );
  return {
    endpoint: `http://127.0.0.1:${port}/`,
    child,
    bodies: () =>
      vi.waitFor(
        () => {
          const bodies = out
            .split("\n")
            .filter(line => line.startsWith("BODY "))
            .map(line => {
              const [, at, raw] = /^BODY (\d+) (.*)$/.exec(line) ?? [];
              return { at: Number(at), body: JSON.parse(raw ?? "") as unknown };
            });
          if (bodies.length === 0) throw new Error("nothing received yet");
          return bodies;
        },
        { timeout: 5000 }
      ),
  };
}

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill();
});

describe("sending before the process exits", () => {
  it("delivers the queued events from a process of its own", async () => {
    const receiver = await receiverProcess();
    started.push(receiver.child);
    const session = cliSession({ endpoint: receiver.endpoint });
    session.capture("command_run", run);

    session.flushBeforeExit();
    const returned = Date.now();

    // Arrived by the time the call returned: the wait was for the delivery.
    const bodies = await receiver.bodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.at).toBeLessThanOrEqual(returned);
    expect(bodies[0]?.body).toMatchObject({
      // An unreleased build's project (see build-stamp.test.ts).
      project: "test",
      batch: [
        {
          event: "command_run",
          distinct_id: MACHINE_ID,
          properties: { command: "migrate:status", exit_code: 1 },
        },
      ],
    });
  });

  it("waits no longer than the run's budget for a receiver that never answers", async () => {
    const receiver = await receiverProcess(true);
    started.push(receiver.child);
    const session = cliSession({ endpoint: receiver.endpoint, timeoutMs: 600 });
    session.capture("command_run", run);

    const before = performance.now();
    session.flushBeforeExit();
    const waited = performance.now() - before;

    // The process is killed at the budget; a little over it is the kill.
    expect(waited).toBeLessThan(1500);
    expect(await receiver.bodies()).toHaveLength(1);
  });

  it("hands on one request with the run's remaining time, and nothing when nothing is queued", () => {
    const requests: ExitRequest[] = [];
    const session = cliSession({
      endpoint: "http://127.0.0.1:9/",
      sendBeforeExit: (request: ExitRequest) => requests.push(request),
    });
    session.flushBeforeExit();
    expect(requests).toEqual([]);

    session.capture("command_run", run);
    session.flushBeforeExit();
    session.flushBeforeExit();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("http://127.0.0.1:9/batch/");
    expect(requests[0]?.timeoutMs).toBeLessThanOrEqual(2000);
    expect(requests[0]?.timeoutMs).toBeGreaterThan(1900);
    expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({
      batch: [{ event: "command_run" }],
    });
  });

  it("hands on no more than what is left once the run's 2 seconds are spent", async () => {
    const requests: ExitRequest[] = [];
    // Never answers, so the first flush spends the whole budget.
    const hang = vi.fn(() => new Promise<Response>(() => {}));
    const session = cliSession({
      timeoutMs: 50,
      fetch: hang as unknown as typeof fetch,
      sendBeforeExit: (request: ExitRequest) => requests.push(request),
    });
    session.capture("command_run", run);
    await session.flush();
    session.capture("command_run", run);
    session.flushBeforeExit();
    // A timer may fire a moment before its time, leaving a millisecond or
    // two: never more than that is handed on.
    expect(requests.every(request => request.timeoutMs <= 2)).toBe(true);
  });

  it("does nothing in a session that is off", () => {
    const requests: ExitRequest[] = [];
    const session = cliSession({
      env: { DO_NOT_TRACK: "1" },
      sendBeforeExit: (request: ExitRequest) => requests.push(request),
    });
    session.capture("command_run", run);
    session.flushBeforeExit();
    expect(requests).toEqual([]);
  });
});
