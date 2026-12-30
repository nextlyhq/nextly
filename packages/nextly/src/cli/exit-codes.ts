/**
 * What a command's exit status means, as the end of its `--help` says it: the
 * codes every command shares, then the codes that command adds. Each command's
 * own codes live here, by its full name, so its help and this list are one
 * thing.
 *
 * @module cli/exit-codes
 */
import type { Command } from "commander";

import { REPAIR_COLUMNS_EXIT_HELP } from "../domains/schema/repair-columns/exit-code";

import { MIGRATE_UNFINISHED_EXIT } from "./commands/migrate/unfinished-exit";
import { declaredFirstLine } from "./first-line";
import { COMMAND_KINDS } from "./local-owner/setup-only";
import {
  endsWithOperationExitCodes,
  exitCodesBlock,
} from "./render/exit-codes";
import { STARTUP_PROBE_ENV, STARTUP_PROBE_EXIT } from "./startup-probe";

/**
 * The codes every command ends with. The start-up probe's is among them, so a
 * run it stopped is named wherever a code is read, and no command uses that
 * code for anything else.
 */
const SHARED_EXIT_CODES = `0 done or nothing to do · 1 failed or refused · ${STARTUP_PROBE_EXIT} stopped by the start-up probe (${STARTUP_PROBE_ENV} is set) · 130 interrupted`;

/** The codes particular commands add, before the local owner rule's. */
const OWN_EXIT_CODES: Readonly<Record<string, readonly string[]>> = {
  // `aiTestOutcome`: a failed check ends the test with 2, with its report;
  // a test that couldn't run (AI not set up or turned off) ends with 1.
  "ai test": [
    "2 a check failed: a key, a model or a budget, each named with what to do",
  ],
  // `aiSetupExitStatus`: Test my key's failure, and each refusal before anything is changed.
  "ai setup": [
    "2 Test my key found a failure, or refused until something named is fixed: a key given as an argument, an answer with no flag, an env file git keeps, a provider the config must name",
    "5 with --site: a change waits for a person's approval on the site",
  ],
  // `migrateExitCode`: an edited applied file, and an applied one the folder
  // lacks, are told apart from any other failure. `MIGRATE_UNFINISHED_EXIT`:
  // nothing failed, but plugins' after-migrate work was cut short.
  migrate: [
    "2 an applied migration file was edited since it ran",
    "3 a migration the database records applied is missing from the migrations folder",
    `${MIGRATE_UNFINISHED_EXIT} the schema is applied, but plugins' after-migrate work was cut short: run nextly migrate again`,
  ],
  // `REPAIR_COLUMNS_EXIT`: when more than one holds, could not run (1), then
  // failed or interrupted (3), then differences remain (2).
  "repair-columns": REPAIR_COLUMNS_EXIT_HELP,
  // `COMPONENT_MAP_CHECK_EXIT`.
  "generate:types": [
    "with --check: 2 the component map is out of step with the config, 1 it could not be checked",
  ],
  // `endWithFindings`: any finding ends the check with 2; one it could not run ends with 1.
  "migrate:check": [
    "2 out of step: a finding in the migrations, their snapshots or the config",
  ],
  // The deploy gate's verdict (`outOfStepMigrations`); without --check the listing ends 0.
  "migrate:status": [
    "with --check: 2 the database and the migrations folder are out of step, 1 it could not tell (a migration in progress, a lock it cannot read, settings that name two databases)",
  ],
  // `runCreateAdmin`'s refusals before it connects: a database that is not on this machine, where a
  // site's first administrator is made on its setup page, and for `users create` a role it does
  // not make. Its other refusals end with 1.
  "users create": [
    "2 refused: a database not on this machine, or a role other than admin",
  ],
  "users create-admin": ["2 refused: a database not on this machine"],
  "users:create-admin": ["2 refused: a database not on this machine"],
  // The trash commands refuse a database that is not on this machine, and
  // `--cwd` naming another project, before anything is read, as the run path
  // refuses them (`cli/commands/trash.ts`).
  ...Object.fromEntries(
    ["trash empty", "trash list", "trash restore"].map(words => [
      words,
      [
        "2 refused: a database not on this machine, or --cwd naming another project",
      ],
    ])
  ),
  // `runMcp`'s refusals before anything is served; a missing package, or one at another version,
  // ends with 1, the server ending as the coding tool closes its end with 0.
  mcp: [
    "2 refused before serving: AI turned off, a database not on this machine, or a saved site that can't be reached as an agent (AI access Off, or not signed in)",
  ],
  // `nextly agents setup`'s refusals before it changes anything (`exitStatusOf`); an install or a
  // write that fails ends with 1.
  "agents setup": [
    "2 refused before anything changed: nobody to approve the plan without --yes, a coding tool Nextly doesn't set up, or no nextly installed",
  ],
  // `runWhoami`'s refusals.
  whoami: [
    "2 acts as no one: no administrator yet, the chosen person can no longer act, or the database is not on this machine",
  ],
};

