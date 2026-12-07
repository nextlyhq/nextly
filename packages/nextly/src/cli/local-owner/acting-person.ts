/**
 * The person the command line acts as on a database on this machine, resolved once a run.
 *
 * On the person's own machine the command line is not a trusted back door: it acts as a real
 * account of the database, held to that account's permissions as a request of theirs would be.
 * That account is the one chosen with `nextly whoami --set` for this project and database, or
 * else the earliest-created active administrator (`resolve.ts`).
 *
 * @module cli/local-owner/acting-person
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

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
  /** The database, as the run's line names it, and the one a choice is kept for (`identity`). */
  database: Pick<DatabaseTarget, "target" | "dialect"> & { identity?: string };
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
  // A database not yet migrated has no one in it: the same as one with no administrator. Asked
  // before the record of choices is read, so setup work on a new database never depends on it.
  const earliestAdmin = (await people.hasPeopleTables())
    ? await people.earliestActiveAdmin()
    : undefined;
  if (earliestAdmin === undefined) {
    return { kind: "refused", error: firstAdminMissing(place.command) };
  }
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
  const resolution = resolveLocalOwner({
    choice,
    chosenPerson:
      choice === undefined ? undefined : await people.personById(choice.userId),
    earliestAdmin,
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
  return {
    kind: "person",
    userId: person.id,
    email: person.email,
    name: person.name ?? person.email,
    role: await people.roleLabel(person.id),
    chosen: resolution.chosen,
  };
}
