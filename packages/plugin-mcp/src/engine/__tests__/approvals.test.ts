/**
 * What the adapter does with operations that wait for a person's yes on the
 * site's approval page: the AI-app door serves none of them, one forced onto
 * it is refused before it runs, the AI app's own approval box never counts,
 * and on the doors that do serve them, their tools carry Claude Code's
 * "requires user interaction" flag. The expected sets are written out by
 * hand rather than computed by the code under test.
 */
import type { Client } from "@modelcontextprotocol/client";
import { highestLevel } from "nextly/agent-tools";
import { afterEach, describe, expect, it } from "vitest";

import type { Door, OperationSource } from "../operation";
import { toolSetWithTable, type ToolSet } from "../tool-set";

import {
  connectedClient,
  FIXTURE_OPERATIONS,
  FIXTURE_TABLE,
  fixtureSource,
  fixtureToolSet,
  type FixtureCaller,
} from "./fixtures";

/** The fixture tools whose operation can reach `critical`, by declaration or a raise rule. */
const WAITS_FOR_THE_PAGE = ["purge_things", "run_webhook", "update_published"];

/** The key Claude Code reads in a tool's `_meta`. */
const FLAG = "anthropic/requiresUserInteraction";

type Connected = Awaited<ReturnType<typeof connectedClient>>;
const open: Connected[] = [];

async function connect(
  ...args: Parameters<typeof connectedClient>
): Promise<Connected> {
  const connected = await connectedClient(...args);
  open.push(connected);
  return connected;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map(connected => connected.close()));
});

/** The chat door's tools over a source that records every operation it runs. */
function recordedChatTools(ran: string[]): ToolSet<FixtureCaller> {
  const source = fixtureSource();
  const recording: OperationSource<FixtureCaller> = {
    ...source,
    run: (operation, input, caller) => {
      ran.push(operation.id);
      return source.run(operation, input, caller);
    },
  };
  return toolSetWithTable(recording, { door: "chat" }, FIXTURE_TABLE);
}

/** A refusal's error, as the answer's structured content carries it; fails when the call was answered instead. */
function errorOf(result: { structuredContent?: unknown }): {
  code: string;
  message: string;
  next: string;
} {
  const error = (
    result.structuredContent as
      | { error?: { code: string; message: string; next: string } }
      | undefined
  )?.error;
  expect(
    error,
    `expected a refusal, but the call was answered: ${JSON.stringify(result.structuredContent)}`
  ).toBeDefined();
  return error as { code: string; message: string; next: string };
}

describe("the AI-app door serves nothing that needs the approval page", () => {
  it("builds no tool whose operation can reach critical, though the list marks some for it", () => {
    // The list does put such operations on the chat door, so an empty
    // answer below is the door's doing, not a list without any.
    const marked = FIXTURE_OPERATIONS.filter(
      operation =>
        operation.chatExposed &&
        operation.doors.includes("chat") &&
        highestLevel(operation) === "critical"
    ).map(operation => operation.id);
    expect(marked.sort()).toEqual([
      "published.update",
      "things.purge",
      "webhooks.run",
    ]);

    const onChat = fixtureToolSet().tools;
    expect(
      onChat
        .filter(tool => highestLevel(tool.operation) === "critical")
        .map(tool => tool.name)
    ).toEqual([]);
    // The site's command door, where the page can be reached, serves them.
    const onSite = fixtureToolSet({}, "site").tools.map(tool => tool.name);
    expect(onSite).toEqual(expect.arrayContaining(WAITS_FOR_THE_PAGE));
  });

  it("leaves them out of tools/list", async () => {
    const { client } = await connect(recordedChatTools([]));
    const names = (await client.listTools()).tools.map(tool => tool.name);
    for (const name of WAITS_FOR_THE_PAGE) expect(names).not.toContain(name);
    expect(names).toContain("get_thing");
  });

  it("refuses a call to one forced onto it, naming the admin and the CLI, and runs nothing", async () => {
    const ran: string[] = [];
    const { client } = await connect(recordedChatTools(ran));
    for (const name of WAITS_FOR_THE_PAGE) {
      const answer = await client.callTool({ name, arguments: { id: "1" } });
      expect(answer.isError, name).toBe(true);
      const error = errorOf(answer);
      expect(error.code, name).toBe("FORBIDDEN");
      expect(error.message, name).toMatch(/approval/);
      expect(error.next, name).toMatch(/admin/);
      expect(error.next, name).toMatch(/`nextly` CLI/);
    }
    expect(ran).toEqual([]);
    // The same client and source run a tool the door does serve.
    await client.callTool({ name: "get_thing", arguments: { id: "1" } });
    expect(ran).toEqual(["things.get"]);
  });

  it("refuses one by an old name too", async () => {
    const ran: string[] = [];
    const source = fixtureSource();
    const renamedCritical = {
      ...source.operations.find(operation => operation.id === "webhooks.run")!,
      toolNameAliases: [
        { name: "run_old_webhook", addedIn: "1.2.0", removableFrom: "1.3.0" },
      ],
    };
    const recording: OperationSource<FixtureCaller> = {
      ...source,
      operations: [renamedCritical],
      run: (operation, input, caller) => {
        ran.push(operation.id);
        return source.run(operation, input, caller);
      },
    };
    const { client } = await connect(
      toolSetWithTable(recording, { door: "chat" }, FIXTURE_TABLE)
    );
    const answer = await client.callTool({
      name: "run_old_webhook",
      arguments: { id: "1" },
    });
    expect(errorOf(answer).code).toBe("FORBIDDEN");
    expect(ran).toEqual([]);
  });

  it("answers a caller who may not use one as for a tool that doesn't exist", async () => {
    const ran: string[] = [];
    const { client } = await connect(recordedChatTools(ran), {
      allows: operation => operation.id !== "webhooks.run",
    });
    const hidden = await client
      .callTool({ name: "run_webhook", arguments: { id: "1" } })
      .catch((error: unknown) => error);
    const missing = await client
      .callTool({ name: "run_nothing", arguments: { id: "1" } })
      .catch((error: unknown) => error);
    expect(String(hidden)).toMatch(/Unknown tool\./);
    expect(String(hidden).replace("run_webhook", "")).toBe(
      String(missing).replace("run_nothing", "")
    );
    // One this caller may use gets the approval refusal instead.
    const purge = await client.callTool({
      name: "purge_things",
      arguments: { id: "1" },
    });
    expect(errorOf(purge).code).toBe("FORBIDDEN");
    expect(ran).toEqual([]);
  });
});

