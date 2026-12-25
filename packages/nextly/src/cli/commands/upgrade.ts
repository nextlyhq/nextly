/**
 * How `nextly upgrade` ends when it is run with a flag of the database work it
 * once did.
 *
 * The command once brought an existing database up to date. That work is
 * `nextly migrate`'s now, which also brings Nextly's own tables up to date,
 * and the flags that belonged to it (`--confirm-backed-up`, `--force`,
 * `--reconcile-core`, `--target-table-name`, `--force-unlock`,
 * `--accept-data-loss`) are still accepted so that a run with one ends
 * naming where the work went, having changed nothing: no package, no file
 * and no table. The command itself, which moves the project's Nextly
 * packages to one release, is built from the operation list
 * (`operations/core/upgrade`).
 *
 * @module cli/commands/upgrade
 */

import { CliError } from "../errors";

/**
 * How `nextly upgrade` ends, having changed nothing, when it is run with a
 * flag of the database work it used to do: each part of that work, and the
 * command that does it now.
 */
export function upgradeWorkMoved(): CliError {
  return new CliError("UPGRADE_WORK_MOVED", {
    what: "`nextly upgrade` no longer changes the database, and changed nothing.",
    why: "`nextly migrate` now moves the migration records of an earlier release, brings Nextly's own tables up to date, hashes passwords stored before this release, removes passwords kept in version history and converts roles holding a retired manage permission. `nextly i18n:convert-zoned-dates` converts translated date columns kept with a time zone. `nextly upgrade` moves the project's Nextly packages to a release, and takes none of the flags that work had.",
    next: "Run `nextly migrate` (`nextly migrate --backup-confirmed` where no terminal is attached). Once the release serves every instance, run `nextly i18n:convert-zoned-dates` if a start or `nextly migrate` named such a column. To move the packages, run `nextly upgrade` without the flag.",
  });
}
