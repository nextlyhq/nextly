/**
 * The declaration of `nextly migrate:create`: its options and help, with the
 * action loaded from `./migrate-create` only when the command runs.
 */
import type { Command } from "commander";

import { CURRENT_NAMES_SHOWN } from "../../domains/field-groups/services/field-group-names-shown";
import { ACCEPT_DATA_LOSS_HELP } from "../../domains/schema/migrate/data-loss-consent-help";
import { dialectOption } from "../dialect-option";
import { withDryRun } from "../dry-run";
import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";

export function registerMigrateCreateCommand(program: Command): void {
  // `--dry-run` carries the one meaning and help line it has everywhere.
  declareFirstLine(
    withDryRun(
      program
        .command("migrate:create")
        .description(
          "Create a new migration file from schema changes or for custom SQL"
        )
    )
      .argument("[name]", "Migration name (slug-cased, e.g., add_excerpt)")
      .option("--name <name>", "Migration name (alternate to positional arg)")
      .option("--blank", "Create an empty migration file for custom SQL", false)
      // The SQL is the dialect's, which needs no database: from the history, the environment or here.
      .addOption(dialectOption())
      // No `--non-interactive` of its own: the program's global one, with the
      // same spelling, is what `canPrompt` reads for this command's prompts.
      .option(
        "--accept-renames",
        "ADVANCED: auto-accept all rename candidates in non-interactive mode, a renamed field group's (its rows move to the new name) included; a field that looks moved and is declined as a move is never taken as a rename",
        false
      )
      // Asked at a terminal like a rename; without one, declined unless this accepts every one.
      .option(
        "--accept-moves",
        "With no terminal, carry every field that looks moved into or out of a group (same name and type) as a move, its values copied to the new place, instead of deleting it and adding it empty",
        false
      )
      .option(
        "--plugin <entry>",
        "Generate the PLUGIN's migration module (path to its entry, e.g. ./src/index.ts)"
      )
      .option(
        "--record-snapshot",
        "Write a migration that changes nothing, whose snapshot records which fields are translated, for a project whose latest snapshot predates that record. Run it with the config as last migrated",
        false
      )
      .option(
        "--field-group-names <naming>",
        `Move the migration history's field groups to the current names (${CURRENT_NAMES_SHOWN}): writes one migration that changes nothing. Move each database first with \`nextly migrate:field-groups --apply --backup-confirmed\`. The only value is \`current\``
      )
      .option(
        "--no-transaction",
        "Write a unit that runs outside a transaction: with --blank, a file whose first line is the marker; with --plugin, a module with transaction: false that you can edit"
      )
      // A migration that deletes data is written only with this consent, or a yes at a terminal.
      .option("--accept-data-loss [targets]", ACCEPT_DATA_LOSS_HELP)
      // Said before a script relies on it: a run with nothing to capture is
      // not a failure. The exit codes, added once every command is
      // registered, follow it.
      .addHelpText(
        "after",
        "\nWith no pending schema changes it says so, writes nothing and exits 0."
      )
      .action(
        lazyAction(
          async () => (await import("./migrate-create")).migrateCreateAction
        )
      ),
    DATABASE_LINE
  );
}
