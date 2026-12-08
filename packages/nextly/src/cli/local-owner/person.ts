/**
 * The person the command line acts as on a database on this machine.
 *
 * On the person's own machine the command line is not a trusted back door: it acts as a real
 * account of the database, held to that account's permissions as a request of theirs would be.
 * A command checks what it needs of them before it reads or writes (`gate.ts`), and makes no
 * server call that asks for trust (`calls-carry-the-person.test.ts`).
 *
 * Types only, so a command or the code that runs commands can import them without loading the
 * database layer.
 *
 * @module cli/local-owner/person
 * @experimental
 */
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
      /** Whether `nextly whoami --set` chose them, rather than the default rule. */
      chosen: boolean;
    }
  | { kind: "refused"; error: CliError };

/** An acting person who is a person. */
export type ResolvedPerson = Extract<ActingPerson, { kind: "person" }>;
