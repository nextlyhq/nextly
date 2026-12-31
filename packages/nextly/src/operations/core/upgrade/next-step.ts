/**
 * What to run once `nextly upgrade` has moved the packages: the database step, in the words both
 * places that name it use. The upgrade's closing line says it, and so does a refresh of the coding
 * tools stopped part way, which ends the run before that line.
 *
 * Its own module, holding the words alone, because core's operation list reads it and a running
 * site's build reads that list: the refresh, which says it too, starts the project's `nextly` bin
 * (`cli/commands/upgrade-coding-tools.ts`), which no site may reach.
 *
 * @module operations/core/upgrade/next-step
 * @experimental
 */

/** The database step after a move, as a clause: "run `nextly migrate:create`, …, then `nextly migrate`". */
export const UPGRADE_NEXT_STEP =
  "run `nextly migrate:create`, which captures a migration if this release changes your schema and says so if it does not, then `nextly migrate`";
