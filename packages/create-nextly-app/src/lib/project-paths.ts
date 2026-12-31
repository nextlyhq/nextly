/**
 * Where a new project keeps what its tools write, as paths from the project.
 *
 * @module lib/project-paths
 */

/**
 * The folder `nextly migrate:create` writes a migration to and `nextly migrate`
 * reads it from: Nextly's own default (`DEFAULT_MIGRATIONS_DIR`), which a test
 * holds this to. The agent guide and the next steps name it from here.
 */
export const MIGRATIONS_DIR = "src/db/migrations";
