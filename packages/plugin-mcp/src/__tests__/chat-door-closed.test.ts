/**
 * No endpoint serves the adapter's tools on the chat door, the one AI apps
 * reach a site by from outside. The operations behind the tools are marked for
 * that door, because the adapter serves only what is; this is what keeps the
 * mark from opening anything.
 *
 * - the endpoint, asked over the protocol, lists no tool the adapter built,
 *   and no call of a name in the adapter's table reaches one. The endpoint has
 *   tools of its own under some of those names, so what is compared is not the
 *   name but the tool: every tool the adapter builds takes `format` and
 *   answers for it in its own words, and none of the endpoint's own does;
 * - outside the engine, the plugin builds tools in one place, the stdio
 *   server, whose doors are this machine's and a saved site's;
 * - the two tools that save drafts are kept from this door by their own rows,
 *   whatever their operations' marks say, so a door built for it one day
 *   doesn't have them either.
 *
 * Each fails the day an endpoint serves them, which is not a mistake to put
 * right here but a decision a person makes first.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, Server } from "@modelcontextprotocol/server";
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { buildToolSet, TOOL_TABLE } from "../engine";
import { mcpPlugin } from "../plugin";

const A_PERSON_DECIDES =
  "The adapter's tools can now be reached on the chat door. A person decides that before outside apps can reach these tools: stop here and ask. Don't change this test to let it through.";

/** The names the adapter's table serves: those with an operation. */
const ADAPTER_TOOLS = TOOL_TABLE.filter(row => row.operation !== null).map(
  row => row.name
);

/** The input every tool the adapter builds takes, whatever its operation. */
const ADAPTER_INPUT = "format";

/** What a tool the adapter built says of a `format` that is none, before its operation runs. */
const ADAPTER_SAYS = 'Must be \\"concise\\" or \\"detailed\\".';

/** A tool as `tools/list` shows it, as far as this reads one. */
interface ListedTool {
  readonly name: string;
  readonly inputSchema: { readonly properties?: Record<string, unknown> };
}

/** The tools among `listed` that the adapter built, by name. */
const builtByAdapter = (listed: readonly ListedTool[]): string[] =>
  listed
    .filter(tool => tool.inputSchema.properties?.[ADAPTER_INPUT] !== undefined)
    .map(tool => tool.name);

/** The adapter's own tools for the chat door, over one operation its table names. */
const adapterToolSet = () =>
  buildToolSet<null>(
    {
      operations: [
        {
          id: "content.get",
          summary: "Show one entry",
          description: "Shows one entry.",
          input: z
            .object({ id: z.string(), richText: z.string().optional() })
            .strict(),
          output: z.object({ id: z.string() }),
          level: "read",
          effects: {
            destroys: false,
            idempotent: true,
            outside: false,
            spendsAi: false,
          },
          doors: ["chat"],
          chatExposed: true,
        },
      ],
      toolNameOf: () => "get_entry",
      run: () => Promise.reject(new Error("no call here reaches a run")),
    },
    { door: "chat" }
  );

/** What the endpoint answers `method`, as a connected app sends it. */
async function ask(method: string, params: object = {}) {
  const route = (
    mcpPlugin({ enabled: true, allowedHosts: ["cms.example.com"] }).contributes
      ?.routes ?? []
  ).find(each => each.method === "POST");
  if (!route) throw new Error("the endpoint contributes no POST route");
  const response = await route.handler(
    new Request("https://cms.example.com/admin/api/mcp", {
      method: "POST",
      headers: {
        host: "cms.example.com",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    // No tool runs here, so what a caller holds is never read.
    {} as PluginRouteContext
  );
  const text = await response.text();
  // JSON, or one server-sent event carrying it.
  const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
  return JSON.parse(data) as {
    result?: { tools?: ListedTool[]; isError?: boolean };
    error?: { message: string };
  };
}

const SRC = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** The plugin's own source files, the engine's and every test's aside, by their path under `src`. */
function doorFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      return item.name === "__tests__" || path === join(SRC, "engine")
        ? []
        : doorFiles(path);
    }
    return /\.tsx?$/.test(item.name) && !/\.test\.tsx?$/.test(item.name)
      ? [relative(SRC, path).split(sep).join("/")]
      : [];
  });
}

