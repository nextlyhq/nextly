/**
 * Codes for the person the command line acts as on a database on this machine (the local
 * owner): no administrator yet, a chosen owner who can no longer act, the settings file that
 * records the choice, and a command its person may not run.
 *
 * Each refusal ends the command with exit 2: something named has to be fixed first, and running
 * it again unchanged gives the same answer.
 *
 * @module cli/errors/areas/local-owner
 * @experimental
 */

import { CliError } from "../cli-error";
import { defineCodes } from "../define";

/** The admin's setup page, as a person types it after the site's address. */
const ADMIN_SETUP_PAGE = "/admin/setup";

/** The command that makes the first administrator from the command line, as its docs name it. */
const CREATE_ADMIN_COMMAND_LINE = "nextly users create --role admin";

/** The command that chooses who the command line acts as. */
const CHOOSE_OWNER_COMMAND_LINE = "nextly whoami --set <email>";

export const LOCAL_OWNER_CODES = defineCodes({
  FIRST_ADMIN_MISSING: {
    cause:
      "The database on this machine has no active administrator yet, so only setup commands run against it.",
  },
  LOCAL_OWNER_GONE: {
    cause:
      "The person chosen with `nextly whoami --set` for this project and database is deactivated, deleted or has not finished signing up, so the command line acts as no one.",
  },
  LOCAL_OWNER_SETTINGS_UNREADABLE: {
    cause:
      "The file in the person's Nextly settings folder that records who the command line acts as could not be read.",
  },
  LOCAL_OWNER_NOT_FOUND: {
    cause:
      "`nextly whoami --set` was given an email that no active person on this database has.",
  },
  ACTING_PERSON_NOT_PERMITTED: {
    cause:
      "The person the command line acts as does not hold a permission the command needs.",
  },
  LOCAL_OWNER_NOT_SUPER_ADMIN: {
    cause:
      "The command drops or rewrites data or accounts, which only a super-admin may do, and the person the command line acts as is not one.",
  },
  MOVER_NOT_LOCAL_OWNER: {
    cause:
      "`nextly workflow:move-stranded --as` named someone other than the person the command line acts as on this database.",
  },
});

/** Why a chosen owner can no longer act. */
export type OwnerGoneReason =
  | "deactivated"
  | "deleted"
  | "not-finished-sign-up";

/** What a chosen owner's state reads as, after their email. */
const GONE_WORDS: Record<OwnerGoneReason, string> = {
  deactivated: "is deactivated",
  deleted: "no longer has an account on this database",
  "not-finished-sign-up": "has not finished signing up",
};

/**
 * Where the first administrator is made, as one sentence without its full stop: the refusal of a
 * command that needs a person and `nextly whoami`'s answer before there is one both say it.
 */
export function firstAdminWhere(): string {
  return `Create one on the admin's setup page, ${ADMIN_SETUP_PAGE}, or with \`${CREATE_ADMIN_COMMAND_LINE}\``;
}

/** A command that needs a person, on a database with no active administrator yet. */
export function firstAdminMissing(command: string): CliError {
  return new CliError("FIRST_ADMIN_MISSING", {
    what: "Create the first admin first: this database has no active administrator yet.",
    why: `On a database on this machine the command line acts as a person, and \`nextly ${command}\` needs one. Until an administrator exists, only setup commands run, such as \`nextly migrate\`.`,
    next: `${firstAdminWhere()}, then run the command again.`,
  });
}

/** The chosen owner, named by the email kept with the choice, can no longer act. */
export function localOwnerGone(email: string, why: OwnerGoneReason): CliError {
  return new CliError("LOCAL_OWNER_GONE", {
    what: `The command line acts as ${email} on this database, and ${email} ${GONE_WORDS[why]}.`,
    why: "The person chosen with `nextly whoami --set` is the only one the command line acts as here: it never falls back to someone else.",
    next: `Choose an active person with \`${CHOOSE_OWNER_COMMAND_LINE}\`${why === "deactivated" ? ", or reactivate this one in the admin" : ""}.`,
    context: { why },
  });
}

/** The file recording the choice exists and is not one this version can read. */
export function localOwnerSettingsUnreadable(
  file: string,
  detail: string
): CliError {
  return new CliError("LOCAL_OWNER_SETTINGS_UNREADABLE", {
    what: `The record of who the command line acts as could not be read: ${file}.`,
    why: `${detail} No command acts as anyone on a database on this machine until it can be read, rather than guess.`,
    next: `Move the file aside, then choose again with \`${CHOOSE_OWNER_COMMAND_LINE}\`.`,
  });
}

