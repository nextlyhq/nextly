/**
 * The declaration of `nextly setup token`, and of its old name `nextly setup-token`: its options
 * and help, with the action loaded from `./setup-token` only when the command runs.
 *
 * The old name keeps working, hidden from help: it runs the same command with the same flags and
 * first says on standard error what the command is called now, so a `--json` document on standard
 * output stays whole.
 */
import type { Command } from "commander";

import type { CommandContext, GlobalOptions } from "../context";
import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";
import { oldNameNotice } from "../render/aliases";

import { SETUP_TOKEN_WORDS } from "./command-words";

/** The words of the command's old name. */
const OLD_SETUP_TOKEN_WORDS = ["setup-token"] as const;

/**
 * From when the old name may stop working: not before the first beta release, and at least three
 * releases after the one that renames it, whichever is later; the first beta is the later one.
 */
const OLD_NAME_REMOVABLE_FROM = "the first beta release";

/** Gives `command` the setup token command's options, help and action. */
function defineSetupTokenCommand(
  command: Command,
  createContext: (options: GlobalOptions) => CommandContext
): Command {
  // `--generate` touches nothing, so the run starts with its own line; one that
  // replaces the token names its database when it connects (once a run).
  // `--dry-run` carries the one meaning and help line it has everywhere.
  return declareFirstLine(
    withDryRun(
      command.description(
        "Replace the production setup token, or make a value for NEXTLY_SETUP_TOKEN; printed only with --reveal"
      )
    )
      .option(
        "--generate",
        "Make a value suitable for NEXTLY_SETUP_TOKEN, touching nothing",
        false
      )
      // The token is a secret: printed, it stays in terminal logs and agents' transcripts.
      .option(
        "--reveal",
        "Print the secret, which is otherwise left out",
        false
      )
      .option(
        "--json",
        "Write one JSON document to standard output, and everything else to standard error",
        false
      )
      .action(
        lazyAction(async () =>
          (await import("./setup-token")).setupTokenAction(createContext)
        )
      ),
    startLine("Setting up the setup token...", "may connect")
  );
}

/**
 * Register `nextly setup token` and its old name `nextly setup-token`. The program hands in its
 * context factory, so this module imports nothing at runtime from the program that imports it.
 */
export function registerSetupTokenCommand(
  program: Command,
  createContext: (options: GlobalOptions) => CommandContext
): void {
  const setup = program
    .command(SETUP_TOKEN_WORDS[0])
    .description("Set up a production install before its first administrator");
  defineSetupTokenCommand(setup.command(SETUP_TOKEN_WORDS[1]), createContext);

  const notice = oldNameNotice(
    OLD_SETUP_TOKEN_WORDS,
    SETUP_TOKEN_WORDS,
    OLD_NAME_REMOVABLE_FROM
  );
  defineSetupTokenCommand(
    program.command(OLD_SETUP_TOKEN_WORDS[0], { hidden: true }),
    createContext
  ).hook("preAction", () => {
    process.stderr.write(`${notice}\n`);
  });
}
