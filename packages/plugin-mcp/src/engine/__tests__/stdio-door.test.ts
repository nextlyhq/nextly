/**
 * The local door served over stdio, on the fixture operations and the fixture
 * table, through the same code the stdio export serves core's tools with
 * (`stdio/serve.ts`). No core operation is curated yet, so the fixture table
 * stands in for the adapter's own; everything past the table is the real door.
 *
 * - a read and a draft write over the two pipes, each run handed the door's
 *   caller unchanged, and every line written to the output a protocol message;
 * - before the site has an administrator, only `get_initial_context` is
 *   listed, and a call to any other tool is refused as unknown, its run never
 *   reached;
 * - the local door serves the AI-app door's tools with the same definitions,
 *   and on top of them only the writes the local rules allow: those that wait
 *   for the approval page on a live site, and those marked for this machine
 *   alone.
 *
 * What separates a correct door from a plausible broken one: a run handed some
 * other caller, or none; a setup-only filter applied to the list but not to
 * calls; anything but a protocol message on the output; and a local door whose
 * shared tools differ from the AI-app door's.
 */
import { describe, expect, it } from "vitest";

import {
  linesNotProtocol,
  pipeClient,
  stdioPipes,
} from "../../__tests__/stdio-streams";
import { serveToolSet, SETUP_TOOL_NAME } from "../../stdio/serve";
import type { AgentOperation, Door, OperationSource } from "../operation";
import { toolListSnapshot } from "../snapshot";
import { toolSetWithTable } from "../tool-set";

import {
  FIXTURE_NAMES,
  FIXTURE_OPERATIONS,
  FIXTURE_TABLE,
  KIND_OPERATIONS,
  runFixture,
  type FixtureCaller,
} from "./fixtures";

/** The site's "start here" tool, as a fixture: a read on every agent door. */
const SITE_CONTEXT: AgentOperation = {
  ...KIND_OPERATIONS.get_thing!,
  id: "site.context",
  summary: "Get the initial context.",
};

const NAMES = new Map(FIXTURE_NAMES).set(SITE_CONTEXT.id, SETUP_TOOL_NAME);
const TABLE = [
  ...FIXTURE_TABLE,
  { name: SETUP_TOOL_NAME, operation: SITE_CONTEXT.id },
];
const OPERATIONS = [...FIXTURE_OPERATIONS, SITE_CONTEXT];

/** A fixture source that records the caller each run was handed. */
function recordingSource() {
  const runs: { operation: string; caller: FixtureCaller }[] = [];
  const source: OperationSource<FixtureCaller> = {
    operations: OPERATIONS,
    toolNameOf: operation => NAMES.get(operation.id) ?? operation.id,
    run: (operation, input, caller) => {
      runs.push({ operation: operation.id, caller });
      return runFixture(operation, input);
    },
  };
  return { source, runs };
}

/** The door's tools over stdio, for `caller`, setup-only or not. */
async function served(setupOnly: boolean) {
  const { source, runs } = recordingSource();
  const tools = toolSetWithTable(source, { door: "local" }, TABLE);
  const pipes = stdioPipes();
  const door = await serveToolSet(tools, {
    version: "0.0.0-fixture",
    caller: { person: "ada" },
    toolNameOf: source.toolNameOf,
    setupOnly,
    logger: { error: () => {} },
    input: pipes.input,
    output: pipes.output,
  });
  const client = await pipeClient(pipes);
  return { door, client, pipes, runs };
}

describe("the local door over stdio", () => {
  it("runs a read and a draft write as the door's caller, writing only protocol messages", async () => {
    const { door, client, pipes, runs } = await served(false);
    const read = await client.callTool({
      name: "find_entries",
      arguments: { collection: "posts" },
    });
    expect(read.isError).not.toBe(true);
    const write = await client.callTool({
      name: "create_draft",
      arguments: { id: "draft-1" },
    });
    expect(write.isError).not.toBe(true);
    expect(write.structuredContent).toMatchObject({
      id: "draft-1",
      done: true,
    });
    expect(runs).toEqual([
      { operation: "entries.find", caller: { person: "ada" } },
      { operation: "drafts.create", caller: { person: "ada" } },
    ]);
    await client.close();
    await door.closed;
    expect(linesNotProtocol(pipes.written())).toEqual([]);
  });

  it("offers no notice of a changed tool list, which is fixed when the door starts", async () => {
    const { door, client } = await served(false);
    expect(client.getServerCapabilities()?.tools).toEqual({
      listChanged: false,
    });
    await client.close();
    await door.closed;
  });

  it("serves only get_initial_context before an administrator exists", async () => {
    const { door, client, runs } = await served(true);
    expect(door.tools).toEqual([SETUP_TOOL_NAME]);
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([
      SETUP_TOOL_NAME,
    ]);
    await expect(
      client.callTool({ name: "create_draft", arguments: { id: "draft-1" } })
    ).rejects.toThrow(/Unknown tool/);
    // The control: the setup tool itself runs.
    const context = await client.callTool({
      name: SETUP_TOOL_NAME,
      arguments: { id: "here" },
    });
    expect(context.isError).not.toBe(true);
    expect(runs.map(run => run.operation)).toEqual(["site.context"]);
    await client.close();
    await door.closed;
  });

  it("serves the AI-app door's tools unchanged, adding only what the local rules allow", () => {
    const { source } = recordingSource();
    const snapshot = (door: Door) =>
      JSON.parse(
        toolListSnapshot(toolSetWithTable(source, { door }, TABLE))
      ) as { tools: { name: string }[] };
    const local = snapshot("local").tools;
    const chat = snapshot("chat").tools;
    const chatNames = new Set(chat.map(tool => tool.name));
    expect(local.filter(tool => chatNames.has(tool.name))).toEqual(chat);
    // And each shared tool's entry in `tools/list` itself, the definition a client is sent, so
    // the comparison is of what is served rather than of the fields the snapshot reads.
    const listed = (door: Door) =>
      toolSetWithTable(source, { door }, TABLE).tools.map(
        tool => tool.definition
      );
    const chatListed = listed("chat");
    expect(listed("local").filter(tool => chatNames.has(tool.name))).toEqual(
      chatListed
    );
    expect(chatListed.length).toBeGreaterThan(0);
    const extra = local
      .map(tool => tool.name)
      .filter(name => !chatNames.has(name))
      .sort();
    expect(extra).toEqual([
      // Marked for agents on this machine only.
      "get_local_only",
      // Each can wait for the approval page on a live site, so the AI-app
      // door withholds it; on this machine nothing waits for it.
      "purge_things",
      "run_webhook",
      "update_published",
    ]);
  });
});
