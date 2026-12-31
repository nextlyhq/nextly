/**
 * The declaration of `nextly trash` and its subcommands: their arguments,
 * options and help, with each action loaded from `./trash` only when it runs.
 *
 * @experimental
 */
import type { Command } from "commander";

import { withDryRun } from "../dry-run";
import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { FLAG_HELP } from "../render/flags";

/** Register the `nextly trash` command group. */
export function registerTrashCommand(program: Command): void {
  const trash = program
    .command("trash")
    .description(
      "List, restore and empty deleted entries, kept for 30 days (experimental)"
    );

  declareFirstLine(
    trash
      .command("list")
      .description(
        "List deleted entries, newest first, with who deleted each and when"
      )
      .option("--collection <slug>", "Only this collection's entries")
      // A page of 20 and a cursor to the next, as every list from the
      // operation list pages, in the same flags' words.
      .option("--limit <n>", `${FLAG_HELP.limit} (1 to 100)`, "20")
      .option("--after <cursor>", FLAG_HELP.after)
      .action(
        lazyAction(async () => (await import("./trash")).trashListAction)
      ),
    DATABASE_LINE
  );

  declareFirstLine(
    withDryRun(trash.command("restore <id>"))
      .description(
        "Bring a deleted entry back as it was, as a draft where it had been published"
      )
      .option(
        "--collection <slug>",
        "Its collection, where two collections have a deleted entry with this id"
      )
      .action(
        lazyAction(async () => (await import("./trash")).trashRestoreAction)
      ),
    DATABASE_LINE
  );

  declareFirstLine(
    withDryRun(trash.command("empty"))
      .description("Remove deleted entries for good")
      .option("--collection <slug>", "Only this collection's entries")
      .action(
        lazyAction(async () => (await import("./trash")).trashEmptyAction)
      ),
    DATABASE_LINE
  );
}
