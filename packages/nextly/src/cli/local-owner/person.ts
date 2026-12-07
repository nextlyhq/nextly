/**
 * The person the command line acts as on a database on this machine, and the options a server
 * call made as them carries.
 *
 * On the person's own machine the command line is not a trusted back door: it acts as a real
 * account of the database, held to that account's permissions as a request of theirs would be.
 * A server call made for a command names them with `{ user, overrideAccess: false }`
 * ({@link callOptions}) and never asks for trust.
 *
 * Types and one pure function only, so a command or the code that runs commands can import
 * them without loading the database layer.
 *
 * @module cli/local-owner/person
 * @experimental
 */
import type { UserContext } from "../../domains/collections/services/collection-types";
import type { CliError } from "../errors/cli-error";

/**
 * Who a command acts as: a person, or the refusal that stops a command needing one.
 *
 * @experimental
 */
export type ActingPerson =
  | {
      kind: "person";
      userId: string;
      email: string;
      /** Their name, or their email where the account has no name. */
      name: string;
      /** The role their name is shown with on the admin's Users screen. */
      role: string;
      /** The caller a server call is made as, built the one way every door builds it. */
      userContext: UserContext;
      /** Whether `nextly whoami --set` chose them, rather than the default rule. */
      chosen: boolean;
    }
  | { kind: "refused"; error: CliError };

/** An acting person who is a person. */
export type ResolvedPerson = Extract<ActingPerson, { kind: "person" }>;

/**
 * The options a server call made for a command carries: the person, checked as they would be in
 * the admin. Never `overrideAccess: true`.
 *
 * @experimental
 */
export function callOptions(person: ResolvedPerson): {
  user: UserContext;
  overrideAccess: false;
} {
  return { user: person.userContext, overrideAccess: false };
}
