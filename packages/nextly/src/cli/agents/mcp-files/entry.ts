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

/** An argument of a Nextly entry, this release's or an earlier one's: nothing a person chose. */
const NEXTLY_ARGUMENT = /^(?:--no|--yes|-y|mcp|nextly(?:@[\w.+-]+)?)$/;

/**
 * What an entry already in a file runs, as a plan line shows it before Nextly changes it. A
 * Nextly entry (`npx --no nextly@<version> mcp`, `npx nextly mcp`, a `--config` path) is shown
 * whole; any other is shown by its program alone, since its arguments may carry a credential
 * (`--token <secret>`), and the plan is printed, written by `--json` and logged by an upgrade.
 */
export function previousEntryText(
  command: string,
  args: readonly string[]
): string {
  const nextlys = args.every(
    (arg, i) =>
      NEXTLY_ARGUMENT.test(arg) ||
      args[i - 1] === "--config" ||
      arg === "--config"
  );
  if (command === MCP_ENTRY_COMMAND && nextlys) {
    return [command, ...args].join(" ").trim();
  }
  const program = command.trim() === "" ? "another command" : command;
  return args.length === 0 ? program : `${program} (its arguments not shown)`;
}
