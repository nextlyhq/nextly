/**
 * The flags a built command takes, read from its operation's declaration, each with one meaning
 * on every command that takes it: `--json` on every one, `--dry-run` where a dry run returns the
 * plan, `--no-wait` where the run goes on in the background or can be held for a person's approval
 * on a live site, `--fields` on a list or a get, and `--limit`, `--after` and `--all` on a list,
 * each where the operation's input can take it, `--locale` where the operation reads or writes
 * content, `--reveal` where it can print a secret, `--production-database` where a run on this
 * machine can be refused for its database's production stamp (a critical run, or one that removes
 * data), and `--yes` where a run on a live site may write, to answer its routine question
 * (`cli/site-questions`). A command whose operation declares none of these takes none of
 * them but `--json`, so an unknown flag is refused rather than ignored. The flags that carry the
 * operation's own input, `--data` and a flag per field, come from its input schema
 * (`input-flags.ts`).
 *
 * `--sudo`, `--accept <plan>` and `--force` are never among them: a run needing more rights asks
 * for them, a plan is accepted by its approval, and a destructive run takes its own consent. A
 * flag the operation keeps for work it no longer does (`retiredFlags`) is taken, hidden from help,
 * only so a run given it can end saying where that work went (`operations/run/cli.ts`).
 *
 * @module cli/render/flags
 * @experimental
 */
import { InvalidArgumentError, Option, type Command } from "commander";

import { mayRefuseForProductionStamp } from "../../domains/agent-access/policy/policy";
import type { OperationDefinition } from "../../operations/definition";
import { commandLists } from "../../operations/list-commands";
import { mayWrite } from "../../operations/start-up-checks";
import { withDryRun } from "../dry-run";

import { addInputFlags, inputTakes } from "./input-flags";

/**
 * What an operation declares that decides its command's flags: its input schema, where given,
 * decides the flags that carry its own input (`input-flags.ts`).
 */
export type FlaggedOperation = Pick<
  OperationDefinition,
  "command" | "dryRun" | "long" | "printsSecret" | "content"
> &
  Partial<
    Pick<
      OperationDefinition,
      | "input"
      | "positional"
      | "localQuestion"
      | "doors"
      | "level"
      | "raise"
      | "effects"
      | "retiredFlags"
      | "secretInputs"
    >
  > & {
    /** Fields its command puts into the input itself, which take no flag (`input-flags.ts`). */
    readonly preset?: Readonly<Record<string, string>>;
  };

/** The help line each flag carries on every command that takes it. */
export const FLAG_HELP = Object.freeze({
  json: "Write one JSON document to standard output, and everything else to standard error",
  noWait:
    "Don't wait: return a background run's ID, or a held run's approval request, at once",
  fields: "Return only these fields, separated by commas",
  limit: "Return at most this many",
  after: "Start after this cursor, from the page before",
  all: "Follow the cursor to the end, within the limit the command states",
  locale: "One language, by its code",
  reveal: "Print the secret, which is otherwise left out",
  productionDatabase:
    "Run it even though this database is stamped production, for this run only",
  yes: "Answer yes to a live site's routine question; never to removing content or media",
  yesHere: "Answer yes to the question this command asks before it writes",
});

/**
 * The help line of a flag kept for work the command no longer does. Never shown, since the flag
 * is hidden from help, but read by anything that lists the command's options.
 */
const RETIRED_FLAG_HELP =
  "No longer does anything: a run given it ends naming what does that work now";

/**
 * Whether a run of `operation` may write on a live site: one that may write (`mayWrite`: a level
 * above `read`, a rule that raises it, or a long run), on a live site's door. Such a run can be
 * held for a person's approval, which the command line then waits on, and can be asked about at
 * the person's terminal before it is sent. The level its input reaches is what both weigh, so a
 * read a rule can raise counts too.
 */
function writesOnSite(operation: FlaggedOperation): boolean {
  return (
    (operation.doors ?? []).includes("site") &&
    operation.level !== undefined &&
    mayWrite({
      level: operation.level,
      raise: operation.raise,
      long: operation.long,
    })
  );
}

/** `--limit`'s value: a whole number from 1, refused at parse time otherwise. */
function wholeFromOne(value: string): number {
  const count = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(count) || count < 1) {
    throw new InvalidArgumentError("Give a whole number from 1.");
  }
  return count;
}

/**
 * Adds the flags of a list or a get, each only where the operation's input can take it, so the
 * help shows no flag that a run of the command would refuse.
 */
function addListFlags(command: Command, operation: FlaggedOperation): void {
  const lists = commandLists(operation.command);
  const takes = (field: string) => inputTakes(operation.input, field);
  if ((lists || operation.command.at(-1) === "get") && takes("fields")) {
    command.option("--fields <a,b>", FLAG_HELP.fields);
  }
  if (!lists) return;
  if (takes("limit")) {
    command.option("--limit <n>", FLAG_HELP.limit, wholeFromOne);
  }
  if (takes("after")) command.option("--after <cursor>", FLAG_HELP.after);
  if (takes("all")) command.option("--all", FLAG_HELP.all);
}

/** Adds to `command` every flag `operation` declares a use for. */
export function addOperationFlags(
  command: Command,
  operation: FlaggedOperation
): void {
  // Every command writes the one document when asked (`output-mode.ts`).
  command.option("--json", FLAG_HELP.json);
  if (operation.dryRun) withDryRun(command);
  if (operation.long || writesOnSite(operation)) {
    command.option("--no-wait", FLAG_HELP.noWait);
  }
  // Only where a run can be asked about: on a command that can't write on a live site, and that
  // declares no question of its own on this machine (`localQuestion`), there is no question to
  // answer, so `--yes` there is refused as unknown rather than taken and ignored. On a command that
  // can write on a site, run on this machine with no site, the run path refuses it
  // (`yesWithoutSite`).
  if (operation.localQuestion !== undefined) {
    command.option("--yes", FLAG_HELP.yesHere);
  } else if (writesOnSite(operation)) {
    command.option("--yes", FLAG_HELP.yes);
  }
  addListFlags(command, operation);
  if (operation.content !== undefined) {
    command.option("--locale <code>", FLAG_HELP.locale);
  }
  if (operation.printsSecret === true) {
    command.option("--reveal", FLAG_HELP.reveal);
  }
  // Read for this one run only, never from configuration: offered exactly where the approval
  // policy says a run could be refused for its database's production stamp, by its own answer.
  if (mayRefuseForProductionStamp(operation)) {
    command.option("--production-database", FLAG_HELP.productionDatabase);
  }
  // Hidden, and before the input's flags, so no field of the input takes one of them.
  for (const flags of operation.retiredFlags?.flags ?? []) {
    command.addOption(new Option(flags, RETIRED_FLAG_HELP).hideHelp());
  }
  // Last, so a field of the input never takes a flag declared above.
  addInputFlags(command, operation);
}
