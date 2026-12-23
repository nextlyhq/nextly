/**
 * The MCP server entry Nextly writes into each coding tool's project file: a stdio server named
 * `nextly` that runs the project's own installed `nextly mcp`.
 *
 * `npx --no nextly mcp`. npx runs the `nextly` bin the project installed, found from the folder
 * the coding tool starts in or any folder above it, so a session started in a subfolder still
 * reaches it. `--no` keeps npx from installing anything: without it npx assumes yes when there is
 * no terminal to ask, as there never is for a server a coding tool starts, and would fetch and run
 * the newest `nextly` from the registry wherever the project lacks one. With it, a project without
 * the package gets npx's refusal instead (npm 11: "npx canceled due to missing packages and no YES
 * option"). `npx` is the one command name the three tools start alike on macOS, Linux and Windows.
 *
 * @module cli/agents/mcp-files/entry
 * @experimental
 */

/** The server's name in every coding tool's MCP file. */
export const NEXTLY_SERVER = "nextly";

/** The program the entry starts. */
export const MCP_ENTRY_COMMAND = "npx";

/** Its arguments: the project's own `nextly`, never installed on the way. */
export const MCP_ENTRY_ARGS: readonly string[] = Object.freeze([
  "--no",
  "nextly",
  "mcp",
]);

/** The entry as a person reads it. */
export const MCP_ENTRY_TEXT: string = [
  MCP_ENTRY_COMMAND,
  ...MCP_ENTRY_ARGS,
].join(" ");

/** The keys of a JSON server entry Nextly owns: the rest of the entry (an `env`, say) is the person's. */
export interface JsonServerEntry {
  readonly type: "stdio";
  readonly command: string;
  readonly args: readonly string[];
}

/** The entry for a JSON MCP file (`.mcp.json`, `.cursor/mcp.json`). */
export function jsonServerEntry(): JsonServerEntry {
  return {
    type: "stdio",
    command: MCP_ENTRY_COMMAND,
    args: [...MCP_ENTRY_ARGS],
  };
}
