/**
 * What is owed to the migrations before a build, where anything is: a migration
 * file, where the configuration, the plugin just added included, holds a change
 * of the schema or the permissions that no migration file records; or a snapshot,
 * where hand-written migrations keep that from being told.
 *
 * @module cli/commands/plugins-add/migration-owed
 */
import { resolve } from "node:path";

import type { CommandContext } from "../../context";
import { loadConfig } from "../../utils/config-loader";
import { createLogger } from "../../utils/logger";

/** What to do about a change no migration file records, in what a command says comes next. */
export const CREATE_MIGRATION_STEP =
  "Before you build or deploy, run `nextly migrate:create` and commit the files it writes: a build refuses a change of the schema or the permissions that no migration records.";

/**
 * The step owed before a build, or undefined where none is. Asked as `nextly
 * migrate:check` asks it, of the project's files alone. Where they can't be
 * read, the answer is none: the plugin is added, and a build that does refuse
 * names the command itself.
 */
export async function migrationStep(
  options: { cwd?: string; config?: string },
  logger: CommandContext["logger"]
): Promise<string | undefined> {
  const projectRoot = options.cwd ?? process.cwd();
  try {
    // Loaded for an add that has gone through, not with the command, which
    // loads no database dialect before it connects.
    const [
      { nothingUnwritten, unwrittenChangesOf },
      { unverifiableHistoryNotice },
      { projectDialect },
    ] = await Promise.all([
      import("../../../domains/schema/migrate/unwritten-changes"),
      import("../../../domains/schema/migrate/hand-written-history"),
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
    if (changes.unverifiable !== undefined) {
      return unverifiableHistoryNotice(changes.unverifiable);
    }
    return nothingUnwritten(changes) ? undefined : CREATE_MIGRATION_STEP;
  } catch (error) {
    logger.debug(
      `Whether a migration file is owed could not be told: ${String(error)}`
    );
    return undefined;
  }
}
