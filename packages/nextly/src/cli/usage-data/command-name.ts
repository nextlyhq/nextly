/**
 * The name a run's `command_run` is recorded under, and whether it was called
 * by another name.
 *
 * A command built from the operation list is named as the list names it,
 * reduced to its generic shape where the list says so (`usageNameOf`): a
 * content command as `content <verb>`, a plugin's by its package name only
 * for Nextly's own plugins. A command still registered by hand is named by
 * its words as it is registered (`migrate:status`, `plugins list`). A word no
 * command has is `unknown`. What was typed is read only to tell the name from
 * an alias: no argument, flag or value typed ever becomes part of the name.
 *
 * @module cli/usage-data/command-name
 */
import type { Command, Option } from "commander";

import { builtOperationOf } from "../render/build";
import { usageNameOf } from "../render/names";

/** What `command_run` says of the command that ran. */
export interface RunName {
  /** The command's name, never a word a project chose. */
  command: string;
  /** Whether it was called by an old name or an alias. */
  alias: boolean;
}

/** A run that reached no command: a word no command has. */
export const UNKNOWN_RUN: RunName = Object.freeze({
  command: "unknown",
  alias: false,
});

/** The option `flag` names on `command` or a command above it. */
function optionNamed(command: Command, flag: string): Option | undefined {
  for (let at: Command | null = command; at !== null; at = at.parent) {
    const found = at.options.find(
      option => option.long === flag || option.short === flag
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

/** How far the words typed reach down the program, and how they got there. */
interface Reached {
  /** The deepest command the words named; the program when they named none. */
  command: Command;
  /** Whether any word on the way named a command by an alias. */
  byAlias: boolean;
}

/**
 * How many words the flag `args[index]` takes, itself included: its value too
 * where it takes the next word, which it does unless the value came joined
 * (`--cwd=…`), and for an optional value only where the next word is not
 * another flag.
 */
function flagWords(
  at: Command,
  args: readonly string[],
  index: number
): number {
  const option = optionNamed(at, args[index] ?? "");
  if (option === undefined) return 1;
  const next = args[index + 1];
  if (option.required) return 2;
  return option.optional && next !== undefined && !next.startsWith("-") ? 2 : 1;
}

/**
 * Follows `args` (the words after `nextly`) down from `program` as Commander
 * does: each word that names a subcommand, by its name or an alias, steps
 * into it; a flag, with the value it takes, is passed over; the first other
 * word ends the walk, since it is an argument or names nothing.
 */
export function commandReached(
  program: Command,
  args: readonly string[]
): Reached {
  let at = program;
  let byAlias = false;
  let index = 0;
  while (index < args.length) {
    const word = args[index] ?? "";
    if (word === "--") break;
    if (word.startsWith("-")) {
      index += flagWords(at, args, index);
      continue;
    }
    const child = at.commands.find(
      each => each.name() === word || each.aliases().includes(word)
    );
    if (child === undefined) break;
    if (child.name() !== word) byAlias = true;
    at = child;
    index += 1;
  }
  return { command: at, byAlias };
}

/** The words that lead from the program to `command`, as registered. */
function registeredWords(command: Command): string[] {
  const words: string[] = [];
  for (let at: Command | null = command; at?.parent; at = at.parent) {
    words.unshift(at.name());
  }
  return words;
}

/** Whether two lists of words are the same words in the same order. */
function sameWords(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((word, index) => word === b[index]);
}

/**
 * The name of a run of `command`, reached by `reached` from the words typed.
 * A command the list built answers to an old name or a lasting form as a
 * command of its own, so one whose words are not its operation's was called
 * by another name.
 */
export function runNameOf(command: Command, reached: Reached): RunName {
  if (command.parent === null) return UNKNOWN_RUN;
  const byAlias = reached.command === command && reached.byAlias;
  const operation = builtOperationOf(command);
  if (operation !== undefined) {
    return {
      command: usageNameOf(operation),
      alias: byAlias || !sameWords(registeredWords(command), operation.command),
    };
  }
  return { command: registeredWords(command).join(" "), alias: byAlias };
}

/** Whether `command` is `nextly telemetry` or one under it: those send nothing. */
export function isTelemetryCommand(command: Command): boolean {
  for (let at: Command | null = command; at !== null; at = at.parent) {
    if (at.name() === "telemetry" && at.parent?.parent === null) return true;
  }
  return false;
}
