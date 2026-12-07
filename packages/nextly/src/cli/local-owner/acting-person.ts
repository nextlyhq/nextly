/**
 * The person the command line acts as on a database on this machine, resolved once a run, and
 * the options a server call made as them carries.
 *
 * On the person's own machine the command line is not a trusted back door: it acts as a real
 * account of the database, held to that account's permissions as a request of theirs would be.
 * That account is the one chosen with `nextly whoami --set` for this project and database, or
 * else the earliest-created active administrator (`resolve.ts`). A server call made for a command
 * names them with `{ user, overrideAccess: false }` ({@link callOptions}) and never asks for
 * trust.
 *
 * @module cli/local-owner/acting-person
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { buildUserContext } from "../../auth/user-context";
import { listRoleSlugsForUserStrict } from "../../services/lib/permissions";
import type { DatabaseTarget } from "../database-target";
import { firstAdminMissing, localOwnerGone } from "../errors/areas/local-owner";
import { CliError } from "../errors/cli-error";

import { ownerKey, readOwnerChoice } from "./choice-store";
import type { ActingPerson } from "./person";
import { localPeopleOn } from "./read-users";
import { resolveLocalOwner } from "./resolve";

/** Where the person is looked up: the project, its database, and the record of choices. */
export interface ActingPersonPlace {
  /** The project folder the command runs in. */
  projectFolder: string;
  /** The database, as the run's line names it. */
  database: Pick<DatabaseTarget, "target" | "dialect">;
  /** The record of choices (`localOwnersFolder()`). */
  ownersFolder: string;
  /** The command, as typed after `nextly`, for the refusal's words. */
  command: string;
}

/**
 * Who the command line acts as on the database `adapter` is connected to: read through that one
 * connection, decided by `resolveLocalOwner`. A refusal is answered, not thrown, so a caller can
 * print it and end as it must; a read that fails throws.
 */
export async function resolveActingPerson(
  adapter: DrizzleAdapter,
  place: ActingPersonPlace
): Promise<ActingPerson> {
  const people = localPeopleOn(adapter);
  let choice;
  try {
    choice = await readOwnerChoice(
      place.ownersFolder,
      await ownerKey(place.projectFolder, place.database)
    );
  } catch (error) {
    if (error instanceof CliError) return { kind: "refused", error };
    throw error;
  }
  // A database not yet migrated has no one in it: the same as one with no administrator.
  if (!(await people.hasPeopleTables())) {
    return { kind: "refused", error: firstAdminMissing(place.command) };
  }
  const resolution = resolveLocalOwner({
    choice,
    chosenPerson:
      choice === undefined ? undefined : await people.personById(choice.userId),
    earliestAdmin: await people.earliestActiveAdmin(),
  });
  if (resolution.kind === "no-admin") {
    return { kind: "refused", error: firstAdminMissing(place.command) };
  }
  if (resolution.kind === "owner-gone") {
    return {
      kind: "refused",
      error: localOwnerGone(resolution.email, resolution.why),
    };
  }
  const { person } = resolution;
  // The role slugs a rule is judged on, read as the server reads them for a signed-in caller.
  const roles = await listRoleSlugsForUserStrict(
    person.id,
    adapter.getDrizzle()
  );
  return {
    kind: "person",
    userId: person.id,
    email: person.email,
    name: person.name ?? person.email,
    role: await people.roleLabel(person.id),
    userContext: buildUserContext({
      id: person.id,
      name: person.name ?? undefined,
      email: person.email,
      roles,
    }),
    chosen: resolution.chosen,
  };
}
