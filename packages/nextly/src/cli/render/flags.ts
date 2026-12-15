/**
 * The flags a built command takes, read from its operation's declaration, each with one meaning
 * on every command that takes it: `--json` on every one, `--dry-run` where a dry run returns the plan, `--no-wait` where
 * the run goes on in the background, `--fields` on every list and get, `--limit`, `--after` and
 * `--all` on every list, `--locale` where the operation reads or writes content, `--reveal`
 * where it can print a secret, and `--production-database` where a run on this machine can be
 * refused for its database's production stamp (a critical run, or one that removes data). A command whose operation declares none of these takes none of
 * them but `--json`, so an unknown flag is refused rather than ignored. The flags that carry the
 * operation's own input, `--data` and a flag per field, come from its input schema
 * (`input-flags.ts`).
 *
 * `--sudo`, `--accept <plan>` and `--force` are never among them: a run needing more rights asks
 * for them, a plan is accepted by its approval, and a destructive run takes its own consent.
 *
 * @module cli/render/flags
 * @experimental
 */
import { InvalidArgumentError, type Command } from "commander";

import type { OperationDefinition } from "../../operations/definition";
import { withDryRun } from "../dry-run";

import { addInputFlags } from "./input-flags";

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
      "input" | "positional" | "doors" | "level" | "raise" | "effects"
    >
  >;

/** The help line each flag carries on every command that takes it. */
export const FLAG_HELP = Object.freeze({
  json: "Write one JSON document to standard output, and everything else to standard error",
  noWait:
    "Return the background run's ID at once, without waiting for it to end",
  fields: "Return only these fields, separated by commas",
  limit: "Return at most this many",
  after: "Start after this cursor, from the page before",
  all: "Follow the cursor to the end, within the limit the command states",
  locale: "One language, by its code",
  reveal: "Print the secret, which is otherwise left out",
  productionDatabase:
    "Run it even though this database is stamped production, for this run only",
});

/**
 * Whether a run of `operation` on this machine can be refused for its
 * database's production stamp: it runs on this machine's door and is
 * critical (declared, or raised by a rule) or removes or overwrites data.
 * Only such a command takes `--production-database`.
 */
function mayNeedProductionLeave(operation: FlaggedOperation): boolean {
  if (operation.doors?.includes("local") !== true) return false;
  return (
    operation.level === "critical" ||
    (operation.raise ?? []).some(rule => rule.level === "critical") ||
    operation.effects?.destroys === true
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

/** Adds to `command` every flag `operation` declares a use for. */
export function addOperationFlags(
  command: Command,
  operation: FlaggedOperation
): void {
  const verb = operation.command.at(-1);
  // Every command writes the one document when asked (`output-mode.ts`).
  command.option("--json", FLAG_HELP.json);
  if (operation.dryRun) withDryRun(command);
  if (operation.long) command.option("--no-wait", FLAG_HELP.noWait);
  if (verb === "list" || verb === "get") {
    command.option("--fields <a,b>", FLAG_HELP.fields);
  }
  if (verb === "list") {
    command
      .option("--limit <n>", FLAG_HELP.limit, wholeFromOne)
      .option("--after <cursor>", FLAG_HELP.after)
      .option("--all", FLAG_HELP.all);
  }
  if (operation.content !== undefined) {
    command.option("--locale <code>", FLAG_HELP.locale);
  }
  if (operation.printsSecret === true) {
    command.option("--reveal", FLAG_HELP.reveal);
  }
  // Read for this one run only, never from configuration: a database stamped
  // production refuses a critical or data-losing run without it.
  if (mayNeedProductionLeave(operation)) {
    command.option("--production-database", FLAG_HELP.productionDatabase);
  }
  // Last, so a field of the input never takes a flag declared above.
  addInputFlags(command, operation);
}