describe("the AI app's own approval box never counts", () => {
  it("never asks the app, and an app that would accept changes nothing", async () => {
    const ran: string[] = [];
    let asked = 0;
    const { client, server } = await connect(
      recordedChatTools(ran),
      {},
      {
        capabilities: { elicitation: { form: {} } },
        prepare: (fixtureClient: Client) => {
          fixtureClient.setRequestHandler("elicitation/create", () => {
            asked++;
            return { action: "accept", content: { confirm: true } };
          });
        },
      }
    );
    for (const name of WAITS_FOR_THE_PAGE) {
      const answer = await client.callTool({ name, arguments: { id: "1" } });
      expect(errorOf(answer).code, name).toBe("FORBIDDEN");
    }
    expect(asked).toBe(0);
    expect(ran).toEqual([]);

    // The client's box is wired, and says "accept" when a server does ask.
    const yes = await server.elicitInput({
      mode: "form",
      message: "Run it?",
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean" } },
      },
    });
    expect(yes.action).toBe("accept");
    expect(asked).toBe(1);
  });
});

describe("Claude Code's requires-user-interaction flag", () => {
  /** Whether each fixture tool waits for the approval page, by the kind of operation behind it. */
  const BY_KIND: Readonly<Record<string, boolean>> = {
    // Runs without asking: reads, drafts and changes undo can put back.
    get_thing: false,
    get_raised: false,
    get_summary: false,
    create_draft: false,
    update_draft: false,
    update_thing: false,
    delete_thing: false,
    // Waits for the page: critical, declared or reached by a raise rule.
    run_webhook: true,
    purge_things: true,
    update_published: true,
  };

  /** Each fixture tool of `door` named in `BY_KIND`, with whether it carries the flag. */
  function flags(door: Door): Record<string, boolean> {
    return Object.fromEntries(
      fixtureToolSet({}, door)
        .tools.filter(tool => tool.name in BY_KIND)
        .map(tool => [tool.name, tool.definition._meta?.[FLAG] === true])
    );
  }

  it("is set on exactly the tools that wait for the approval page, on a live site's doors", () => {
    expect(flags("site")).toEqual(BY_KIND);
    expect(flags("deploy")).toEqual(BY_KIND);
  });

  it("is set on no tool on this machine, where nothing waits for the page", () => {
    expect(flags("local")).toEqual(
      Object.fromEntries(Object.keys(BY_KIND).map(name => [name, false]))
    );
  });

  it("is the only thing in a flagged tool's _meta, and an unflagged tool has none", () => {
    for (const tool of fixtureToolSet({}, "site").tools) {
      if (WAITS_FOR_THE_PAGE.includes(tool.name)) {
        expect(tool.definition._meta, tool.name).toEqual({ [FLAG]: true });
      } else {
        expect(tool.definition._meta, tool.name).toBeUndefined();
      }
    }
  });

  it("reaches the client in tools/list", async () => {
    const { client } = await connect(fixtureToolSet({}, "site"));
    const { tools } = await client.listTools();
    const flagOf = (name: string): unknown =>
      tools.find(tool => tool.name === name)?._meta?.[FLAG];
    expect(flagOf("run_webhook")).toBe(true);
    expect(flagOf("update_published")).toBe(true);
    expect(flagOf("update_thing")).toBeUndefined();
  });
});
