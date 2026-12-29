/**
 * Codes for the project, admin and maintenance commands.
 *
 * Most are raised by the commands themselves, through the helpers below, so each refusal keeps
 * the wording its command printed before, split into what, why and next. The one mapping reads
 * the block manifest's read failure, thrown wherever the manifest is settled.
 *
 * @module cli/errors/areas/commands
 */

import type { CoreLeftAlone } from "../../../init/core-schema-drift";
import { CliError } from "../cli-error";
import { defineCodes } from "../define";
import { asSentence, deepestMessage } from "../messages";

/** `count` with its noun, as the commands print it: `1 error`, `2 errors`. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export const COMMAND_CODES = defineCodes({
  COMPONENT_MAP_OUT_OF_DATE: {
    cause:
      "`nextly generate:types --check` found the committed component map out of step with the configuration.",
  },
  PROJECT_ALREADY_INITIALIZED: {
    cause:
      "The folder already has a `nextly.config.ts`, so `nextly init` did not overwrite it.",
  },
  INIT_ANSWERS_REQUIRED: {
    cause:
      "`nextly init` has questions to ask, and no terminal is attached to ask them, so it wrote nothing.",
  },
  PACKAGE_INSTALL_FAILED: {
    cause:
      "The package manager could not install the package `nextly add` was given.",
  },
  BUILD_STRICT_WARNINGS: {
    cause:
      "`nextly build --strict` found validation warnings, and `--strict` fails the build on any warning.",
  },
  BUILD_GENERATION_FAILED: {
    cause: "The build could not generate its type or Zod schema files.",
  },
  BUILD_MIGRATIONS_NOT_APPLIED: {
    cause:
      "`nextly build --strict` found migrations the database has not applied, or that failed.",
  },
  CORE_TABLES_NOT_RECONCILED: {
    cause:
      "The database's existing core tables could not be brought up to date before the sync.",
  },
  DATABASE_CATALOG_UNREADABLE: {
    cause:
      "The database catalog could not be read, so the command could not tell which field-group registry table the database uses.",
  },
  CORE_TABLES_NOT_CREATED: {
    cause:
      "The command could not create the core tables on a database that has none.",
  },
  SCHEMA_SYNC_IN_PRODUCTION: {
    cause:
      "`NODE_ENV` is `production`, where schema changes are applied by migrations and never synced automatically.",
  },
  BLOCK_MANIFEST_STALE: {
    cause:
      "The committed block manifest does not match what the configuration generates.",
  },
  BLOCK_MANIFEST_UNREADABLE: {
    cause: "The block manifest exists but could not be read.",
    from: [
      {
        code: "INVALID_INPUT",
        reason: "block-manifest-unreadable",
        describe: error => {
          const path = error.logContext?.path;
          const detail = error.logContext?.detail;
          const file =
            typeof path === "string" ? path : "The block manifest's file";
          return {
            what: `The block manifest at ${file} could not be read.`,
            why:
              typeof detail === "string"
                ? detail
                : "The file system gave no reason.",
            next: "Check that the file can be read, or remove it and run `nextly generate:manifest` to write it again.",
          };
        },
      },
    ],
  },
  MEDIA_STORAGE_UNLISTABLE: {
    cause:
      "The media storage cannot list its files, so it cannot be searched for left-behind thumbnails.",
  },
  MEDIA_THUMBNAILS_NOT_REMOVED: {
    cause:
      "Some left-behind thumbnails could not be removed, or could not be checked just before their removal.",
  },
  MEDIA_CONFIG_OUTSIDE_PROJECT: {
    cause:
      "`nextly media orphans --apply` was given a configuration from outside the project, whose storage may be another project's.",
  },
  MEDIA_APPLY_OUTSIDE_PROJECT: {
    cause:
      "`nextly media orphans --apply` was run from outside the project `--cwd` names, so the database settings it read may be another project's.",
  },
  MEDIA_UPLOADS_MOVE_REFUSED: {
    cause:
      "`nextly media move-uploads` refused to start, because moving the files as things stand could lose one or leave them unserved.",
  },
  MEDIA_UPLOADS_MOVE_UNFINISHED: {
    cause:
      "`nextly media move-uploads` left some files where they were, because a different file has the same name at their new place or they changed while they were copied.",
  },
  MEDIA_REINDEX_OUTSIDE_PROJECT: {
    cause:
      "`nextly media reindex-usage` was run from outside the project `--cwd` names, or given a configuration from outside it, so the database it would rebuild or the content it would read may be another project's.",
  },
  CODE_DIFFERS_FROM_DATABASE: {
    cause:
      "The project's code describes the fields of a collection, Single or field group differently than the database holds them, so the command changed nothing.",
  },
  MEDIA_REINDEX_UNDECLARED_CONTENT: {
    cause:
      "The database holds a collection or Single with a `json` field, or media used in a language, that the project's code does not declare, so `nextly media reindex-usage` changed nothing.",
  },
  MEDIA_REINDEX_OVERTAKEN: {
    cause:
      "Another run of `nextly media reindex-usage` began while this one was reading, so this one did not mark the record complete.",
    from: [
      {
        code: "CONFLICT",
        reason: "media-usage-rebuild-overtaken",
        describe: () => ({
          what: "The record was not marked complete: another run of `nextly media reindex-usage` began while this one was reading.",
          why: "The run that began last emptied the record this one was filling, so only that one can complete it.",
          next: "Let the other run end. If it was stopped, run `nextly media reindex-usage` again.",
        }),
      },
    ],
  },
  SETUP_IN_PROGRESS: {
    cause:
      "Another setup holds this install's setup claim, so the command changed nothing.",
  },
  SETUP_ALREADY_COMPLETE: {
    cause:
      "This install already has an administrator, so setup is complete and the command changed nothing.",
  },
  SETUP_TOKEN_SET_BY_ENV: {
    cause:
      "`NEXTLY_SETUP_TOKEN` sets this install's setup token, so there is no generated one to replace.",
  },
  ADMIN_EMAIL_INVALID: {
    cause:
      "`nextly users:create-admin` was given no email, or one that is not an email address.",
  },
  ADMIN_NAME_MISSING: {
    cause:
      "`nextly users:create-admin` was given no name for the administrator.",
    retired: {
      why: "The first administrator's name now defaults to the part of the email before the `@`, so a missing name no longer stops the command.",
    },
  },
  ADMIN_PASSWORDS_DIFFER: {
    cause: "The two passwords typed at the prompt differ.",
  },
  ADMIN_PASSWORD_MISSING: {
    cause:
      "No password was given: `NEXTLY_ADMIN_PASSWORD` is not set and none was typed at a prompt.",
    retired: {
      why: "Without a password, the command now creates the first administrator with none and prints a one-time sign-in link where the person sets it.",
    },
  },
  ADMIN_PASSWORD_TOO_WEAK: {
    cause:
      "The administrator's password does not meet the install's password rules.",
  },
  ADMIN_EMAIL_IN_USE: {
    cause:
      "An account already uses the email given for the first administrator.",
  },
  ADMIN_LIVE_DATABASE: {
    cause:
      "`nextly users create --role admin` was pointed at a live database, where a site's first administrator is made on its setup page with its setup token.",
  },
  USER_ROLE_UNSUPPORTED: {
    cause:
      "`nextly users create` was given no `--role`, or a role other than `admin`, the one role it makes.",
  },
  PASSWORD_CLEAR_UNCONFIRMED: {
    cause:
      "`nextly users:clear-plaintext-passwords --apply` was run without `--confirm-default-hasher`.",
  },
  WIDGET_GENERATE_CANCELLED: {
    cause:
      "A prompt of `nextly generate:widget` was cancelled, so it wrote no widget.",
  },
});

// ── nextly init ─────────────────────────────────────────────────────────────

/** `nextly init` without `--force`, in a folder that already has a configuration. */
export function projectAlreadyInitialized(configPath: string): CliError {
  return new CliError("PROJECT_ALREADY_INITIALIZED", {
    what: "Nextly is already initialized in this directory.",
    why: `${configPath} already exists.`,
    next: "Use `--force` to overwrite the existing configuration.",
  });
}

