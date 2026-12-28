/**
 * A help flag after a command name the program does not define is refused as
 * the unknown command it is, never answered with the parent's help.
 *
 * Commander answers `--help` before it looks for the subcommand an argument
 * names. So on a release without `nextly events`, `nextly events abandon
 * --help` printed the program's help and exited 0, and on one without
 * `nextly plugins add`, `nextly plugins add --help` printed the plugins
 * group's: the reader saw a help screen, not the command they asked about,
 * and no word that it is missing. Without the flag the same line is refused
 * as an unknown command, with the nearest name suggested; with it, now too.
 *
 * The same question, asked before Commander parses the words, finds the runs that may be of a
 * collection's own command, which only the project's configuration can tell
 * (`projectWordsTyped`).
 *
 * @module cli/unknown-command-help
 */
import type { Command, ParseOptionsResult } from "commander";

import { findConfigFile } from "../shared/lib/config-file";

import { runsWhenTypedAlone } from "./render/aliases";

/** The help flags, as Commander declares them on every command here. */
const HELP_FLAGS: ReadonlySet<string> = new Set(["-h", "--help"]);

/**
 * Whether `command` is a group: subcommands, and no argument of its own but the one that refuses
 * a word naming none of them (`nextly workflows waiting`).
 */
function isGroup(command: Command): boolean {
  return (
    command.commands.length > 0 &&
    (command.registeredArguments.length === 0 || runsWhenTypedAlone(command))
  );
}

/**
 * Whether `operands`, read down from `command`, reach a group and then a name
 * it has no subcommand for. The path stops, answering no, at a command that
 * is not a group, whose next operand is its own argument, and at the help
 * command, which names a command itself.
 */
function namesUnknownCommand(
  command: Command,
  operands: readonly string[]
): boolean {
  let at = command;
  for (const name of operands) {
    if (!isGroup(at) || name === "help") return false;
    const child = at.commands.find(
      each => each.name() === name || each.aliases().includes(name)
    );
    if (child === undefined) return true;
    at = child;
  }
  return false;
}

/**
 * Makes every group under `command`, at any depth, refuse a name it has no
 * subcommand for when a help flag follows: the flag is left out of what the
 * group parsed, so Commander reaches its own unknown-command refusal, with
 * the nearest name suggested, and exit 1, as it does without the flag.
 *
 * The program reads every leading operand (`nextly plugins ad --help` gives
 * it `plugins` and `ad`), so the names are followed down from the group that
 * parsed them; a group reached later reads its own.
 *
 * Applied to the instances once every command is attached, rather than
 * through a subclass, so a command built on its own and attached afterwards
 * (`attachCommand`) is covered as one declared in place is.
 */
export function refuseHelpForUnknownCommands(command: Command): void {
  if (isGroup(command)) {
    const parseOptions = command.parseOptions.bind(command);
    command.parseOptions = (argv: string[]): ParseOptionsResult => {
      const parsed = parseOptions(argv);
      if (!namesUnknownCommand(command, parsed.operands)) return parsed;
      return {
        operands: parsed.operands,
        unknown: parsed.unknown.filter(arg => !HELP_FLAGS.has(arg)),
      };
    };
  }
  for (const child of command.commands) refuseHelpForUnknownCommands(child);
}

/**
 * The words that may name one of the project's collections or Singles, where `words` (those typed
 * after `nextly`) lead to no command of `program` and the run is in a project: the first word
 * (`posts`), or `content` and the word after it; for `nextly help <word>`, the word it asks about.
 * Undefined for a command `program` has, for the program's own help and a version, and in a folder
 * with no configuration file, so none of those loads one.
 *
 * Read by the program's own option parsing, so the words are the ones Commander will look for; a
 * flag it answers or refuses while it parses (`--version`, a `--mode` that is none) ends the run
 * here as it would there. The folder is `--cwd`'s, and a file `--config` names counts as one found:
 * loading it says where it isn't there.
 */
export function projectWordsTyped(
  program: Command,
  words: readonly string[]
): readonly string[] | undefined {
  const { operands } = program.parseOptions([...words]);
  // The help command answers for one word, so what follows it is not read.
  const typed =
    operands[0] === "help"
      ? operands.slice(1, 2)
      : operands.slice(0, operands[0] === "content" ? 2 : 1);
  if (!namesUnknownCommand(program, typed)) return undefined;
  const { config, cwd } = program.opts<{ config?: string; cwd: string }>();
  return config !== undefined || findConfigFile(cwd) !== undefined
    ? typed
    : undefined;
}
