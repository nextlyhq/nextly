/**
 * The declaration of `nextly plugins` and its subcommands: their arguments,
 * options and help, with each action loaded from `./plugins` only when it
 * runs.
 */
import type { Command } from "commander";

import { ACCEPT_DATA_LOSS_HELP } from "../../domains/schema/migrate/data-loss-consent-help";
import { withBusyTableBounds } from "../busy-table-options";
import { withDryRun } from "../dry-run";
import { DATABASE_LINE, declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

import { defineAddCommand } from "./add.command";

/** Register the `nextly plugins` command group (D48). */
export function registerPluginsCommand(program: Command): void {
  const plugins = program
    .command("plugins")
    .description("Add, install and inspect plugins");

  // The one command that adds a plugin to a site; `nextly add` is the same.
  defineAddCommand(plugins.command("add <package>"));

  // Moves an added plugin to a newer version through the add's plan and apply.
  declareFirstLine(
    withDryRun(
      plugins
        .command("update [name]")
        .description(
          "Check that a newer version fits and show what changes; once approved, apply it as one step, and put every file back if any step fails"
        )
    )
      .option("--all", "Update every plugin the project has added", false)
      .option(
        "--option <name=value>",
        "A value the newer version asks for; repeat for each",
        (value: string, previous: string[]) => [...previous, value],
        []
      )
      .option("--plan", "Show the plan; change nothing", false)
      .option(
        "--json",
        "Give the plan, and what was applied, as one JSON document; applying needs --yes",
        false
      )
      .option(
        "--yes",
        "Apply the plan without asking; needed with no terminal or with --json",
        false
      )
      // Declared so a run aimed at a site is refused in the command's own
      // words: plugins change in code, then are committed and deployed.
      .option(
        "--site <name>",
        "Refused: plugins are updated on your machine, then deployed"
      )
      .action(
        lazyAction(async () => (await import("./plugins-update")).updateAction)
      ),
    startLine("Reading the plugin to update...", {
      untimed:
        "reads the package registry and installs a package before it connects, and a plan or a dry run does neither",
    })
  );

  declareFirstLine(
    plugins
      .command("list")
      .description("List installed plugins and their contributions")
      .action(
        lazyAction(async () => (await import("./plugins")).pluginsListAction)
      ),
    startLine("Listing plugins...", "no database")
  );

  // `--dry-run` and the busy-table bounds carry the one meaning and help they have everywhere.
  declareFirstLine(
    withBusyTableBounds(
      withDryRun(
        plugins
          .command("install [name]")
          .description(
            "Apply a plugin's migrations and run its onInstall hook, or every configured plugin's with --all"
          )
      )
    )
      .option(
        "--all",
        "Install every configured plugin, dependencies first",
        false
      )
      // A pending module that deletes data takes the data-loss consent, as
      // `nextly migrate` asks for the same module.
      .option("--accept-data-loss [targets]", ACCEPT_DATA_LOSS_HELP)
      .action(
        lazyAction(async () => (await import("./plugins")).pluginsInstallAction)
      ),
    DATABASE_LINE
  );

  // A module's DOWN waits for a busy table as its UP does.
  declareFirstLine(
    withBusyTableBounds(
      withDryRun(
        plugins
          .command("uninstall <name>")
          .description("Undo a plugin's schema and run its onUninstall hook")
      )
    )
      .option("--keep-data", "Leave the plugin's tables in place", false)
      // A full uninstall drops the plugin's tables, which takes the data-loss
      // consent; `--keep-data` drops nothing and needs none.
      .option("--accept-data-loss [targets]", ACCEPT_DATA_LOSS_HELP)
      // Still accepted, so a script passing it is not refused as malformed, but
      // it no longer consents to dropping tables: no `--yes` authorises
      // deleting data, and the refusal says so.
      .option(
        "--yes",
        "No longer consents to dropping tables; use --accept-data-loss",
        false
      )
      .action(
        lazyAction(
          async () => (await import("./plugins")).pluginsUninstallAction
        )
      ),
    DATABASE_LINE
  );

  declareFirstLine(
    plugins
      .command("info <name>")
      .description(
        "Show one plugin's details (collections, permissions, routes, admin)"
      )
      .action(
        lazyAction(async () => (await import("./plugins")).pluginsInfoAction)
      ),
    startLine("Reading the plugin...", "no database")
  );
}
