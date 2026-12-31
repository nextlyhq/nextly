/**
 * Every tool the endpoint serves, registered in one place, and the names of the
 * inputs each declares: what a record of a call may name, since a caller can
 * send any name it likes, and what the admin's pages say of an app's levels
 * (`what-they-do.ts`).
 *
 * @module tools/served
 */
import { McpServer } from "@modelcontextprotocol/server";
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { registerInitialContext } from "./initial-context";
import { registerWorkflowTools } from "./workflows";

/** Register every tool on a server built for one caller. */
export function registerTools(
  server: McpServer,
  caller: PluginRouteContext
): void {
  registerInitialContext(server, caller);
  registerWorkflowTools(server, caller);
}

/** The top-level names an input schema declares, as the caller sends them. */
function namesIn(schema: unknown): ReadonlySet<string> {
  if (!(schema instanceof z.ZodType)) return new Set();
  const { properties } = z.toJSONSchema(schema, { io: "input" });
  return new Set(Object.keys(properties ?? {}));
}

let known: ReadonlyMap<string, ReadonlySet<string>> | undefined;

/**
 * Each served tool by name, with the inputs it declares: read off the
 * registrations themselves, so a tool added to them is here as well. The same
 * for every caller, so `caller` only lends the registrations their shape, and
 * nothing of it is kept.
 */
export function declaredInputs(
  caller: PluginRouteContext
): ReadonlyMap<string, ReadonlySet<string>> {
  if (known !== undefined) return known;
  const inputs = new Map<string, ReadonlySet<string>>();
  const server = new McpServer({ name: "nextly", version: "0.0.0" });
  // Narrowed to what is used of it, as `answerEveryToolWith` narrows it.
  const register: (
    name: string,
    config: object,
    work: () => never
  ) => ReturnType<McpServer["registerTool"]> = server.registerTool.bind(server);
  server.registerTool = (name: string, config: object) => {
    inputs.set(name, namesIn("inputSchema" in config && config.inputSchema));
    return register(name, config, () => {
      throw new Error("@nextlyhq/plugin-mcp: this server answers no call");
    });
  };
  registerTools(server, caller);
  known = inputs;
  return inputs;
}