/** `whoami --set` named an email no active person on this database has. */
export function localOwnerNotFound(email: string): CliError {
  return new CliError("LOCAL_OWNER_NOT_FOUND", {
    what: `No active person on this database has the email ${email}. Nothing was changed.`,
    why: "The command line acts only as an active person of this database: one who has finished signing up and is not deactivated.",
    next: "Check the email on the admin's Users screen, then run `nextly whoami --set <email>` again.",
  });
}

/**
 * The acting person lacks `permissions`, each spelled as stored (`update-posts`), or a list of
 * alternatives any one of which would do.
 */
export function actingPersonNotPermitted(
  person: string,
  command: string,
  permissions: readonly (string | readonly string[])[]
): CliError {
  const named = permissions
    .map(need =>
      (typeof need === "string" ? [need] : need)
        .map(slug => `\`${slug}\``)
        .join(" or ")
    )
    .join(", ");
  return new CliError("ACTING_PERSON_NOT_PERMITTED", {
    what: `${person} may not run \`nextly ${command}\` here: it needs ${named}. Nothing was changed.`,
    why: "On a database on this machine the command line acts as the person `nextly whoami` names, with the permissions their roles give them in the admin.",
    next: `Give the permission to one of their roles in the admin, or act as someone who holds it with \`${CHOOSE_OWNER_COMMAND_LINE}\`.`,
    context: { permissions: permissions.map(need => need) },
  });
}

/**
 * The acting person holds `permission`, and the collection's own rule gives it to them for some
 * entries alone, such as their own. A command is allowed or refused before it knows which entry it
 * works on, so it is refused, saying what they do hold.
 */
export function onlySomeEntriesPermitted(
  person: string,
  command: string,
  permission: string
): CliError {
  return new CliError("ACTING_PERSON_NOT_PERMITTED", {
    what: `${person} holds \`${permission}\` for some entries alone, such as their own, and \`nextly ${command}\` can't be held to those. Nothing was changed.`,
    why: "The collection's own access rule narrows the permission to the entries it matches. A command is allowed or refused before it knows which entry it works on, so it runs only for somebody who may change every entry.",
    next: "Make this change in the admin, which asks the rule about the entry itself, or have somebody make it who may change every entry.",
    context: { permissions: [permission], someEntries: true },
  });
}

/** A command that drops or rewrites data or accounts, acted as by someone who is no super-admin. */
export function localOwnerNotSuperAdmin(
  person: string,
  command: string
): CliError {
  return new CliError("LOCAL_OWNER_NOT_SUPER_ADMIN", {
    what: `${person} may not run \`nextly ${command}\` here: it drops or rewrites the site's data or accounts, which needs the super-admin role. Nothing was changed.`,
    why: "On a database on this machine the command line acts as the person `nextly whoami` names, and a command that drops or rewrites data or accounts runs only as a super-admin.",
    next: `Act as a super-admin with \`${CHOOSE_OWNER_COMMAND_LINE}\`, or give this person the super-admin role in the admin.`,
  });
}

/**
 * A consent to delete data, by `--accept-data-loss`, `NEXTLY_ACCEPT_DATA_LOSS` or a yes at the
 * terminal, from a person who is not a super-admin: refused before anything is asked or deleted.
 */
export function localOwnerMayNotDeleteData(
  person: string,
  command: string
): CliError {
  return new CliError("LOCAL_OWNER_NOT_SUPER_ADMIN", {
    what: `${person} may not consent to deleting data with \`nextly ${command}\` here: that needs the super-admin role. Nothing was deleted.`,
    why: "On a database on this machine the command line acts as the person `nextly whoami` names, and only a super-admin may consent to deleting data, by --accept-data-loss, NEXTLY_ACCEPT_DATA_LOSS or a yes at the terminal.",
    next: `Act as a super-admin with \`${CHOOSE_OWNER_COMMAND_LINE}\`, or give this person the super-admin role in the admin.`,
  });
}

/** `--as` named someone other than the person the command line acts as. */
export function moverNotLocalOwner(given: string, owner: string): CliError {
  return new CliError("MOVER_NOT_LOCAL_OWNER", {
    what: `\`--as\` names ${given}, but the command line acts as ${owner} on this database. Nothing was moved.`,
    why: "Each move is recorded as the person the command line acts as, so it cannot be recorded as someone else.",
    next: `Leave out \`--as\`, or run \`nextly whoami --set ${given}\` first to act as them.`,
  });
}

/** The codes of this area, each a refusal that ends its command with exit 2. */
const REFUSAL_CODES: ReadonlySet<string> = new Set(
  Object.keys(LOCAL_OWNER_CODES)
);

/** The exit status a command ends `error` with: 2 for a refusal of this area, else 1. */
export function localOwnerExitStatus(error: unknown): 1 | 2 {
  return error instanceof CliError && REFUSAL_CODES.has(error.code) ? 2 : 1;
}