/** `nextly init` cannot ask its questions, and `--yes` was not given to skip them. */
export function initAnswersRequired(): CliError {
  return new CliError("INIT_ANSWERS_REQUIRED", {
    what: "Nextly was not initialized, and nothing was written.",
    why: "`nextly init` asks where collections go and whether to add an example, and no terminal is attached to ask (or `--non-interactive` was given, or `CI` is set).",
    next: "Run `nextly init --yes` to use the defaults.",
  });
}

// ── nextly plugins add ──────────────────────────────────────────────────────────────

/** The package manager `nextly plugins add` (or `nextly add`) ran ended with a failing code. */
export function packageInstallFailed(
  packageManager: string,
  pkg: string,
  code: number
): CliError {
  return new CliError("PACKAGE_INSTALL_FAILED", {
    what: `Install failed (${packageManager} exited ${code}).`,
    why: `${packageManager} could not install \`${pkg}\`; its own output above says why.`,
    next: `Fix what ${packageManager} reports, then run \`nextly plugins add ${pkg}\` again.`,
  });
}

// ── nextly build ────────────────────────────────────────────────────────────

/** A declaration the build's validators refused, at its place in the configuration. */
export interface BuildDeclarationIssue {
  /** The entity's slug, and the field's name when the issue is a field's. */
  location: string;
  message: string;
}

