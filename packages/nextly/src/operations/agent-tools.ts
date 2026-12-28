/**
 * Which operations a door serves to agents as tools: the one rule, read by `nextly mcp`'s server
 * (`@nextlyhq/plugin-mcp`) when it builds a door's tools, and by `nextly agents setup` when it
 * writes the coding tools' rules for the tools that server serves.
 *
 * Core holds it because core owns the operations, their agent mark and their doors; the server,
 * which speaks MCP, stays the plugin's. Published as `nextly/agent-tools`, an entry of its own that
 * imports nothing, so the server reads the rule without loading the rest of core, and neither
 * reader keeps a copy.
 *
 * @module operations/agent-tools
 * @experimental
 */

/** What the rule reads of an operation: its agent mark, its doors, and the inputs read as secrets. */
export interface AgentToolCandidate<Door extends string> {
  readonly chatExposed: boolean;
  readonly doors: readonly Door[];
  readonly secretInputs?: readonly unknown[];
}

/**
 * @experimental Whether `door` serves `operation` to agents as a tool: marked for agents, run on
 * that door, and with no secret input, since a secret given in a chat stays in the chat's history
 * and in whatever the chat app keeps of it.
 */
export function servedOnDoor<Door extends string>(
  operation: AgentToolCandidate<Door>,
  door: Door
): boolean {
  return (
    operation.chatExposed &&
    operation.doors.includes(door) &&
    (operation.secretInputs ?? []).length === 0
  );
}
