/**
 * `nextly whoami`: who the command line acts as on this project's database.
 *
 * On a database on this machine it prints `local · <database> · as <name> (<role>)`: the person
 * chosen with `--set` for this project and database, or else the earliest-created active
 * administrator, with the role the admin's Users screen shows them with. The database reads as
 * the run's line names it, so the two never disagree.
 *
 * `--set <email>` chooses an active person of the database, kept in the person's own settings
 * folder and never in the project, then prints the same line.
 *
 * It exits 2 where the command line acts as no one: no administrator yet, a chosen person who
 * can no longer act, or a database that is not on this machine, where it acts as no one until
 * the command line is signed in to the site.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @module cli/commands/whoami
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";

import {
  databaseTarget,
  databaseText,
  type DatabaseTarget,
} from "../database-target";
import { runDatabaseTarget } from "../environment";
import { exitWithError, printCliError } from "../errors";
import {
  firstAdminMissing,
  localOwnerNotFound,
} from "../errors/areas/local-owner";
import { resolveActingPerson } from "../local-owner/acting-person";
import {
  localOwnersFolder,
  ownerKey,
  writeOwnerChoice,
} from "../local-owner/choice-store";
import type { ResolvedPerson } from "../local-owner/person";
import { localPeopleOn } from "../local-owner/read-users";
import { openDryRunAdapter, type MissingDatabase } from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import type { Logger } from "../utils/logger";

import { commandRun } from "./command-run";

/** The command's option. */
export interface WhoamiOptions {
  /** `--set <email>`: the person to act as on this project and database from now on. */
  set?: string;
}

/** An open database, and how to let it go. */
interface OpenDatabase {
  adapter: DrizzleAdapter;
  close(): Promise<void>;
}

/** What the command reads from outside, so it can be driven without a terminal. */
export interface WhoamiIo {
  /** The database the run uses, as its line names it. */
  database: Pick<DatabaseTarget, "target" | "dialect" | "place">;
  /** The project folder the command runs in. */
  projectFolder: string;
  /** The record of choices (`localOwnersFolder()`). */
  ownersFolder: string;
  /** Opens the database without creating or changing it; `missing` where it is not there. */
  open(): Promise<OpenDatabase | MissingDatabase>;
  /** Prints one line of the command's answer. */
  write(line: string): void;
}

/** The answer for a person: `local · <database> · as <name> (<role>)`. */
function whoamiLine(
  database: Pick<DatabaseTarget, "target" | "dialect">,
  person: Pick<ResolvedPerson, "name" | "role">
): string {
  return `local · ${databaseText(database)} · as ${person.name} (${person.role})`;
}

/** Prints `error` in the error shape and answers the refusal's exit code. */
function refuse(logger: Logger, error: Parameters<typeof printCliError>[1]): 2 {
  printCliError(logger, error);
  return 2;
}

/**
 * Chooses the person `email` names for this project and database, when they are an active person
 * of a database that has an administrator; answers the refusal's code otherwise, writing nothing.
 */
async function choose(
  email: string,
  adapter: DrizzleAdapter,
  io: WhoamiIo,
  logger: Logger
): Promise<0 | 2> {
  const people = localPeopleOn(adapter);
  if (
    !(await people.hasPeopleTables()) ||
    (await people.earliestActiveAdmin()) === undefined
  ) {
    return refuse(logger, firstAdminMissing("whoami --set"));
  }
  const person = await people.personByEmail(email);
  if (person === undefined || !person.isActive) {
    return refuse(logger, localOwnerNotFound(email));
  }
  await writeOwnerChoice(
    io.ownersFolder,
    await ownerKey(io.projectFolder, io.database),
    { userId: person.id, email: person.email }
  );
  logger.success(
    `The command line acts as ${person.email} on this project and database from now on.`
  );
  return 0;
}

/**
 * Runs the command; resolves to its exit code: 0 with a person, 2 where it acts as no one.
 */
export async function runWhoami(
  options: WhoamiOptions,
  io: WhoamiIo,
  logger: Logger
): Promise<0 | 2> {
  if (io.database.place !== "local") {
    // Nobody is invented for a database that is not on this machine: the command line acts as
    // someone there only once it is signed in to the site.
    io.write(
      `LIVE database ${databaseText(io.database)} · acts as no one here`
    );
    io.write(
      "Next: sign this command line in to the site with `nextly login <url>`."
    );
    return 2;
  }
  const opened = await io.open();
  // A database file not made yet has no one in it.
  if ("missing" in opened) {
    return refuse(
      logger,
      firstAdminMissing(options.set === undefined ? "whoami" : "whoami --set")
    );
  }
  try {
    if (options.set !== undefined) {
      const chosen = await choose(options.set, opened.adapter, io, logger);
      if (chosen !== 0) return chosen;
    }
    const person = await resolveActingPerson(opened.adapter, {
      projectFolder: io.projectFolder,
      database: io.database,
      ownersFolder: io.ownersFolder,
      command: "whoami",
    });
    if (person.kind === "refused") return refuse(logger, person.error);
    io.write(whoamiLine(io.database, person));
    return 0;
  } finally {
    await opened.close();
  }
}

/**
 * Opens the run's database read-only, after the configuration that names its PostgreSQL schema:
 * asking who the command line acts as changes nothing, and creates no database.
 */
async function openReadOnly(options: {
  config?: string;
  cwd?: string;
}): Promise<OpenDatabase | MissingDatabase> {
  await loadConfig({ configPath: options.config, cwd: options.cwd });
  const database = databaseEnvOrThrow();
  const opened = await openDryRunAdapter({
    dialect: database.dialect,
    databaseUrl: database.databaseUrl,
  });
  if ("missing" in opened) return opened;
  return {
    adapter: opened as unknown as DrizzleAdapter,
    close: () => opened.disconnect(),
  };
}

/** The action of `nextly whoami`, loaded when it runs. */
export async function whoamiAction(
  cmdOptions: WhoamiOptions,
  cmd: Command
): Promise<void> {
  const { context, options } = commandRun(cmdOptions, cmd);
  try {
    // A database that is not set is named as every command names it.
    databaseEnvOrThrow();
    // The run's one reading of its database; read the same way where no environment was loaded,
    // as when the action is called directly.
    const database =
      runDatabaseTarget() ??
      databaseTarget({
        url: process.env.DATABASE_URL,
        dialect: process.env.DB_DIALECT,
        env: process.env,
        folder: process.cwd(),
      });
    const code = await runWhoami(
      options,
      {
        database,
        // The folder the run works in, `--cwd` included, as the gate keys a choice.
        projectFolder: options.cwd ?? process.cwd(),
        ownersFolder: localOwnersFolder(),
        open: () => openReadOnly(options),
        write: line => {
          process.stdout.write(`${line}\n`);
        },
      },
      context.logger
    );
    if (code === 2) process.exitCode = 2;
  } catch (error) {
    exitWithError(context.logger, error);
  }
}