/** The build's validators refused declarations: the configuration's own code, one line each. */
export function buildDeclarationsInvalid(
  issues: readonly BuildDeclarationIssue[]
): CliError {
  return new CliError("CONFIG_INVALID", {
    what: `Validation failed with ${counted(issues.length, "error")}, so the build stopped.`,
    why: issues.map(issue => `${issue.location}: ${issue.message}`).join("\n"),
    next: "Fix each declaration listed in `nextly.config.ts`, then run `nextly build` again.",
  });
}

/** `--strict` turned the build's validation warnings into a failure. */
export function buildStrictWarnings(warnings: readonly string[]): CliError {
  return new CliError("BUILD_STRICT_WARNINGS", {
    what: `Build failed due to ${counted(warnings.length, "warning")} (--strict mode).`,
    why: warnings.join("\n"),
    next: "Fix each warning listed, or run `nextly build` without `--strict` to let warnings pass.",
  });
}

/** Writing the generated files failed. */
export function buildGenerationFailed(error: unknown): CliError {
  return new CliError(
    "BUILD_GENERATION_FAILED",
    {
      what: "File generation failed, so the build stopped.",
      why: deepestMessage(error) ?? "The error carried no message.",
      next: "Check that the output folders in `nextly.config.ts` can be written to, then run `nextly build` again; `--verbose` shows where it failed.",
    },
    error instanceof Error ? error : undefined
  );
}

/** `--strict` turned migrations the database has not applied into a failure. */
export function buildMigrationsNotApplied(status: {
  pendingMigrations: readonly string[];
  failedMigrations: readonly string[];
}): CliError {
  const issues: string[] = [];
  const why: string[] = [];
  if (status.pendingMigrations.length > 0) {
    issues.push(`${status.pendingMigrations.length} pending migration(s)`);
    why.push(`Pending: ${status.pendingMigrations.join(", ")}`);
  }
  if (status.failedMigrations.length > 0) {
    issues.push(`${status.failedMigrations.length} failed migration(s)`);
    why.push(`Failed: ${status.failedMigrations.join(", ")}`);
  }
  return new CliError("BUILD_MIGRATIONS_NOT_APPLIED", {
    what: `Migration issues: ${issues.join(", ")}.`,
    why: why.join("\n"),
    next: "Run `nextly migrate` to apply pending migrations.",
  });
}

/**
 * The build's failure, as the first step that failed reports it. A later failure in the same
 * run, which only `--strict` warnings can be beside invalid declarations, adds what it says and
 * its reasons to the Why line, so the run's every reason is printed once.
 */
export function buildFailed(failures: readonly CliError[]): CliError {
  const [first, ...rest] = failures;
  if (first === undefined) {
    return new CliError("UNEXPECTED_ERROR", {
      what: "The build failed without saying why.",
      why: "No step reported the failure.",
      next: "Run it again with `--verbose` to see the details, and report it at https://github.com/nextlyhq/nextly/issues if it keeps happening.",
    });
  }
  if (rest.length === 0) return first;
  return new CliError(
    first.code,
    {
      what: first.what,
      // A later failure brings its own lines, such as the warnings `--strict` failed on, which
      // nothing else prints under `--strict`; and its next step, where it has another.
      why: [
        first.why,
        ...rest.flatMap(failure => [failure.what, failure.why]),
      ].join("\n"),
      next: [
        ...new Set([first.next, ...rest.map(failure => failure.next)]),
      ].join("\n"),
    },
    first
  );
}

