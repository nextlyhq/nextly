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
import type { Door, OperationDefinition } from "../../operations/definition";
import { DATABASE_LINE, declareFirstLine, type FirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import {
  declareBuiltCommandKind,
  operationCommandKind,
} from "../local-owner/setup-only";

import { addAliasCommands, type LeafOptions } from "./aliases";
import { addOperationExitCodesHelp } from "./exit-codes";
import { addOperationFlags, type FlaggedOperation } from "./flags";
import { coreGroupDescription } from "./group-descriptions";
import { singularAliasOf } from "./names";
import { projectFirstLine } from "./project-first-line";
import { addSiteFlag, declareSiteFlag } from "./site-flag";

/**
 * What a built command is made from: an operation's ID and version, words, summary,
 * doors, the exit codes it adds and what decides its flags (`flags.ts`), and
 * the old names it still answers to, where it has any (`aliases.ts`).
 */
export type BuiltOperation = Pick<
  OperationDefinition,
  "id" | "version" | "command" | "summary" | "doors" | "exitCodes"
> &
  FlaggedOperation &
  Partial<Pick<OperationDefinition, "aliases" | "permission" | "effects">> & {
    /**
     * The help line of its group, given by the command of a project's own collection or Single
     * alone: that group is made for it, and answers to its slug and no other word.
     */
    readonly groupSummary?: string;
  };

/** What a group is made for: an operation, an old name, or a project's collection or Single. */
type GroupFor = "operation" | "old name" | "project";

/**
 * The doors the CLI is: on the person's machine, in a deploy pipeline, and in
 * front of a saved site with `--site`. An operation on none of them (one only
 * chat apps reach) gets no command, since every run of it would be refused.
 */
const CLI_DOORS: ReadonlySet<Door> = new Set<Door>(["local", "deploy", "site"]);

/** Whether the CLI reaches `operation` through any of its doors. */
function onCliDoor(operation: Pick<BuiltOperation, "doors">): boolean {
  return operation.doors.some(door => CLI_DOORS.has(door));
}

/**
 * The first line a built command starts with, from its operation's permission: project work opens
 * no database, so it starts with its own output (`project-first-line.ts`); any other operation
 * reaches the site's database, which its first line names (`● local · …`) before anything loads.
 */
function firstLineOf(
  operation: Pick<BuiltOperation, "id" | "version" | "dryRun" | "permission">
): FirstLine {
  return operation.permission?.kind === "project"
    ? projectFirstLine(operation)
    : DATABASE_LINE;
}

/**
 * The program the list's commands were last added to: the one this process runs. The discovery
 * commands read it while they run, to list the commands still registered by hand beside the
 * list's, without importing the program (which an app's build must never reach).
 */
let lastProgram: Command | undefined;

/**
 * The program the list's commands were last added to, or undefined where none was built, as on a
 * running site.
 *
 * @experimental
 */
export function programBuiltFromList(): Command | undefined {
  return lastProgram;
}

/** The operation each built command runs, by its command, old names and lasting forms included. */
const builtOperations = new WeakMap<Command, BuiltOperation>();

/**
 * The operation `command` runs, where the list built it; undefined for a
 * group or a command registered by hand. Read from what the builder recorded
 * as it declared the command, so a walk over the program never has to work it
 * out again from the words.
 */
export function builtOperationOf(command: Command): BuiltOperation | undefined {
  return builtOperations.get(command);
}

/**
 * Runs `operation` for the command Commander parsed, which carries the
 * arguments and options the person gave.
 */
export type OperationRunner<Op extends BuiltOperation> = (
  operation: Op,
  command: Command
) => unknown;

/**
 * The groups the builder made, as against ones registered by hand: only a group of its own may
 * take an action of the list's (`nextly types` typed alone), so a command people use today never
 * has its action replaced.
 */
const listGroups = new WeakSet<Command>();

/** Whether the builder made `command` as a group, rather than finding it registered by hand. */
function madeByList(command: Command): boolean {
  return listGroups.has(command);
}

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
 *
 * Only an operation's group takes a singular. One that leads to old names is
 * hidden from help, and an old name never gains a new spelling. One of a
 * project's collection or Single answers to its slug alone: the word that is
 * the singular of `events` may be another collection's own slug.
 */
function groupUnder(
  parent: Command,
  word: string,
  madeFor: GroupFor = "operation"
): Command {
  const existing = childNamed(parent, word);
  if (existing !== undefined) return existing;
  const forOldName = madeFor === "old name";
  // `.command()` rather than `addCommand`, so the group takes the program's
  // settings (sorted help, the pointer to `--help` after an error, the output
  // and exit handling) as every hand-registered command does.
  const group = parent.command(word, forOldName ? { hidden: true } : {});
  listGroups.add(group);
  // Its help line, where core gives the group one; a group for old names only is hidden.
  const described = forOldName
    ? undefined
    : coreGroupDescription(pathOf(group).split(" ").slice(1));
  if (described !== undefined) group.description(described);
  const singular = madeFor === "operation" ? singularAliasOf(word) : undefined;
  if (singular !== undefined && childNamed(parent, singular) === undefined) {
    group.alias(singular);
  }
  return group;
}

/**
 * Declares `command` as the command that runs `operation`: its help line, the exit codes that
 * end its help, its action, and every argument and flag the operation takes. The one declaration for a command and every other
 * name it is typed by, so an old name always takes what the command takes.
 */
function declareLeaf<Op extends BuiltOperation>(
  command: Command,
  operation: Op,
  loadRunner: () => Promise<OperationRunner<Op>>,
  options: LeafOptions = {}
): Command {
  builtOperations.set(command, operation);
  // What the command line's local owner rule holds the run to, from the declaration.
  declareBuiltCommandKind(command, operationCommandKind(operation));
  // The line the run starts with, before its code loads (`first-line.ts`).
  declareFirstLine(command, firstLineOf(operation));
  // Before the operation's own flags, so no field of its input takes `--site`.
  declareSiteFlag(command);
  addOperationFlags(command, operation);
  addOperationExitCodesHelp(command, operation);
  return command.description(options.description ?? operation.summary).action(
    lazyAction(async () => {
      const run = await loadRunner();
      // Commander hands the parsed command last, after the arguments and
      // the options; the runner reads both from it.
      return (...args: unknown[]) => {
        options.before?.();
        return run(operation, args.at(-1) as Command);
      };
    })
  );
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
  lastProgram = program;
  const taken: string[] = [];
  const reachable = operations.filter(onCliDoor);
  // Each built command takes `--site`; one whose operation is not on the site
  // door refuses it before any action runs.
  addSiteFlag(
    program,
    command => builtOperationOf(command)?.doors.includes("site") === true,
    pathOf
  );
  for (const operation of reachable) {
    const groups = operation.command.slice(0, -1);
    const verb = operation.command.at(-1);
    if (verb === undefined) continue;
    const madeFor =
      operation.groupSummary === undefined ? "operation" : "project";
    const parent = groups.reduce(
      (at, word) => groupUnder(at, word, madeFor),
      program
    );
    if (operation.groupSummary !== undefined && parent.description() === "") {
      parent.description(operation.groupSummary);
    }
    const holder = childNamed(parent, verb);
    if (holder !== undefined) {
      taken.push(
        `Operation "${operation.id}" would be "nextly ${operation.command.join(" ")}", which "${pathOf(holder)}" already answers to`
      );
      continue;
    }
    declareLeaf(parent.command(verb), operation, loadRunner);
  }
  // Old names and lasting forms go on last, so each is checked against every
  // command the list and the hand registrations made, and its problems join
  // the one refusal.
  taken.push(
    ...addAliasCommands(program, reachable, {
      childNamed,
      pathOf,
      madeByList,
      groupForOldName: (parent, word) => groupUnder(parent, word, "old name"),
      declare: (command, operation, options) =>
        declareLeaf(command, operation, loadRunner, options),
    })
  );
  if (taken.length > 0) {
    throw NextlyError.invalidInput({
      message: [
        `Nextly can't start: ${taken.length === 1 ? "a command" : `${taken.length} commands`} from the operation list would take words already in use.`,
        ...taken.map(problem => `- ${problem}`),
      ].join("\n"),
      // The reason the CLI's error shape reads, to name every problem and what to change.
      logContext: { reason: "operation-words-taken", problems: taken },
    });
  }
}
