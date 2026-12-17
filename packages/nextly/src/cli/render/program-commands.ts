/**
 * What the program a person runs offers besides the operation list: each command still
 * registered by hand, as a shell reaches it, and the help line of each word `nextly` answers to
 * first. The discovery commands (`nextly commands`, the bare `nextly`) read the commands the list
 * builds from the list itself, and these from here, so a listing covers every command and keeps
 * no copy of a name or a help line.
 *
 * Read from Commander's own declarations, as `--help` reads them: hidden commands, the help
 * command and the commands built from the list are left out.
 *
 * @module cli/render/program-commands
 * @experimental
 */
import type { Command } from "commander";

import { builtOperationOf, programBuiltFromList } from "./build";

/** One flag a command registered by hand takes, as its help shows it. */
export interface HandFlag {
  /** The flag as declared: `-o, --output <path>`. */
  readonly flags: string;
  readonly description: string;
}

/**
 * A command registered by hand: the words that reach it, the other words it answers to, its help
 * line, its usage and its flags.
 *
 * @experimental
 */
export interface HandCommand {
  readonly command: readonly string[];
  readonly aliases: readonly (readonly string[])[];
  readonly summary: string;
  /** What follows its words in its help: `[options] <name>`. */
  readonly usage: string;
  readonly flags: readonly HandFlag[];
}

/**
 * A word a group also answers to: `site` for `sites`, each plural group's singular among them.
 * `group` is the words that lead to the group from `nextly`, by their own names.
 *
 * @experimental
 */
export interface GroupAlias {
  readonly group: readonly string[];
  readonly alias: string;
}

/**
 * The program's own view of what it offers besides the list.
 *
 * @experimental
 */
export interface ProgramCommands {
  /** Each command registered by hand, in the program's order. */
  readonly hand: readonly HandCommand[];
  /** Each word a group also answers to, as the program declares it, at any depth. */
  readonly groupAliases: readonly GroupAlias[];
  /** The help line of each visible word `nextly` answers to first, by the word. */
  readonly topLevel: ReadonlyMap<string, string>;
}

/** The subcommands of `parent` its help shows: hidden ones and the help command left out. */
function shownUnder(parent: Command): Command[] {
  return parent
    .createHelp()
    .visibleCommands(parent)
    .filter(child => child.name() !== "help");
}

/** The commands registered by hand under `parent`, at any depth, after the words `before`. */
function handUnder(parent: Command, before: readonly string[]): HandCommand[] {
  return shownUnder(parent).flatMap(command => {
    const words = [...before, command.name()];
    if (command.commands.length > 0) return handUnder(command, words);
    // A command the list built is listed from the list, with every fact it declares.
    if (builtOperationOf(command) !== undefined) return [];
    return [
      {
        command: words,
        aliases: command.aliases().map(alias => [...before, alias]),
        summary: command.description(),
        usage: command.usage(),
        flags: command
          .createHelp()
          .visibleOptions(command)
          .filter(option => option.long !== "--help")
          .map(option => ({
            flags: option.flags,
            description: option.description,
          })),
      },
    ];
  });
}

/** The other words of each group under `parent`, at any depth, after the words `before`. */
function groupAliasesUnder(
  parent: Command,
  before: readonly string[]
): GroupAlias[] {
  return shownUnder(parent).flatMap(command => {
    if (command.commands.length === 0) return [];
    const group = [...before, command.name()];
    return [
      ...command.aliases().map(alias => ({ group, alias })),
      ...groupAliasesUnder(command, group),
    ];
  });
}

/**
 * What `program` offers besides the list. Defaults to the program this process runs; undefined
 * where none was built, as on a running site.
 *
 * @experimental
 */
export function programCommands(
  program: Command | undefined = programBuiltFromList()
): ProgramCommands | undefined {
  if (program === undefined) return undefined;
  return {
    hand: handUnder(program, []),
    groupAliases: groupAliasesUnder(program, []),
    topLevel: new Map(
      shownUnder(program).map(command => [
        command.name(),
        command.description(),
      ])
    ),
  };
}
