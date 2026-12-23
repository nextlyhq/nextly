/**
 * The invocations the CLI answers from itself alone, read from the program's
 * own command list, so a command is covered by being defined. Shared by the
 * test that holds them to reading nothing and the script that times them.
 */
import type { Command } from "commander";

import { builtOperationOf } from "../../render/build";

/** A command the program does not define, which it refuses before any action. */
export const UNKNOWN_COMMAND = "no-such-command";

/** Every command under `command`, as the words that name it on the command line. */
export function commandPaths(
  command: Command,
  prefix: string[] = []
): string[][] {
  return command.commands.flatMap(child => {
    const path = [...prefix, child.name()];
    return [path, ...commandPaths(child, path)];
  });
}

/**
 * Whether `command` comes from the operation list: a command built for an operation, or a group
 * the list made that leads only to such commands. Its kind, flags and exit codes come from the
 * operation's declaration, which the list's own tests hold.
 */
function fromTheList(command: Command): boolean {
  if (builtOperationOf(command) !== undefined) return true;
  return command.commands.length > 0 && command.commands.every(fromTheList);
}

/** Every command under `program` still registered by hand, as `commandPaths` lists them. */
export function handRegisteredPaths(program: Command): string[][] {
  return commandPaths(program).filter(
    path => !fromTheList(commandAt(program, path))
  );
}

/** The command `path` names under `program`, as `commandPaths` lists it. */
export function commandAt(program: Command, path: readonly string[]): Command {
  let command = program;
  for (const name of path) {
    const child = command.commands.find(each => each.name() === name);
    if (child === undefined) {
      throw new Error(`no command "${path.join(" ")}"`);
    }
    command = child;
  }
  return command;
}

/**
 * The completion requests a shell's script sends on a Tab press (`cli/render/completion-hook.ts`):
 * a new word after `nextly` alone, and a word started after a global flag's value. Answered from
 * the program alone, as help is.
 */
const COMPLETION_REQUESTS: readonly (readonly string[])[] = [
  ["__complete", "bash", "--current=", "--"],
  ["__complete", "zsh", "--current=sit", "--", "--cwd", "."],
];

/**
 * `--version` and `version` (with and without `--json`), `--help`, an unknown command (alone and asked for
 * its help), every command's `--help`, and the completion requests, each as
 * the arguments after `nextly`.
 */
export function answerOnlyInvocations(program: Command): string[][] {
  return [
    ["--version"],
    ["version"],
    ["version", "--json"],
    ["--help"],
    [UNKNOWN_COMMAND],
    [UNKNOWN_COMMAND, "--help"],
    ...commandPaths(program).map(path => [...path, "--help"]),
    ...COMPLETION_REQUESTS.map(request => [...request]),
  ];
}

/**
 * Why `run` is not the answer `args` asks for, or `undefined` when it is: the
 * unknown command refused; otherwise exit 0 with output on stdout, a
 * command's help naming that command in its usage line.
 */
export function wrongAnswer(
  args: readonly string[],
  run: { status: number | null; stdout: string; stderr: string }
): string | undefined {
  if (args[0] === UNKNOWN_COMMAND) {
    return run.status === 1 && run.stderr.includes("unknown command")
      ? undefined
      : `expected the unknown command refused, got exit ${String(run.status)}`;
  }
  if (run.status !== 0) {
    return `exit ${String(run.status)}: ${run.stderr.trim()}`;
  }
  if (run.stdout.trim() === "") return "printed nothing";
  const path = args.slice(0, -1);
  if (args.at(-1) === "--help" && path.length > 0) {
    const usage = `Usage: nextly ${path.join(" ")}`;
    if (!run.stdout.includes(usage)) return `no "${usage}" line`;
  }
  return undefined;
}