describe("the chat door", () => {
  it("tells a tool the adapter built from any other, by its definition and by what it answers", async () => {
    // The control of the two checks below: were the adapter's tools ever to lose the mark, they
    // would pass an endpoint that serves them.
    const server = new Server(
      { name: "adapter", version: "0.0.0" },
      { capabilities: {} }
    );
    adapterToolSet().serve(server, {
      caller: null,
      logger: { error: () => {} },
    });
    const [near, far] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "reader", version: "0.0.0" });
    await Promise.all([server.connect(far), client.connect(near)]);
    try {
      const { tools } = await client.listTools();
      expect(tools.map(tool => tool.name)).toEqual(["get_entry"]);
      expect(builtByAdapter(tools)).toEqual(["get_entry"]);
      for (const { name } of tools) {
        const answer = await client.callTool({
          name,
          arguments: { [ADAPTER_INPUT]: "nonsense" },
        });
        expect(JSON.stringify(answer), name).toContain(ADAPTER_SAYS);
      }
    } finally {
      await client.close();
    }
  });

  it("is served by no endpoint with the adapter's tools", async () => {
    // The controls: the table serves tools, and the endpoint lists its own.
    expect(ADAPTER_TOOLS).toContain("find_entries");
    const listed = (await ask("tools/list")).result?.tools ?? [];
    expect(listed.map(tool => tool.name)).toContain("submit_for_review");

    expect(builtByAdapter(listed), A_PERSON_DECIDES).toEqual([]);
  });

  it("is reached by no call of a name in the adapter's table", async () => {
    const own = ((await ask("tools/list")).result?.tools ?? []).map(
      tool => tool.name
    );
    for (const name of ADAPTER_TOOLS) {
      const called = JSON.stringify(
        await ask("tools/call", {
          name,
          arguments: { collection: "posts", [ADAPTER_INPUT]: "nonsense" },
        })
      );
      expect(called, A_PERSON_DECIDES).not.toContain(ADAPTER_SAYS);
      // A name of the endpoint's own is refused by that tool, which takes no such input; any
      // other is no tool here.
      expect(called, A_PERSON_DECIDES).toMatch(
        own.includes(name)
          ? /unrecognized keys?:.*\\"format\\"/i
          : /not found|unknown tool/i
      );
    }
  });

  it("has neither tool that saves drafts, whatever their operations' marks say", () => {
    const writes = [
      ["content.create", "create_draft"],
      ["content.update", "update_draft"],
    ] as const;
    const built = (door: "chat" | "local") =>
      buildToolSet<null>(
        {
          operations: writes.map(([id]) => ({
            id,
            summary: "Save a draft",
            description: "Saves a draft.",
            input: z
              .object({
                collection: z.string(),
                rev: z.string().optional(),
                replaceForGood: z.boolean().optional(),
              })
              .strict(),
            output: z.object({ saved: z.string() }),
            level: "draft" as const,
            effects: {
              destroys: false,
              idempotent: false,
              outside: true,
              spendsAi: false,
            },
            doors: ["chat" as const, "local" as const],
            chatExposed: true,
          })),
          toolNameOf: ({ id }) =>
            writes.find(([operation]) => operation === id)?.[1] ?? id,
          run: () => Promise.reject(new Error("no call here reaches a run")),
        },
        { door }
      );
    // The control: the same operations, on a coding tool's door.
    expect(built("local").tools.map(tool => tool.name)).toEqual(
      writes.map(([, name]) => name)
    );
    const chat = built("chat");
    expect(chat.tools, A_PERSON_DECIDES).toEqual([]);
    expect(chat.passedOver).toEqual(writes.map(([id]) => id));
  });

  it("is a door no part of the plugin builds the adapter's tools for", () => {
    const building = doorFiles().filter(file =>
      /\bbuildToolSet\s*\(/.test(readFileSync(join(SRC, file), "utf8"))
    );
    expect(building, A_PERSON_DECIDES).toEqual(["stdio/index.ts"]);
    // The stdio server's doors, as its type names them.
    expect(
      readFileSync(join(SRC, "stdio/serve.ts"), "utf8"),
      A_PERSON_DECIDES
    ).toContain('export type StdioDoorName = "local" | "site";');
  });
});
