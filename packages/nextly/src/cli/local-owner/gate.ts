/**
 * The gate a command needing a person passes at its first connection to a database on this
 * machine: the person is resolved there, once a run, through that same connection, after the
 * command has loaded its configuration (which names the PostgreSQL schema the people are in) and
 * before it reads or writes anything else.
 *
 * Refused, the command ends there with exit 2 and the refusal's code: no administrator yet, a
 * chosen person who can no longer act, or a person without a permission the command needs
 * (`command-needs.ts`), asked as the admin would ask it. Setup work never reaches it, and neither does a database
 * that is not on this machine, which acts as it did before.
 *
 * Loaded only by a run that needs a person.
 *
 * @module cli/local-owner/gate
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { runDatabaseTarget } from "../environment";
import { actingPersonNotPermitted } from "../errors/areas/local-owner";
import type { CliError } from "../errors/cli-error";
import { reportCliError } from "../errors/report";
import { getCachedConfig } from "../utils/config-loader";

import { resolveActingPerson } from "./acting-person";
import { localOwnersFolder } from "./choice-store";
import { COMMAND_NEEDS } from "./command-needs";
import { entityRulesOf, unmetNeeds } from "./permitted";
import {
  runActingPerson,
  runNeedingPerson,
  settleRunPerson,
} from "./setup-only";

/** The run, as the program began it, when its command needs a person. */
type PersonRun = NonNullable<ReturnType<typeof runNeedingPerson>>;

/** The run's database, when it is one on this machine the gate holds a command to. */
function localDatabase() {
  const database = runDatabaseTarget();
  return database !== undefined &&
    database.place === "local" &&
    (database.kind === "sqlite" || database.kind === "server")
    ? database
    : undefined;
}

/**
 * The refusal that stops `run`, or undefined once its person is settled: no one to act as, or a
 * person without what the command needs, asked before the command reads or writes anything.
 */
async function refusalFor(
  adapter: DrizzleAdapter,
  run: PersonRun,
  database: NonNullable<ReturnType<typeof localDatabase>>
): Promise<CliError | undefined> {
  const person = await resolveActingPerson(adapter, {
    // The folder the run works in, `--cwd` included, as `nextly whoami --set` keys it.
    projectFolder: run.cwd,
    database,
    ownersFolder: localOwnersFolder(),
    command: run.command,
  });
  if (person.kind === "refused") return person.error;
  // The configuration the command loaded before connecting declares the rules, and tells a
  // slug's kind.
  const config = getCachedConfig()?.config;
  const needs = (COMMAND_NEEDS[run.command] ?? (() => []))(run.options, {
    singles: new Set((config?.singles ?? []).map(each => each.slug)),
    fieldGroups: new Set((config?.fieldGroups ?? []).map(each => each.slug)),
  });
  const unmet = await unmetNeeds(
    adapter,
    person,
    needs,
    entityRulesOf(config ?? {})
  );
  if (unmet.length > 0) {
    return actingPersonNotPermitted(person.name, run.command, unmet);
  }
  settleRunPerson(person);
  return undefined;
}

/**
 * Resolves the person a run acts as through `adapter`, or ends the run with the refusal. Does
 * nothing for setup work, a database not on this machine, or a person already resolved.
 */
export async function holdToLocalPerson(
  adapter: DrizzleAdapter
): Promise<void> {
  const run = runNeedingPerson();
  if (run === undefined || runActingPerson() !== undefined) return;
  const database = localDatabase();
  if (database === undefined) return;
  let refusal: CliError | undefined;
  try {
    refusal = await refusalFor(adapter, run, database);
  } catch (error) {
    // The command's own catch reports a read that failed; it never sees this connection again.
    await adapter.disconnect().catch(() => {});
    throw error;
  }
  if (refusal === undefined) return;
  await adapter.disconnect().catch(() => {});
  reportCliError(refusal, { verbose: run.verbose, noColor: run.noColor });
  // A refusal, not a failure: exit 2, as every refusal of the local owner rule ends, since
  // something named has to be fixed before the command can run.
  process.exit(2);
}