/**
 * What a command that acts as a person adds (`local-owner/setup-only`): the local owner rule's
 * refusals, which end it with 2 before it changes anything.
 */
const PERSON_EXIT_CODES: readonly string[] = [
  "2 refused on a database on this machine: no administrator yet, or the person it acts as can no longer act or may not do this",
];

/**
 * What setup work that may reach a database adds: once the database has an administrator, the
 * chosen person can no longer act, and for a command that drops or rewrites data or accounts, the
 * person is no super-admin.
 */
const SETUP_EXIT_CODES: Readonly<Record<"setup" | "super-admin", string>> = {
  setup:
    "2 refused on a database on this machine with an administrator: the person chosen can no longer act",
  "super-admin":
    "2 refused on a database on this machine with an administrator: the person chosen can no longer act, or is not a super-admin",
};

/**
 * What every command that may reach a database adds: settings that name two different databases
 * are refused before either is opened (`cli/environment`).
 */
const SETTINGS_EXIT_CODE =
  "2 refused before opening a database: DB_DIALECT and DATABASE_URL name different databases";

/**
 * The codes `command`, named `words`, ends with beyond the shared ones: its own, then, where it
 * may reach a database (`first-line`'s declaration says whether it may), the refusal of settings
 * that disagree and the local owner rule's.
 */
function ownExitCodes(command: Command, words: string): readonly string[] {
  const own = COMMAND_EXIT_CODES[words] ?? [];
  const first = declaredFirstLine(command);
  const mayConnect =
    first !== undefined &&
    (first.kind === "database" ||
      (first.kind === "start" && first.database !== "no database"));
  if (!mayConnect) return own;
  const kind = COMMAND_KINDS[words];
  return kind === "setup" || kind === "super-admin"
    ? [...own, SETTINGS_EXIT_CODE, SETUP_EXIT_CODES[kind]]
    : [...own, SETTINGS_EXIT_CODE];
}

/**
 * The codes a command adds to the shared ones, keyed by its name as typed after
 * `nextly` (a subcommand with its parent's name before it, as `media orphans`).
 */
export const COMMAND_EXIT_CODES: Readonly<Record<string, readonly string[]>> = {
  ...OWN_EXIT_CODES,
  ...Object.fromEntries(
    Object.entries(COMMAND_KINDS)
      .filter(([, kind]) => kind === "person")
      .map(([words]) => [
        words,
        [...(OWN_EXIT_CODES[words] ?? []), ...PERSON_EXIT_CODES],
      ])
  ),
};

/** The block that ends a help: the shared codes, then `own`. */
function exitCodesHelp(own: readonly string[]): string {
  return exitCodesBlock(SHARED_EXIT_CODES, own);
}

/**
 * Ends the help of every command under `parent`, at any depth, with its exit codes; a command
 * built from the operation list already ends with its operation's, and takes no second block.
 */
function addCommandsExitCodesHelp(
  parent: Command,
  prefix: readonly string[]
): void {
  for (const command of parent.commands) {
    const path = [...prefix, command.name()];
    if (!endsWithOperationExitCodes(command)) {
      command.addHelpText(
        "after",
        exitCodesHelp(ownExitCodes(command, path.join(" ")))
      );
    }
    addCommandsExitCodesHelp(command, path);
  }
}

/**
 * Ends the program's help with the shared codes, and every command's, at any
 * depth, with its own. Run once every command is registered, so the block
 * comes after any help text the program or a command adds itself.
 */
export function addExitCodesHelp(program: Command): void {
  program.addHelpText("after", exitCodesHelp([]));
  addCommandsExitCodesHelp(program, []);
}
