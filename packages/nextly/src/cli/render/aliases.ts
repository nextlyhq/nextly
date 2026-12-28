/**
 * The other names a built command is typed by: old names and lasting forms.
 *
 * An old name is what a command was called before it was renamed (`migrate:create` for
 * `nextly migrations create`). It keeps working for a while, so scripts and package scripts that
 * still type it go on running: it runs the renamed operation with the same arguments and flags,
 * says once on standard error what the command is now called and from which release the old name
 * may stop working, and is never shown in help. Standard error, so `--json`'s one document on
 * standard output stays whole.
 *
 * A lasting form is a supported way to type a command for good (`nextly add` for
 * `nextly plugins add`): it is shown in help, naming the command it stands for, and never warns.
 *
 * Both are declared by the builder's own leaf (`declareLeaf` in `build.ts`), so they take every
 * argument and flag their command takes, and are checked against every command already made, so
 * neither can take the words of another.
 *
 * @module cli/render/aliases
 * @experimental
 */
import { Argument, type Command } from "commander";
import compareVersions from "semver/functions/compare.js";

import type {
  OperationAlias,
  OperationDefinition,
} from "../../operations/definition";

import { nearestNames } from "./nearest-names";

/** How a leaf is declared beyond its operation: its help line, and a step before it runs. */
export interface LeafOptions {
  /** Its help line, where it is not the operation's summary. */
  description?: string;
  /** Run before the operation runs, once its command is chosen: an old name's notice. */
  before?: () => void;
}

/** What an old name or a lasting form is made from: an operation's ID, words, summary and old names. */
type AliasedOperation = Pick<
  OperationDefinition,
  "id" | "command" | "summary"
> &
  Partial<Pick<OperationDefinition, "aliases">>;

/** The builder's own ways of finding and making commands, so these names are made as its are. */
export interface CommandTree<Op extends AliasedOperation> {
  /** The subcommand of `parent` that answers to `word`, by name or alias. */
  childNamed(parent: Command, word: string): Command | undefined;
  /** `nextly` and the words that lead to `command`, for a refusal. */
  pathOf(command: Command): string;
  /** Whether the builder made `command` as a group, rather than finding it registered by hand. */
  madeByList(command: Command): boolean;
  /** The group `word` under `parent`; a new one hidden and with no singular. */
  groupForOldName(parent: Command, word: string): Command;
  /** Declares `command` as the one that runs `operation`, as the builder declares its own. */
  declare(command: Command, operation: Op, options?: LeafOptions): Command;
}

/** A lasting form: the words typed, and the command words of the operation they run. */
interface LastingForm {
  readonly words: readonly string[];
  readonly target: readonly string[];
}

/**
 * The lasting forms the command list keeps. `nextly types` and `nextly workflows waiting` are
 * each their group's own name: typed alone, the group runs the command they stand for.
 */
export const LASTING_FORMS: readonly LastingForm[] = Object.freeze([
  { words: ["add"], target: ["plugins", "add"] },
  { words: ["sync"], target: ["db", "sync"] },
  { words: ["types"], target: ["types", "generate"] },
  {
    words: ["workflows", "waiting"],
    target: ["workflows", "waiting", "list"],
  },
]);

/** Whether two lists of command words are the same words in the same order. */
function sameWords(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((word, index) => word === b[index]);
}

/** `words` as typed: `"nextly migrations create"`. */
function typed(words: readonly string[]): string {
  return `"nextly ${words.join(" ")}"`;
}

/**
 * The line an old name writes before it runs: the command's name now, and the release from which
 * the old one may stop working. "May": the release only allows it to go.
 */
export function oldNameNotice(
  oldWords: readonly string[],
  newWords: readonly string[],
  removableFrom: string
): string {
  return `${typed(oldWords)} is now ${typed(newWords)}. The old name may stop working from ${removableFrom}.`;
}