// ── db:sync's core tables ───────────────────────────────────────────────────

/**
 * An existing database's own Nextly tables are still behind once the sync has tried to bring them
 * up to date. `notDone` names each table, column and change (`coreElementNames`); `cause` is what
 * stopped it, where anything did.
 */
export function coreTablesNotReconciled(
  notDone: readonly string[],
  cause?: unknown
): CliError {
  return new CliError(
    "CORE_TABLES_NOT_RECONCILED",
    {
      what: "Nextly's own tables could not be brought up to date, so nothing was synced.",
      why:
        asSentence(
          deepestMessage(cause) ?? "The push made no change for them"
        ) +
        (notDone.length > 0 ? ` Not up to date: ${notDone.join("; ")}.` : ""),
      next: "Fix the cause, then run `nextly db:sync` again.",
    },
    cause instanceof Error ? cause : undefined
  );
}

/**
 * A sync left the core tables as they are: the database is stamped staging or production, or may
 * be, and `left` names what could break a site running an earlier version on it. `notAdded` names
 * what else is not there yet.
 */
export function coreTablesLeftAlone(
  left: CoreLeftAlone,
  notAdded: readonly string[]
): CliError {
  return new CliError("CORE_TABLES_NOT_RECONCILED", {
    what: "Nextly's own tables were left as they are, so nothing was synced.",
    why:
      asSentence(left.because) +
      ` A site running an earlier version on it could break by: ${left.changes.join("; ")}.` +
      (notAdded.length > 0 ? ` Not added either: ${notAdded.join("; ")}.` : ""),
    next: "On a live site's database, run `nextly migrate` with the deploy that brings the new version. On your development database, run `nextly db:sync --production-database`.",
  });
}

/** The catalog read that names the field-group registry failed, so nothing was created. */
export function databaseCatalogUnreadable(): CliError {
  return new CliError("DATABASE_CATALOG_UNREADABLE", {
    what: "Could not read the database catalog, so core tables were not created.",
    why: "The catalog says which field-group registry this database uses, and creating the tables without it would leave a database that cannot repair itself.",
    next: "Re-run once the database is reachable; `--verbose` shows why the catalog could not be read.",
  });
}

/** The schema push that creates the core tables on an empty database failed. */
export function coreTablesNotCreated(error: unknown): CliError {
  return new CliError(
    "CORE_TABLES_NOT_CREATED",
    {
      what: "Core tables not found, and they could not be created.",
      why: `The schema push that creates them failed: ${deepestMessage(error) ?? "it gave no reason."}`,
      next: "Run `nextly migrate` first to create the database schema.",
    },
    error instanceof Error ? error : undefined
  );
}

/**
 * `db:sync` does not run in production. Said before the database is opened, so nothing was read
 * and nothing was changed; the way to change a production schema is named instead.
 */
export function schemaSyncInProduction(): CliError {
  return new CliError("SCHEMA_SYNC_IN_PRODUCTION", {
    what: "db:sync does not run in production.",
    why: "`NODE_ENV` is `production`, and db:sync changes the database directly, without a migration. Nothing was changed.",
    next: 'Run `nextly migrate:create --name="<migration-name>"` where you develop, commit the migration, then run `nextly migrate` against this database.',
  });
}

// ── nextly generate:manifest ────────────────────────────────────────────────

/** `--check` found the committed manifest out of date; `drift` says how. */
export function blockManifestStale(drift: string): CliError {
  return new CliError("BLOCK_MANIFEST_STALE", {
    what: "The committed block manifest does not match this config.",
    why: drift,
    next: "Run `nextly generate:manifest` and commit the result.",
  });
}

// ── nextly media orphans ────────────────────────────────────────────────────

