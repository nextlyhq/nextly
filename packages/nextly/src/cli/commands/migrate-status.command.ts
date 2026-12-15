/**
 * The declaration of `nextly migrate:status`: its options and help, with the
 * action loaded from `./migrate-status` only when the command runs.
 */
import type { Command } from "commander";

import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/**
 * Register the migrate:status command with the program
 *
 * @param program - Commander program instance
 */
export function registerMigrateStatusCommand(program: Command): void {
  declareFirstLine(
    program
      .command("migrate:status")
      .description("Show current migration status")
      .option("--json", "Output as JSON for scripting/CI", false)
      .option(
        "--plugin <name>",
        "List <name>'s migrations instead of the app's"
      )
      .option(
        "--check",
        "Exit 0 when every migration is applied and none changed since, 2 when out of step, 1 when it could not tell (a migration in progress, a lock it cannot read, no database, settings that name two databases)",
        false
      )
      .action(
        lazyAction(
          async () => (await import("./migrate-status")).migrateStatusAction
        )
      ),
    DATABASE_LINE
  );
}