/** Makes one old name of `operation`, or says whose words it would take. */
function placeOldName<Op extends AliasedOperation>(
  program: Command,
  operation: Op,
  alias: OperationAlias,
  tree: CommandTree<Op>
): string | undefined {
  const last = alias.command.at(-1);
  if (last === undefined) return undefined;
  const parent = alias.command
    .slice(0, -1)
    .reduce((at, word) => tree.groupForOldName(at, word), program);
  const holder = tree.childNamed(parent, last);
  if (holder !== undefined) {
    return `Operation "${operation.id}"'s old name ${typed(alias.command)} is already answered by "${tree.pathOf(holder)}"`;
  }
  const notice = oldNameNotice(
    alias.command,
    operation.command,
    alias.removableFrom
  );
  tree.declare(parent.command(last, { hidden: true }), operation, {
    before: () => {
      process.stderr.write(`${notice}\n`);
    },
  });
  return undefined;
}

/** The groups that run an operation when typed alone. */
const runTypedAlone = new WeakSet<Command>();

/**
 * Whether `command` is a group that runs an operation when typed alone: a word after it can only
 * be one of its subcommands, though it declares an argument, whose parser refuses any other word.
 */
export function runsWhenTypedAlone(command: Command): boolean {
  return runTypedAlone.has(command);
}

/**
 * Makes `group`, which runs an operation when typed alone, refuse a word that names none of its
 * subcommands as Commander refuses an unknown command: the same message and nearest suggestion,
 * exit 1. Without this, an action on a group takes the word as an argument it does not have and
 * ends "too many arguments". Done in an argument's parser, which Commander runs while it reads the
 * arguments, before any hook: an unknown command reads and loads nothing. A subcommand's name is
 * matched before arguments are read, so it never reaches the parser.
 */
function refuseUnknownWords(group: Command): void {
  runTypedAlone.add(group);
  group.addArgument(
    new Argument("[command]", "one of the commands below").argParser(
      (word: string) => {
        const names = group
          .createHelp()
          .visibleCommands(group)
          .flatMap(command => [command.name(), ...command.aliases()]);
        const near = nearestNames(word, names);
        const suggestion =
          near.length === 0
            ? ""
            : `\n(Did you mean ${near.length === 1 ? near[0] : `one of ${near.join(", ")}`}?)`;
        return group.error(`error: unknown command '${word}'${suggestion}`, {
          code: "commander.unknownCommand",
          exitCode: 1,
        });
      }
    )
  );
}

/**
 * Hands the options typed under `group`, which runs an operation when typed alone, to the
 * subcommand chosen. Commander gives an option both take to the group wherever it is typed, so
 * without this `waiting list --limit 5` would list as if no limit was given. One the subcommand
 * does not take is refused as Commander refuses an unknown option.
 */
function handOptionsOn(group: Command): void {
  group.hook("preSubcommand", (_group, subcommand) => {
    for (const option of group.options) {
      const name = option.attributeName();
      if (group.getOptionValueSource(name) !== "cli") continue;
      if (!subcommand.options.some(each => each.flags === option.flags)) {
        subcommand.error(
          `error: unknown option '${option.long ?? option.flags}'`,
          { code: "commander.unknownOption", exitCode: 1 }
        );
      }
      subcommand.setOptionValueWithSource(
        name,
        group.getOptionValue(name),
        "cli"
      );
    }
  });
}

/**
 * Makes one lasting form, where the operation it stands for is on the list, or says whose word it
 * would take. A form that is its operation's own group (`nextly types`) runs the operation when
 * the group is typed alone.
 */
