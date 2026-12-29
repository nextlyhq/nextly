/**
 * `nextly completion bash|zsh|fish|powershell`: prints the shell's completion script, with the line
 * that installs it in its header (`completion-scripts.ts`).
 *
 * The script asks the `nextly` that printed it for its answers on each Tab press, at the absolute
 * path this run was started from: Node's own path, the arguments Node was given, and the CLI
 * entry's real path. Fixed here, so the script never finds `nextly` through the folder a Tab is
 * pressed in, nor a project's own copy of it.
 *
 * Project work that reads nothing: no configuration, no database, no site.
 *
 * @module operations/core/discover/completion
 * @experimental
 */
import { realpathSync } from "node:fs";

import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import { defineOperation } from "../../definition";

import { READS_ONLY } from "./commands";
import { COMPLETION_SHELLS, completionScript } from "./completion-scripts";

const INPUT = z.object({
  shell: z
    .enum(COMPLETION_SHELLS)
    .describe(
      "The shell to print the script for: bash, zsh, fish or powershell"
    ),
});

const OUTPUT = z.object({
  shell: z.enum(COMPLETION_SHELLS),
  /** The line that installs the script, which its header also gives. */
  install: z.string(),
  script: z.string(),
});

/**
 * How the script runs this `nextly` again: Node, Node's own arguments, and the entry's real path,
 * so a link or a package manager's shim on the way leads to the same file.
 */
function thisCommand(): string[] {
  const entry = process.argv[1];
  if (entry === undefined || entry === "") {
    throw NextlyError.invalidInput({
      message:
        "Can't write a completion script: this process wasn't started from a nextly entry file to point it at.",
      logContext: { reason: "completion-no-entry" },
    });
  }
  return [process.execPath, ...process.execArgv, realpathSync(entry)];
}

export const completionOperation = defineOperation({
  id: "completion",
  version: 1,
  command: ["completion"],
  aliases: [],
  summary: "Print a completion script for bash, zsh, fish or PowerShell",
  description:
    "Prints a completion script for the shell named, with the line that installs it at its top. On each Tab press the script asks this nextly, at the path it was printed from, for the command words and flags that may come next, and treats each answer as a plain word. It completes core's commands; it reads no project configuration, opens no database and changes nothing.",
  input: INPUT,
  output: OUTPUT,
  level: "read",
  showsSiteData: false,
  effects: READS_ONLY,
  doors: ["local"],
  permission: {
    kind: "project",
    reason:
      "Prints a script made from Nextly's own command list; reads no project file and no site's data, and writes nothing.",
  },
  dryRun: false,
  long: false,
  positional: ["shell"],
  examples: [
    { summary: "The bash script", input: { shell: "bash" } },
    { summary: "The zsh script", input: { shell: "zsh" } },
    { summary: "The fish script", input: { shell: "fish" } },
    { summary: "The PowerShell script", input: { shell: "powershell" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: (_context, input) =>
    Promise.resolve({
      shell: input.shell,
      ...completionScript(input.shell, thisCommand()),
    }),
  // The script itself, so `nextly completion bash > file` writes a file the shell can source.
  text: result => result.script.replace(/\n$/, "").split("\n"),
});
