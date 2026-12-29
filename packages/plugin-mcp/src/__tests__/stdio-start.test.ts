/**
 * The stdio export's own start, with the adapter's real table:
 *
 * - while core says AI is turned off it refuses before anything is built or
 *   written: no operation is named, nothing reaches its output;
 * - with core at another version than the package it refuses the same way;
 * - otherwise it builds the door from the source handed to it, passing over
 *   every operation the table does not curate, and serves over the streams it
 *   was given, writing only protocol messages to its output; the coding tool's
 *   name is handed back once it connects, and closing the tool's end ends the
 *   server.
 *
 * What separates a correct start from a plausible broken one: a refusal that
 * comes after the tool list was built (`toolNameOf` called), or after the
 * server wrote to its output; a version check that compares the wrong pair;
 * and a server that leaves the connection open once the tool has gone.
 */
import { readFileSync } from "node:fs";

import { NextlyError } from "nextly/errors";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { AgentOperation, OperationSource } from "../engine";
import { startStdioServer } from "../stdio";

import { linesNotProtocol, pipeClient, stdioPipes } from "./stdio-streams";

const { version: PACKAGE_VERSION } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8")
) as { version: string };

/** A read core marks for agents on this machine that the table doesn't curate, as core's jobs are. */
const UNCURATED: AgentOperation = {
  id: "jobs.list",
  summary: "List background runs.",
  description: "Lists background runs.",
  input: z.object({}).strict(),
  output: z.object({}).strict(),
  level: "read",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local", "site", "chat"],
  chatExposed: true,
};

/** A source over `operations` that records every name asked for and every run. */
function recordingSource(operations: readonly AgentOperation[]) {
  const named: string[] = [];
  const runs: string[] = [];
  const source: OperationSource<{ person: string }> = {
    operations,
    toolNameOf: operation => {
      named.push(operation.id);
      return "list_jobs";
    },
    run: async operation => {
      runs.push(operation.id);
      return { result: {} };
    },
  };
  return { source, named, runs };
}

const logger = { error: () => {} };

describe("the stdio server's start", () => {
  it("refuses while AI is turned off, before anything is built or written", async () => {
    const pipes = stdioPipes();
    const { source, named } = recordingSource([UNCURATED]);
    const started = startStdioServer({
      coreVersion: PACKAGE_VERSION,
      aiTurnedOff: () => true,
      door: "local",
      source,
      caller: { person: "ada" },
      setupOnly: false,
      logger,
      input: pipes.input,
      output: pipes.output,
    });
    await expect(started).rejects.toSatisfy(
      error =>
        NextlyError.is(error) &&
        error.logContext?.reason === "mcp-stdio-ai-off" &&
        /AI is turned off/.test(error.publicMessage)
    );
    expect(named).toEqual([]);
    expect(pipes.written()).toBe("");
  });

  it("refuses with core at another version than the package", async () => {
    const pipes = stdioPipes();
    const { source, named } = recordingSource([UNCURATED]);
    await expect(
      startStdioServer({
        coreVersion: "0.0.1-other",
        aiTurnedOff: () => false,
        door: "local",
        source,
        caller: { person: "ada" },
        setupOnly: false,
        logger,
        input: pipes.input,
        output: pipes.output,
      })
    ).rejects.toSatisfy(
      error =>
        NextlyError.is(error) &&
        error.logContext?.reason === "mcp-stdio-version" &&
        error.publicMessage.includes(PACKAGE_VERSION) &&
        error.publicMessage.includes("0.0.1-other")
    );
    expect(named).toEqual([]);
    expect(pipes.written()).toBe("");
  });

  it("serves, passing over what the table doesn't curate, writing only protocol messages", async () => {
    const pipes = stdioPipes();
    const { source, named, runs } = recordingSource([UNCURATED]);
    const onClient = vi.fn();
    const door = await startStdioServer({
      coreVersion: PACKAGE_VERSION,
      aiTurnedOff: () => false,
      door: "local",
      source,
      caller: { person: "ada" },
      setupOnly: false,
      instructions: "Fixture instructions.",
      logger,
      input: pipes.input,
      output: pipes.output,
      onClient,
    });
    // The list was built from the source: the operation was named, then passed over.
    expect(named).toEqual(["jobs.list"]);
    expect(door.tools).toEqual([]);

    const client = await pipeClient(pipes, "fixture-coding-tool");
    expect(client.getServerVersion()).toMatchObject({
      name: "nextly",
      version: PACKAGE_VERSION,
    });
    expect(client.getInstructions()).toBe("Fixture instructions.");
    expect((await client.listTools()).tools).toEqual([]);
    await expect(
      client.callTool({ name: "list_jobs", arguments: {} })
    ).rejects.toThrow(/Unknown tool/);
    expect(runs).toEqual([]);
    expect(onClient).toHaveBeenCalledWith({
      name: "fixture-coding-tool",
      version: "1.0.0",
    });

    await client.close();
    await door.closed;
    const written = pipes.written();
    expect(written.length).toBeGreaterThan(0);
    expect(linesNotProtocol(written)).toEqual([]);
  });
});
