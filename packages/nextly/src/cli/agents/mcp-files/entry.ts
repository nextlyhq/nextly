/**
 * The MCP server entry Nextly writes into each coding tool's project file: a stdio server named
 * `nextly` that runs the project's own installed `nextly mcp`.
 *
 * `npx --no nextly@<the project's version> mcp`:
 * - npx runs the `nextly` the project installed, found from the folder the coding tool starts in
 *   or any folder above it, so a session started in a subfolder still reaches it;
 * - `--no` keeps npx from installing anything. Without it npx assumes yes when there is no
 *   terminal to ask, as there never is for a server a coding tool starts, and would fetch and run
 *   the newest `nextly` from the registry wherever the project lacks one;
 * - the version keeps npx to the project's own `nextly`. Given only a name, npx runs a `nextly`
 *   installed globally when the project has none (a coding tool started outside the project, or
 *   before its packages are installed); given the version, it runs only that version, the
 *   project's, and otherwise refuses (npm 11: "npx canceled due to missing packages and no YES
 *   option"). `nextly upgrade` brings the version up to date when it moves the packages.
 *
 * `npx` is the one command name the three tools start alike on macOS, Linux and Windows.
 *
 * Where setup was given a configuration file (`--config`), the entry passes it on to `nextly mcp`,
 * as a path from the project folder, the folder a coding tool starts a project's servers in: a
 * configuration outside the places Nextly looks by itself is otherwise never found.
 *
 * @module cli/agents/mcp-files/entry
 * @experimental
 */

/** The server's name in every coding tool's MCP file. */
export const NEXTLY_SERVER = "nextly";

/** The program the entry starts. */
export const MCP_ENTRY_COMMAND = "npx";

/** What an entry starts: the project's `nextly` at its version, with the configuration file setup was given. */
export interface EntryTarget {
  /** The project's version of `nextly`, which the entry pins. */
  readonly version: string;
  /** The configuration file, from the project folder with `/` between its parts; absent for Nextly's own search. */
  readonly config?: string;
}

/** Its arguments: the project's own `nextly` at its version, never installed on the way. */
export function entryArgs(target: EntryTarget): readonly string[] {
  return [
    "--no",
    `nextly@${target.version}`,
    "mcp",
    ...(target.config === undefined ? [] : ["--config", target.config]),
  ];
}

/** The entry as a person reads it. */
export function entryText(target: EntryTarget): string {
  return [MCP_ENTRY_COMMAND, ...entryArgs(target)].join(" ");
}

/** The keys of a JSON server entry Nextly owns: the rest of the entry (an `env`, say) is the person's. */
export interface JsonServerEntry {
  readonly type: "stdio";
  readonly command: string;
  readonly args: readonly string[];
}

/** The entry for a JSON MCP file (`.mcp.json`, `.cursor/mcp.json`). */
export function jsonServerEntry(target: EntryTarget): JsonServerEntry {
  return {
    type: "stdio",
    command: MCP_ENTRY_COMMAND,
    args: [...entryArgs(target)],
  };
}
