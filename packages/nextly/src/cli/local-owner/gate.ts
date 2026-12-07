/**
 * The gate a command needing a person passes at its first connection to a database on this
 * machine: the person is resolved there, once a run, through that same connection, after the
 * command has loaded its configuration (which names the PostgreSQL schema the people are in) and
 * before it reads or writes anything else.
 *
 * Refused, the command ends there with exit 2 and the refusal's code: no administrator yet, or a
 * chosen person who can no longer act. Setup work never reaches it, and neither does a database
 * that is not on this machine, which acts as it did before.
 *
 * Loaded only by a run that needs a person.
 *
 * @module cli/local-owner/gate
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { runDatabaseTarget } from "../environment";
import { reportCliError } from "../errors/report";

import { resolveActingPerson } from "./acting-person";
import { localOwnersFile } from "./choice-store";
import {
  runActingPerson,
  runNeedingPerson,
  settleRunPerson,
} from "./setup-only";

/**
 * Resolves the person a run acts as through `adapter`, or ends the run with the refusal. Does
 * nothing for setup work, a database not on this machine, or a person already resolved.
 */
export async function holdToLocalPerson(
  adapter: DrizzleAdapter
): Promise<void> {
  const run = runNeedingPerson();
  if (run === undefined || runActingPerson() !== undefined) return;
  const database = runDatabaseTarget();
  if (
    database === undefined ||
    database.place !== "local" ||
    (database.kind !== "sqlite" && database.kind !== "server")
  ) {
    return;
  }
  let person;
  try {
    person = await resolveActingPerson(adapter, {
      projectFolder: process.cwd(),
      database,
      settingsFile: localOwnersFile(),
      command: run.command,
    });
  } catch (error) {
    // The command's own catch reports a read that failed; it never sees this connection again.
    await adapter.disconnect().catch(() => {});
    throw error;
  }
  if (person.kind === "refused") {
    await adapter.disconnect().catch(() => {});
    reportCliError(person.error, {
      verbose: run.verbose,
      noColor: run.noColor,
    });
    // A refusal, not a failure: exit 2, as every refusal of the local owner rule ends, since
    // something named has to be fixed before the command can run.
    process.exit(2);
  }
  settleRunPerson(person);
}
