/**
 * The declaration of `nextly users`: `users create --role admin`, which makes the first
 * administrator on a database on this machine, and `users create-admin`, which stays as its
 * alias for first setup. Both run `./create-admin` when they run, as `users:create-admin` does.
 *
 * Without a password in `NEXTLY_ADMIN_PASSWORD` or typed at a prompt, the account is made with
 * none and a one-time sign-in link is printed, so an agent or a CI job finishes setup with no
 * browser step before it.
 *
 * @module cli/commands/users-create.command
 * @experimental
 */
import { Command } from "commander";

import type { CommandContext, GlobalOptions } from "../context";
import { withDryRun } from "../dry-run";
import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";

import { ADMIN_PASSWORD_ENV } from "./create-admin.command";

/** What both spellings say of the password, for their help. */
const PASSWORD_HELP = `password from ${ADMIN_PASSWORD_ENV} or a prompt; without one, a one-time sign-in link is printed`;

/** Declares `--email` and `--name` and the action, the same for both spellings. */
function withAccountOptions(
  command: Command,
  createContext: (options: GlobalOptions) => CommandContext,
  takesRole: boolean
): Command {
  return withDryRun(command)
    .option("--email <email>", "The administrator's email")
    .option(
      "--name <name>",
      "The administrator's name (default: the email's part before the @)"
    )
    .action(
      lazyAction(async () =>
        (await import("./create-admin")).createAdminAction(createContext, {
          takesRole,
        })
      )
    );
}

/**
 * `nextly users`, with `create` and its alias `create-admin`.
 *
 * @experimental
 */
export function createUsersCommand(
  createContext: (options: GlobalOptions) => CommandContext
): Command {
  const users = new Command("users").description(
    "Work with the site's accounts (experimental)"
  );
  declareFirstLine(
    withAccountOptions(
      users
        .command("create")
        .description(
          `Create the first administrator in a database on this machine (experimental; ${PASSWORD_HELP})`
        )
        .option("--role <role>", "The account's role: admin, the one it makes"),
      createContext,
      true
    ),
    DATABASE_LINE
  );
  declareFirstLine(
    withAccountOptions(
      users
        .command("create-admin")
        .description(
          `Same as \`users create --role admin\`, for first setup (experimental; ${PASSWORD_HELP})`
        ),
      createContext,
      false
    ),
    DATABASE_LINE
  );
  return users;
}
