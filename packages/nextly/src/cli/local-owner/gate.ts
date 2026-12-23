/**
 * The gate every command passes at its first connection to a database on this machine: the person
 * it acts as is resolved there, once a run, through that same connection, after the command has
 * loaded its configuration (which names the PostgreSQL schema the people are in) and before it
 * reads or writes anything else.
 *
 * The person is the one chosen for the folder the connection is made from and the database it
 * reaches, the process's own folder at that moment: where the command's environment and a
 * relative SQLite path were read from. So the choice and the connection always come from one
 * place, whatever `--cwd` names, and `nextly whoami`, which enters its project before it
 * connects, keys a choice the same way.
 *
 * Refused, the command ends there with exit 2 (`refusalStatus`) and the refusal's code:
 * - a command that works on the site's data, before any administrator exists;
 * - any command, once one exists, whose chosen person can no longer act, or whose record of
 *   choices cannot be read;
 * - a command that drops or rewrites data or accounts, for a person who is not a super-admin;
 * - a person without what a data command needs (`command-needs.ts`), asked as the admin asks it.
 *
 * Before any administrator exists, setup work runs as no one. A database that is not on this
 * machine is not held here, and acts as it did before.
 *
 * Loaded only by a run that connects.
 *
 * @module cli/local-owner/gate
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { dataLossConsentHonoured } from "../../domains/schema/migrate/data-loss-consent-check";
import { isSuperAdminOrRefuse } from "../../services/lib/permissions";
import { schemaDatabaseUrl } from "../../shared/lib/database-url";
import { runDatabaseTarget } from "../environment";
import {
  actingPersonNotPermitted,
  localOwnerMayNotDeleteData,
  localOwnerNotSuperAdmin,
} from "../errors/areas/local-owner";
import type { CliError } from "../errors/cli-error";
import { exitWithError } from "../errors/report";
import { refusalStatus } from "../errors/run-refusal";
import { getCachedConfig } from "../utils/config-loader";

import { resolveActingPerson } from "./acting-person";
import {
  databaseIn,
  heldOnThisMachine,
  localOwnersFolder,
} from "./choice-store";
import { COMMAND_NEEDS } from "./command-needs";
import { unmetNeeds } from "./permitted";
import type { ActingPerson } from "./person";
import {
  gateThrowsRefusals,
  markGateRefusal,
  passRunBy,
  refuseDataLossConsent,
  runToHold,
  settleRunPerson,
} from "./setup-only";

/** The run, as the program began it, while its gate has yet to pass. */
type HeldRun = NonNullable<ReturnType<typeof runToHold>>;

/** Whether the run's database is one on this machine the gate holds a command to. */
function onThisMachine(): boolean {
  return heldOnThisMachine(
    runDatabaseTarget(),
    schemaDatabaseUrl(process.env)?.url
  );
}

/**
 * The refusal that stops `run`, or undefined once the gate has passed, its person (or, for setup
 * work before any administrator, no one) settled.
 */
async function refusalFor(
  adapter: DrizzleAdapter,
  run: HeldRun
): Promise<CliError | undefined> {
  // The folder the connection was made from, and the database as found from there.
  const folder = process.cwd();
  const person = await resolveActingPerson(adapter, {
    projectFolder: folder,
    database: databaseIn(folder),
    ownersFolder: localOwnersFolder(),
    command: run.command,
  });
  if (person.kind === "refused") {
    // Before any administrator exists, setup work runs as no one; nothing else does.
    if (person.error.code === "FIRST_ADMIN_MISSING" && run.kind !== "person") {
      settleRunPerson(undefined);
      return undefined;
    }
    return person.error;
  }
  return personRefusal(adapter, run, person);
}

/**
 * The refusal that stops `run` acting as `person`, or undefined once it may, the person settled:
 * the super-admin role where the command needs it, then what a data command needs.
 */
async function personRefusal(
  adapter: DrizzleAdapter,
  run: HeldRun,
  person: Extract<ActingPerson, { kind: "person" }>
): Promise<CliError | undefined> {
  const superAdmin = await isSuperAdminOrRefuse(
    person.userId,
    adapter.getDrizzle()
  );
  if (run.kind === "super-admin" && !superAdmin) {
    return localOwnerNotSuperAdmin(person.name, run.command);
  }
  // What a data command needs, from its options and the entity it chose before connecting; the
  // configuration it loaded then declares the rules.
  const config = getCachedConfig()?.config;
  const needs = (COMMAND_NEEDS[run.command] ?? (() => []))(run.options, {
    target: run.target,
  });
  const unmet = await unmetNeeds(adapter, person, needs, config ?? {});
  if (unmet.length > 0) {
    return actingPersonNotPermitted(person.name, run.command, unmet);
  }
  return settleHoldingConsent(run, person, superAdmin);
}

/**
 * Settles `person` for `run`, holding its consent to deleting data to the super-admin role: one
 * who is not a super-admin is refused here where the command honoured a consent before it
 * connected (`dataLossConsentHonoured`), before its first query, and from here wherever it honours
 * one, flag, variable or a yes at the terminal, before anything is deleted.
 */
function settleHoldingConsent(
  run: HeldRun,
  person: Extract<ActingPerson, { kind: "person" }>,
  superAdmin: boolean
): CliError | undefined {
  if (superAdmin) {
    settleRunPerson(person);
    return undefined;
  }
  const refusal = localOwnerMayNotDeleteData(person.name, run.command);
  if (dataLossConsentHonoured()) return refusal;
  settleRunPerson(person);
  refuseDataLossConsent(refusal);
  return undefined;
}

/**
 * Resolves the person a run acts as through `adapter`, or ends the run with the refusal. Does
 * nothing for `nextly whoami`, a database not on this machine, or a run whose gate has passed.
 */
export async function holdToLocalPerson(
  adapter: DrizzleAdapter
): Promise<void> {
  const run = runToHold();
  if (run === undefined) return;
  if (!onThisMachine()) {
    passRunBy();
    return;
  }
  let refusal: CliError | undefined;
  try {
    refusal = await refusalFor(adapter, run);
  } catch (error) {
    // The command's own catch reports a read that failed; it never sees this connection again.
    await adapter.disconnect().catch(() => {});
    throw error;
  }
  if (refusal === undefined) return;
  await adapter.disconnect().catch(() => {});
  // A runner that writes the run's outcome itself takes the refusal back, to name it there.
  if (gateThrowsRefusals()) {
    markGateRefusal(refusal);
    throw refusal;
  }
  // A refusal, not a failure: exit 2, as every refusal of the local owner rule ends, since
  // something named has to be fixed before the command can run; or 1 from a check whose 2 is a
  // verdict on what it read, as a refused one read nothing.
  exitWithError(
    {
      getOptions: () => ({ verbose: run.verbose, noColor: run.noColor }),
    },
    refusal,
    refusalStatus()
  );
}
