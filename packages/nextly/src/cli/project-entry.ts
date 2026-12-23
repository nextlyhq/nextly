/**
 * Commands that work from the root of a project `nextly agents setup` set up, entered before the
 * run reads its environment files.
 *
 * A coding tool starts its servers from whichever folder it was opened in, so `nextly mcp` may
 * start in a folder inside the project. A command declared here then moves to the project's root,
 * the folder holding Nextly's record (`.nextly-agents.json`, beside the entries it wrote), before
 * anything is read: its environment files, its configuration, a relative database path and an
 * entry's `--config`, which names the file from the root, are all read from there. `--cwd` still
 * decides where it is given, and a folder with no record above it is taken as it is.
 *
 * @module cli/project-entry
 * @experimental
 */
import { resolve } from "node:path";

import type { Command } from "commander";

/** The commands declared to enter the set-up project's root. */
const entering = new WeakSet<Command>();

/** Declares that `command` works from the root of a project Nextly set up; answers `command`. */
export function entersSetUpProject(command: Command): Command {
  entering.add(command);
  return command;
}

/**
 * Enters the set-up project's root for `action`, run by `program`: where `action` was declared
 * to, `--cwd` was not given, and a folder above holds Nextly's record. Run before the environment
 * files are read.
 */
export async function enterSetUpProject(
  program: Command,
  action: Command
): Promise<void> {
  if (!entering.has(action)) return;
  if (program.getOptionValueSource("cwd") === "cli") return;
  const { folderWithRecord } = await import("./agents-setup/drift");
  const here = process.cwd();
  const root = folderWithRecord(here);
  if (root === undefined || root === resolve(here)) return;
  process.chdir(root);
  program.setOptionValueWithSource("cwd", root, "implied");
}
