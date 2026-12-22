/**
 * The completion request a shell's script sends on each Tab press, `nextly __complete <shell>
 * --current=<word> -- <words...>`, answered from the program's own declarations: the commands it
 * would run, the other names they answer to, the flags each takes and the fixed values of their
 * arguments. So the answers are what the program accepts, read where it declares them.
 *
 * The entry point answers it before Commander parses anything (`cli/run.ts`), with the program
 * built and nothing else done: no environment file and no project configuration is read, no usage
 * data is sent, and no first line is printed. The words come from core's commands alone, so a Tab
 * press runs no code from the folder it is pressed in.
 *
 * The word being typed is sent as `--current=<word>` rather than as a last argument, because
 * Windows PowerShell drops an empty argument on its way to a program, and an empty word is how a
 * new one starts.
 *
 * @module cli/render/completion-hook
 * @experimental
 */
import { writeSync } from "node:fs";

import type { Command, Option } from "commander";

import {
  answerLines,
  completionAnswers,
  type CompletionFlag,
  type CompletionNode,
} from "../../operations/core/discover/completion-answers";
import {
  COMPLETION_REQUEST,
  isCompletionShell,
} from "../../operations/core/discover/completion-scripts";

import { builtOperationOf } from "./build";
import { publishedJsonSchema } from "./input-flags";

/**
 * Whether `argv` (`process.argv`) is a shell's completion request rather than a command.
 *
 * @experimental
 */
export function isCompletionRequest(argv: readonly string[]): boolean {
  return argv[2] === COMPLETION_REQUEST;
}

/** `option` as the tree holds it: its names, help line, whether it takes a value, its choices. */
function flagOf(option: Option): CompletionFlag {
  return {
    names: [option.short, option.long].filter(
      (name): name is string => name !== undefined
    ),
    summary: option.description,
    // Kept apart: an optional value never takes a following flag, as Commander parses it.
    value: option.required ? "required" : option.optional ? "optional" : "none",
    choices: option.argChoices ?? [],
  };
}

/** The string values `schema` allows, where it allows a fixed list of them. */
function enumOf(schema: unknown): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const values = (schema as { enum?: unknown }).enum;
  return Array.isArray(values)
    ? values.filter((value): value is string => typeof value === "string")
    : [];
}

/**
 * The fixed values of each argument `command` takes: the choices its declaration gives, else, for
 * a command built from an operation, the values its input schema allows for that field.
 */
function argumentValuesOf(command: Command): string[][] {
  const built = builtOperationOf(command);
  const input =
    built?.input === undefined
      ? undefined
      : publishedJsonSchema(built.input, "input");
  const properties =
    typeof input?.properties === "object" && input.properties !== null
      ? (input.properties as Record<string, unknown>)
      : {};
  const fields = built?.positional ?? [];
  return command.registeredArguments.map((argument, index) => {
    const declared = argument.argChoices ?? [];
    if (declared.length > 0) return [...declared];
    const field = fields[index];
    return field === undefined ? [] : enumOf(properties[field]);
  });
}

/**
 * `command` and every command under it as a completion tree, read from their declarations as
 * `--help` reads them: the flags help shows, `--help` itself among them, and each subcommand,
 * marked hidden where help leaves it out. The help command is left out, as `nextly commands`
 * leaves it out.
 *
 * @experimental
 */
export function completionTree(
  command: Command,
  hidden = false
): CompletionNode {
  const help = command.createHelp();
  const shown = new Set(help.visibleCommands(command));
  return {
    name: command.name(),
    aliases: command.aliases(),
    hidden,
    summary: command.summary() || command.description(),
    flags: help.visibleOptions(command).map(flagOf),
    argumentValues: argumentValuesOf(command),
    children: command.commands
      .filter(child => child.name() !== "help")
      .map(child => completionTree(child, !shown.has(child))),
  };
}

/**
 * Answers the completion request `argv` with `program`'s tree: one line per word that may come
 * next, on standard output. Prints nothing for a request it can't read, and never an error: a Tab
 * press shows the user completions or nothing, and a message would land in the middle of their
 * command line.
 *
 * @experimental
 */
export function answerCompletionRequest(
  argv: readonly string[],
  program: Command
): void {
  try {
    const [shell, ...rest] = argv.slice(3);
    if (!isCompletionShell(shell)) return;
    const end = rest.indexOf("--");
    const options = end === -1 ? rest : rest.slice(0, end);
    const words = end === -1 ? [] : rest.slice(end + 1);
    const current =
      options
        .find(option => option.startsWith("--current="))
        ?.slice("--current=".length) ?? "";
    const lines = answerLines(
      shell,
      completionAnswers(completionTree(program), { words, current })
    );
    // Written at once, since the process may end as soon as this returns.
    if (lines.length > 0) writeSync(1, `${lines.join("\n")}\n`);
  } catch {
    // Nothing is printed: a broken answer leaves the user's line as it was.
  }
}
