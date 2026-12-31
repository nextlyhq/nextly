/**
 * The code `nextly migrate` ends with when its schema is applied and nothing
 * failed, but event handlers a plugin's `onMigrate` set off were still running
 * at the time limit and were stopped. Its own code, so a deploy script tells
 * unfinished work from a failure (1) and from a refused migration file (2, 3);
 * running `nextly migrate` again finishes the work. None of the codes every
 * operation shares (`SHARED_EXIT_CODES`): 5 there waits for a person's approval.
 *
 * A module of its own, so the help that lists the code loads nothing of the
 * run.
 *
 * @module cli/commands/migrate/unfinished-exit
 */

/** The exit code of a migrate that left plugins' after-migrate work unfinished. */
export const MIGRATE_UNFINISHED_EXIT = 6;