function placeLastingForm<Op extends AliasedOperation>(
  program: Command,
  form: LastingForm,
  operations: readonly Op[],
  tree: CommandTree<Op>
): string | undefined {
  const operation = operations.find(op => sameWords(op.command, form.target));
  const word = form.words.at(-1);
  if (operation === undefined || word === undefined) return undefined;
  const description = `Same as ${typed(form.target)}: ${operation.summary}`;
  const parent = form.words
    .slice(0, -1)
    .reduce(
      (at, group) => tree.childNamed(at, group) ?? at.command(group),
      program
    );
  const holder = tree.childNamed(parent, word);
  if (holder === undefined) {
    tree.declare(parent.command(word), operation, { description });
    return undefined;
  }
  // Only a group the builder made, found by its own name, takes the action: a command registered
  // by hand that answers to the word, by name or alias, keeps its own, and the form is refused.
  if (
    sameWords(form.words, form.target.slice(0, -1)) &&
    tree.madeByList(holder) &&
    holder.name() === word
  ) {
    tree.declare(holder, operation, { description });
    refuseUnknownWords(holder);
    handOptionsOn(holder);
    return undefined;
  }
  return `The lasting form ${typed(form.words)} of ${typed(form.target)} is already answered by "${tree.pathOf(holder)}"`;
}

/**
 * Adds every old name the operations declare, then every lasting form whose operation is on the
 * list, to `program`, which already holds the hand registrations and the operations' own
 * commands. Answers the problems of each one whose words are taken, for the builder's one
 * refusal; the others are made.
 */
export function addAliasCommands<Op extends AliasedOperation>(
  program: Command,
  operations: readonly Op[],
  tree: CommandTree<Op>
): string[] {
  const problems: string[] = [];
  for (const operation of operations) {
    for (const alias of operation.aliases ?? []) {
      const problem = placeOldName(program, operation, alias, tree);
      if (problem !== undefined) problems.push(problem);
    }
  }
  for (const form of LASTING_FORMS) {
    const problem = placeLastingForm(program, form, operations, tree);
    if (problem !== undefined) problems.push(problem);
  }
  return problems;
}

/**
 * The record of every old name a release has shipped (`released-aliases.json`), by its words as
 * typed after `nextly`: the operation it runs and the earliest release that may remove it.
 */
export type ReleasedAliases = Readonly<
  Record<string, { operation: string; removableFrom: string }>
>;

/**
 * What is wrong between the record of released old names and the old names `operations` declare,
 * at release `version`: a declared old name not recorded; one recorded but removed, moved to
 * another operation, or given an earlier removal, before the release it was promised until. An
 * empty answer is what a release needs.
 */
export function releasedAliasProblems(args: {
  released: ReleasedAliases;
  operations: readonly { id: string; aliases: readonly OperationAlias[] }[];
  version: string;
}): string[] {
  const declared = new Map<
    string,
    { operation: string; removableFrom: string }
  >();
  for (const operation of args.operations) {
    for (const alias of operation.aliases) {
      declared.set(alias.command.join(" "), {
        operation: operation.id,
        removableFrom: alias.removableFrom,
      });
    }
  }
  const problems: string[] = [];
  for (const [words, now] of declared) {
    const record = args.released[words];
    const name = `The old name "nextly ${words}"`;
    if (record === undefined) {
      problems.push(
        `${name} of "${now.operation}" is not in released-aliases.json. Record it there, so a later release cannot drop it early.`
      );
    } else if (record.operation !== now.operation) {
      problems.push(
        `${name} is recorded for "${record.operation}", but "${now.operation}" now declares it.`
      );
    } else if (compareVersions(now.removableFrom, record.removableFrom) < 0) {
      problems.push(
        `${name} of "${now.operation}" may now be removed from ${now.removableFrom}, but it was promised until ${record.removableFrom}.`
      );
    }
  }
  for (const [words, record] of Object.entries(args.released)) {
    if (declared.has(words)) continue;
    if (compareVersions(args.version, record.removableFrom) < 0) {
      problems.push(
        `The old name "nextly ${words}" of "${record.operation}" was removed in ${args.version}, but it was promised until ${record.removableFrom}.`
      );
    }
  }
  return problems;
}
