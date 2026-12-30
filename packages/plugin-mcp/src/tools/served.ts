/**
 * Every tool the endpoint serves, registered in one place, and their names as
 * the registrations themselves give them.
 *
 * @module tools/served
 */
import { McpServer } from "@modelcontextprotocol/server";
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";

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

/**
 * The name of every tool the endpoint serves, read off the registrations, so a
 * tool added to them is here as well. The same for every caller: `caller` only
 * lends the registrations their shape, and nothing of it is read or kept.
 */
export function servedToolNames(
  caller: PluginRouteContext
): ReadonlySet<string> {
  const names = new Set<string>();
  const server = new McpServer({ name: "nextly", version: "0.0.0" });
  // Narrowed to what is used of it: its own type infers each tool's input and
  // answer, and no tool registered here is ever called.
  const register: (
    name: string,
    config: object,
    work: () => never
  ) => ReturnType<McpServer["registerTool"]> = server.registerTool.bind(server);
  server.registerTool = (name: string, config: object) => {
    names.add(name);
    return register(name, config, () => {
      throw new Error("@nextlyhq/plugin-mcp: this server answers no call");
    });
  };
  registerTools(server, caller);
  return names;
}
