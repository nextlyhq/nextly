/**
 * Whether `nextly migrate:create` is owed before a build: whether the
 * configuration, the plugin just added included, holds a change of the schema
 * or the permissions that no migration file records.
 *
 * @module cli/commands/plugins-add/migration-owed
 */
import { resolve } from "node:path";

import type { CommandContext } from "../../context";
import { loadConfig } from "../../utils/config-loader";
import { createLogger } from "../../utils/logger";

/** What to do about it, in what a command says comes next. */
export const CREATE_MIGRATION_STEP =
  "Before you build or deploy, run `nextly migrate:create` and commit the files it writes: a build refuses a change of the schema or the permissions that no migration records.";

/**
 * Asked as `nextly migrate:check` asks it, of the project's files alone. Where
 * it can't be told, the answer is no: the plugin is added, and a build that
 * does refuse names the command itself.
 */
export async function migrationOwed(
  options: { cwd?: string; config?: string },
  logger: CommandContext["logger"]
): Promise<boolean> {
  const projectRoot = options.cwd ?? process.cwd();
  try {
    // Loaded for an add that has gone through, not with the command, which
    // loads no database dialect before it connects.
    const [{ nothingUnwritten, unwrittenChangesOf }, { projectDialect }] =
      await Promise.all([
        import("../../../domains/schema/migrate/unwritten-changes"),
        import("../../utils/project-dialect"),
      ]);
    const { config, deferredExtends } = await loadConfig({
      configPath: options.config,
      cwd: options.cwd,
    });
    const migrationsDir = resolve(projectRoot, config.db.migrationsDir);
    const changes = await unwrittenChangesOf({
      config,
      ...(deferredExtends === undefined ? {} : { deferredExtends }),
      projectRoot,
      migrationsDir,
      dialect: await projectDialect({
        migrationsDir,
        ask: () => Promise.reject(new Error("no database is set")),
      }),
      // Its warnings are for the command that writes the file.
      logger: createLogger({ quiet: true }),
    });
    return !nothingUnwritten(changes);
  } catch (error) {
    logger.debug(
      `Whether a migration file is owed could not be told: ${String(error)}`
    );
    return false;
  }
}
