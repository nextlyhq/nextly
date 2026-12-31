/**
 * The declaration of `nextly users:create-admin`: its options and help, with
 * the action loaded from `./create-admin` only when the command runs.
 */
import type { Command } from "commander";

import type { CommandContext, GlobalOptions } from "../context";
import { withDryRun } from "../dry-run";
import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";

import { ADMIN_PASSWORD_ENV, CREATE_ADMIN_COMMAND } from "./command-words";

/** Register `nextly users:create-admin`. */
export function registerCreateAdminCommand(
  program: Command,
  createContext: (options: GlobalOptions) => CommandContext
): void {
  // `--dry-run` carries the one meaning and help line it has everywhere.
  declareFirstLine(
    withDryRun(
      program
        .command(CREATE_ADMIN_COMMAND)
        .description(
          `Create the first administrator in this install's database (password from ${ADMIN_PASSWORD_ENV} or a prompt; without one, a one-time sign-in link is printed)`
        )
    )
      .option("--email <email>", "The administrator's email")
      .option("--name <name>", "The administrator's name")
      .action(
        lazyAction(async () =>
          (await import("./create-admin")).createAdminAction(createContext)
        )
      ),
    DATABASE_LINE
  );
}
