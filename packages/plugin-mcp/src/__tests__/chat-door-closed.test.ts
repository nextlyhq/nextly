/**
 * No endpoint serves the adapter's tools on the chat door, the one AI apps
 * reach a site by from outside. The operations behind the tools are marked for
 * that door, because the adapter serves only what is; this is what keeps the
 * mark from opening anything.
 *
 * - the endpoint, asked over the protocol, lists none of the names the
 *   adapter's table serves, and answers a call of one as an unknown tool;
 * - outside the engine, the plugin builds tools in one place, the stdio
 *   server, whose doors are this machine's and a saved site's.
 *
 * Each fails the day an endpoint serves them, which is not a mistake to put
 * right here but a decision a person makes first.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { TOOL_TABLE } from "../engine";
import { mcpPlugin } from "../plugin";

const A_PERSON_DECIDES =
  "The adapter's tools can now be reached on the chat door. A person decides that before outside apps can reach these tools: stop here and ask. Don't change this test to let it through.";

/** The names the adapter's table serves: those with an operation. */
const ADAPTER_TOOLS = TOOL_TABLE.filter(row => row.operation !== null).map(
  row => row.name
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
    result?: { tools?: { name: string }[]; isError?: boolean };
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
  it("is served by no endpoint with the adapter's tools", async () => {
    // The controls: the table serves tools, and the endpoint lists its own.
    expect(ADAPTER_TOOLS).toContain("find_entries");
    const listed = ((await ask("tools/list")).result?.tools ?? []).map(
      tool => tool.name
    );
    expect(listed).toContain("submit_for_review");

    expect(
      listed.filter(name => ADAPTER_TOOLS.includes(name)),
      A_PERSON_DECIDES
    ).toEqual([]);
    for (const name of ADAPTER_TOOLS) {
      const called = await ask("tools/call", {
        name,
        arguments: { collection: "posts" },
      });
      expect(JSON.stringify(called), A_PERSON_DECIDES).toMatch(
        /not found|unknown tool/i
      );
    }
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