/** The media storage's adapter cannot list what it holds. */
export function mediaStorageUnlistable(storageType: string): CliError {
  return new CliError("MEDIA_STORAGE_UNLISTABLE", {
    what: `The media storage (${storageType}) cannot list its files, so it cannot be searched for left-behind thumbnails.`,
    why: `The ${storageType} storage adapter offers no listing of the files it holds. Nothing was changed.`,
    next: "Remove left-behind thumbnails with the storage provider's own tools, or use a storage plugin that can list its files.",
  });
}

/** `--apply` left some listed thumbnails in place; `lines` names each, as the command says it. */
export function mediaThumbnailsNotRemoved(
  count: number,
  lines: readonly string[]
): CliError {
  return new CliError("MEDIA_THUMBNAILS_NOT_REMOVED", {
    what: `${count} left-behind thumbnail(s) were not removed.`,
    why: lines.join("\n"),
    next: "Run `nextly media orphans --apply` again to list and remove what is left.",
  });
}

/**
 * `nextly media move-uploads` refused before moving anything: `reasons` are
 * the move's own refusals (a missing uploads route, a mounted disk, too
 * little space, aliased folders, another move running).
 */
export function mediaUploadsMoveRefused(reasons: readonly string[]): CliError {
  return new CliError("MEDIA_UPLOADS_MOVE_REFUSED", {
    what: "Nothing was moved: the move cannot start as things stand.",
    why: reasons.join("\n"),
    next: "Fix what the Why line names, check with `nextly media move-uploads --dry-run`, then run `nextly media move-uploads`.",
  });
}

/**
 * `nextly media move-uploads` finished with `files` left where they were,
 * each beside a different file of the same name in `to`.
 */
export function mediaUploadsMoveUnfinished(
  files: readonly string[],
  to: string
): CliError {
  return new CliError("MEDIA_UPLOADS_MOVE_UNFINISHED", {
    what: `${files.length} file(s) were not moved; both copies of each are kept.`,
    why: files
      .map(
        file =>
          `${file}: a different file has that name in ${to}, or it changed while it was copied.`
      )
      .join("\n"),
    next: "Keep the copy you want of each file, delete the other, and run `nextly media move-uploads` again.",
  });
}

/**
 * What a media command that writes the project's files was run to do, as its
 * refusal says it: what was run, and what running it from the project does.
 * Removing files with `--apply` by default; `nextly media make-thumbnails`
 * writes by default, so it names itself and its own work.
 */
export interface MediaWriteRun {
  ran: string;
  to: string;
}

const APPLY_REMOVES_FILES: MediaWriteRun = {
  ran: "--apply was run",
  to: "remove files",
};

/**
 * A media write (`--apply`, or `nextly media make-thumbnails`) with a
 * configuration from outside the project `--cwd` names.
 */
export function mediaConfigOutsideProject(
  configPath: string,
  cwd: string,
  run: MediaWriteRun = APPLY_REMOVES_FILES
): CliError {
  return new CliError("MEDIA_CONFIG_OUTSIDE_PROJECT", {
    what: `Nothing was changed: the config ${configPath} is outside ${cwd}.`,
    why: `${cwd}'s database settings would be read, so the config's storage may be another project's.`,
    next: `Run the command from that config's project to ${run.to}.`,
  });
}

/** A media write from another folder than the one `--cwd` names. */
export function mediaApplyOutsideProject(
  cwd: string,
  run: MediaWriteRun = APPLY_REMOVES_FILES
): CliError {
  return new CliError("MEDIA_APPLY_OUTSIDE_PROJECT", {
    what: `Nothing was changed: ${run.ran} from outside ${cwd}.`,
    why: `The database settings were read before --cwd named ${cwd}, so they may be another project's.`,
    next: `Run the command from ${cwd} to ${run.to}.`,
  });
}

/**
 * `nextly media reindex-usage` from another folder than the one `--cwd`
 * names, or with a configuration from outside that project.
 */
export function mediaReindexOutsideProject(
  cwd: string,
  configPath?: string
): CliError {
  return new CliError(
    "MEDIA_REINDEX_OUTSIDE_PROJECT",
    configPath === undefined
      ? {
          what: `Nothing was rebuilt: the command was run from outside ${cwd}.`,
          why: `The database settings were read before --cwd named ${cwd}, so they may be another project's.`,
          next: `Run the command from ${cwd} to rebuild its record.`,
        }
      : {
          what: `Nothing was rebuilt: the config ${configPath} is outside ${cwd}.`,
          why: `${cwd}'s database would be rebuilt from the collections that config names, which may be another project's.`,
          next: "Run the command from that config's project, or pass a config inside this one.",
        }
  );
}

