/**
 * The commands the CLI builds from the operation list, added to the program
 * beside the commands still registered by hand.
 *
 * Each operation becomes `nextly <noun> [<noun>...] <verb>`, or one word for a
 * top-level verb: its group commands made once and shared, each plural group
 * also answering to its singular. A built command declares nothing it would
 * have to load: its action loads the runner only when it runs, so `--help`,
 * `--version` and an unknown command answer without it.
 *
 * @module cli/render/build
 * @experimental
 */
import type { Command } from "commander";

import { NextlyError } from "../../errors/nextly-error";
import type { OperationDefinition } from "../../operations/definition";
import { lazyAction } from "../lazy-action";

import { singularAliasOf } from "./names";

/** What a built command is made from: an operation's ID, words and summary. */
export type BuiltOperation = Pick<
  OperationDefinition,
  "id" | "command" | "summary"
>;

/**
 * Runs `operation` for the command Commander parsed, which carries the
 * arguments and options the person gave.
 */
export type OperationRunner<Op extends BuiltOperation> = (
  operation: Op,
  command: Command
) => unknown;

/** The subcommand of `parent` that answers to `word`, by name or alias. */
function childNamed(parent: Command, word: string): Command | undefined {
  return parent.commands.find(
    child => child.name() === word || child.aliases().includes(word)
  );
}

/** `nextly` and the words that lead from it to `command`, for a refusal. */
function pathOf(command: Command): string {
  const words: string[] = [];
  for (let at: Command | null = command; at !== null; at = at.parent) {
    words.unshift(at.name());
  }
  return words.join(" ");
}

/**
 * The group command `word` under `parent`: the one already there, built by
 * hand or for an earlier operation, or a new one. A new plural group also
 * answers to its singular, unless that word already names a sibling. A group
 * registered by hand keeps the names it was given until it moves onto the
 * list, so building from the list adds no name to a command people use today.
 */
function groupUnder(parent: Command, word: string): Command {
  const existing = childNamed(parent, word);
  if (existing !== undefined) return existing;
  // `.command()` rather than `addCommand`, so the group takes the program's
  // settings (sorted help, the pointer to `--help` after an error, the output
  // and exit handling) as every hand-registered command does.
  const group = parent.command(word);
  const singular = singularAliasOf(word);
  if (singular !== undefined && childNamed(parent, singular) === undefined) {
    group.alias(singular);
  }
  return group;
}

/**
 * Adds a command for each of `operations` to `program`. A command whose words
 * are already taken, by a command registered by hand or by an earlier
 * operation, is refused naming both: kept beside the other, one of the two
 * would be unreachable, and which one would depend on the order of
 * registration.
 *
 * `loadRunner` is called on the first run of a built command, never while
 * building, so the program declares the commands without loading what runs
 * them.
 *
 * @throws NextlyError (`INVALID_INPUT`) naming every command whose words are
 *   taken.
 */
export function addOperationCommands<Op extends BuiltOperation>(
  program: Command,
  operations: readonly Op[],
  loadRunner: () => Promise<OperationRunner<Op>>
): void {
  const taken: string[] = [];
  for (const operation of operations) {
    const groups = operation.command.slice(0, -1);
    const verb = operation.command.at(-1);
    if (verb === undefined) continue;
    const parent = groups.reduce(groupUnder, program);
    const holder = childNamed(parent, verb);
    if (holder !== undefined) {
      taken.push(
        `Operation "${operation.id}" would be "nextly ${operation.command.join(" ")}", which "${pathOf(holder)}" already answers to`
      );
      continue;
    }
    parent
      .command(verb)
      .description(operation.summary)
      .action(
        lazyAction(async () => {
          const run = await loadRunner();
          // Commander hands the parsed command last, after the arguments and
          // the options; the runner reads both from it.
          return (...args: unknown[]) => run(operation, args.at(-1) as Command);
        })
      );
  }
  if (taken.length > 0) {
    throw NextlyError.invalidInput({
      message: [
        `Nextly can't start: ${taken.length === 1 ? "a command" : `${taken.length} commands`} from the operation list would take words already in use.`,
        ...taken.map(problem => `- ${problem}`),
      ].join("\n"),
      logContext: { problems: taken },
    });
  }
}