/**
 * The project's code and the database describe the content differently, found
 * before anything was changed: `consequence` is what going on would do, and
 * `differences` names each type and the fields that differ, one a line.
 */
export function codeDiffersFromDatabase(
  consequence: string,
  differences: readonly string[]
): CliError {
  return new CliError("CODE_DIFFERS_FROM_DATABASE", {
    what: "Nothing was changed: this project's code and the database describe the content differently.",
    why: [consequence, ...differences].join("\n"),
    next: "Run it from the code this database was deployed from.",
  });
}

/**
 * `nextly media reindex-usage` found content only the database holds: `types`
 * names each type with its `json` fields, and `languages` those media is used
 * in that the code does not list.
 */
export function mediaReindexUndeclaredContent(
  types: readonly string[],
  languages: readonly string[]
): CliError {
  return new CliError("MEDIA_REINDEX_UNDECLARED_CONTENT", {
    what: "Nothing was changed: the database holds content this project's code does not declare.",
    why: [
      "The record could miss media that is in use:",
      ...types.map(
        type => `only code says which media these \`json\` fields use: ${type}`
      ),
      ...(languages.length === 0
        ? []
        : [
            `media is used in languages this code does not list: ${languages.map(code => `\`${code}\``).join(", ")}`,
          ]),
    ].join("\n"),
    next: "If your deployed code has removed them, run this again with `--accept-removed`; if not, run it from the deployed code.",
  });
}

// ── nextly setup-token and nextly users:create-admin ───────────────────────

/** The two commands that change setup, by what each would have changed. */
export type SetupCommand = "setup-token" | "users:create-admin";

const ONE_SETUP =
  "One setup runs at a time, and another setup, from the web or this command, holds this install's setup claim.";

/** Another setup holds the claim. */
export function setupInProgress(command: SetupCommand): CliError {
  return command === "setup-token"
    ? new CliError("SETUP_IN_PROGRESS", {
        what: "A setup is in progress on this install, so the token was not replaced.",
        why: ONE_SETUP,
        next: "Run `nextly setup-token` again in a moment.",
      })
    : new CliError("SETUP_IN_PROGRESS", {
        what: "Another setup is in progress for this install, so nothing was created.",
        why: ONE_SETUP,
        next: "Try again once it ends: run `nextly users:create-admin` again.",
      });
}

/** The install has an administrator, so setup is over. */
export function setupAlreadyComplete(command: SetupCommand): CliError {
  return command === "setup-token"
    ? new CliError("SETUP_ALREADY_COMPLETE", {
        what: "This install already has an administrator: setup is complete, and no token is needed.",
        why: "A setup token only opens setup, which ends once an administrator exists.",
        next: "Sign in as an administrator; nothing else asks for a setup token.",
      })
    : new CliError("SETUP_ALREADY_COMPLETE", {
        what: "Setup is already complete: this install has an administrator. Nothing was created.",
        why: "Only the first administrator is created here, and this install has one.",
        next: "Sign in as that administrator, and add other accounts from the admin.",
      });
}

/** The operator's variable sets the token, so there is no stored one to replace. */
export function setupTokenSetByEnv(variable: string): CliError {
  return new CliError("SETUP_TOKEN_SET_BY_ENV", {
    what: `${variable} sets this install's token, so there is no generated one to replace.`,
    why: `A token set by ${variable} is read from the environment, not stored in the install's database.`,
    next: "Change the variable where it is set.",
  });
}

// ── nextly users:create-admin ───────────────────────────────────────────────

/** No email, or one that is not an email address. */
export function adminEmailInvalid(given: string | null): CliError {
  return new CliError("ADMIN_EMAIL_INVALID", {
    what: "No valid email was given for the administrator.",
    why:
      given === null
        ? "No email was given with `--email` or at the prompt."
        : `\`${given}\` is not an email address.`,
    next: "Give a valid email with `--email`.",
  });
}

/** The prompt's two answers differ. */
export function adminPasswordsDiffer(): CliError {
  return new CliError("ADMIN_PASSWORDS_DIFFER", {
    what: "The two passwords differ, so nothing was created.",
    why: "The password is asked for twice, and the two answers must match.",
    next: "Run `nextly users:create-admin` again and type the same password both times.",
  });
}

/** The password breaks the install's rules; `rules` names each one broken. */
export function adminPasswordTooWeak(rules: readonly string[]): CliError {
  return new CliError("ADMIN_PASSWORD_TOO_WEAK", {
    what: "That password is too weak, so nothing was created.",
    why: rules.join("\n"),
    next: "Choose a password that meets each rule listed, then run `nextly users:create-admin` again.",
  });
}

/**
 * The database is not on this machine: a live site's first administrator is made on its setup
 * page, with its setup token, never by a command line holding the database's credentials.
 * `database` is the database as every command's first line names it.
 */
export function adminLiveDatabase(database: string): CliError {
  return new CliError("ADMIN_LIVE_DATABASE", {
    what: `Nothing was created: ${database} is a live database, not one on this machine.`,
    why: "A live site's first administrator is made on the site's setup page, with its setup token, as before.",
    next: "Open /admin/setup on the site and enter its setup token; `nextly setup-token` replaces a lost one.",
  });
}

/** `--role` is missing, or names a role this command does not make; `given` is what it named. */
export function userRoleUnsupported(given: string | undefined): CliError {
  return new CliError("USER_ROLE_UNSUPPORTED", {
    what:
      given === undefined
        ? "Nothing was created: no role was given."
        : `Nothing was created: \`${given}\` is not a role this command makes.`,
    why: "`nextly users create` makes the first administrator, so it takes `--role admin` alone. Other accounts are added in the admin.",
    next: "Run it with `--role admin`, or add the account from the admin's Users screen.",
  });
}

/** The email belongs to an account already. */
export function adminEmailInUse(): CliError {
  return new CliError("ADMIN_EMAIL_IN_USE", {
    what: "An account already uses that email. Nothing was created.",
    why: "That account would be given the administrator role and keep its own password, so the password given would be ignored.",
    next: "Choose another email.",
  });
}

// ── nextly users:clear-plaintext-passwords ──────────────────────────────────

/** `--apply` without the operator's statement about the hasher. */
export function passwordClearUnconfirmed(
  confirmFlag: string,
  command: string
): CliError {
  return new CliError("PASSWORD_CLEAR_UNCONFIRMED", {
    what: `Nothing was changed: --apply also needs ${confirmFlag}.`,
    why: `${confirmFlag} is your statement that every stored password was written by core's bcrypt or by the passwordHasher in nextly.config.ts, now and earlier. Another hasher's hashes can look like plain text here, and clearing them locks those people out.`,
    next: `If no other passwordHasher ever wrote a password, run \`nextly ${command} --apply ${confirmFlag}\`.`,
  });
}

/** The committed component map disagrees with what the configuration declares. */
export function componentMapOutOfDate(report: {
  files: string;
  disagreements: readonly string[];
}): CliError {
  return new CliError("COMPONENT_MAP_OUT_OF_DATE", {
    what: `The component map is out of date (${report.files}).`,
    why: report.disagreements.join("\n"),
    next: "Run `npx nextly generate:types` and commit both files.",
  });
}

// ── nextly generate:widget ──────────────────────────────────────────────────

/** The author closed a prompt; the prompt printed its own cancel line first. */
export function widgetGenerateCancelled(): CliError {
  return new CliError("WIDGET_GENERATE_CANCELLED", {
    what: "`nextly generate:widget` was cancelled, and wrote no widget.",
    why: "A prompt was closed before it was answered.",
    next: "Run `nextly generate:widget` again and answer its prompts, or give the answers as flags, as in `nextly generate:widget open-orders --view figure --no-collection`.",
  });
}

/**
 * The command refused what it was given, or what it found, and wrote nothing; `reason` says which.
 * It is an input refusal like any other, so it ends under `INPUT_REFUSED`.
 */
export function widgetNotGenerated(reason: string): CliError {
  return new CliError("INPUT_REFUSED", {
    what: "`nextly generate:widget` did not generate the widget.",
    why: asSentence(reason),
    next: "Fix what it names, then run `nextly generate:widget` again.",
  });
}
