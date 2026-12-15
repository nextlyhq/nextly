/**
 * Codes for plugins: installing and removing them, their migrations, and the schema guard that
 * keeps one owner's migration off another owner's tables.
 *
 * Most are mappings. The lifecycle, the boot gate, the plugin migration runner and the generator
 * refuse with a message that already says what happened and what to run; those are split into
 * their parts rather than reworded, so the CLI and the server log keep one wording, and the Why
 * line adds the cause where the message leaves it to the reader.
 *
 * @module cli/errors/areas/plugins
 */

import type { NextlyError } from "../../../errors/nextly-error";
import { newerFormatMessage } from "../../../plugins/declaration/newer-format";
import { CliError, type CliErrorParts } from "../cli-error";
import { defineCodes } from "../define";
import {
  asSentence,
  contextNames,
  contextNumber,
  contextString,
  sentences,
} from "../messages";

import { dataLossParts } from "./migrations";

/** The sentence a refusal ends with to say the run changed nothing. */
const NOTHING_CHANGED = /^Nothing was (?:changed|applied)\.$/;

/**
 * A refusal as its three parts, in its own words: the first sentence is what happened, the
 * sentences from `nextFrom` on are next, and those between are why, after `why` when the message
 * leaves the cause out. "Nothing was changed." goes last on the Why line, wherever the message
 * put it, since it is part of what the reader needs before acting.
 */
function refusal(
  message: string,
  options: { nextFrom: number; why?: string; next?: string }
): CliErrorParts {
  const all = sentences(message);
  const kept = all.filter(sentence => !NOTHING_CHANGED.test(sentence));
  const unchanged = all.filter(sentence => NOTHING_CHANGED.test(sentence));
  const between = kept.slice(1, options.nextFrom);
  const next = kept.slice(options.nextFrom).join(" ");
  return {
    what: kept[0] ?? message,
    why:
      [
        ...(options.why === undefined ? [] : [options.why]),
        ...between,
        ...unchanged,
      ]
        .join(" ")
        .trim() || "The command refused before it changed anything.",
    next:
      next || options.next || "Run the command again once the cause is fixed.",
  };
}

/**
 * Where the schema guard found what it refused: the migration, and the table, column or element
 * with whoever holds it, each only when the refusal recorded it.
 */
function guardedAt(error: NextlyError): string | undefined {
  const source = contextString(error, "source");
  const table = contextString(error, "table");
  const column = contextString(error, "column");
  const element = contextString(error, "element");
  const belongsTo = contextString(error, "belongsTo");
  if (source === undefined) return undefined;
  if (table === undefined) return `In \`${source}\`.`;
  const named = column ?? element;
  const target = named === undefined ? `\`${table}\`` : `\`${table}.${named}\``;
  const holder =
    belongsTo === undefined ? "" : `, which \`${belongsTo}\` holds`;
  return `In \`${source}\`, on ${target}${holder}.`;
}

/** Whether a sentence tells the reader what to do, rather than what happened. */
const IMPERATIVE = /^(?:Rewrite|Run|Change|Use|Put|Split)\b/;

/**
 * A schema guard refusal, as its three parts: the first sentence says what the migration would
 * do, the guard's verdict and where it found it are why, and a closing instruction, when the
 * refusal gives one, is next.
 */
function guardRefusal(error: NextlyError, next: string): CliErrorParts {
  const [first = error.publicMessage, ...rest] = sentences(error.publicMessage);
  const instruction = rest.length > 0 && IMPERATIVE.test(rest[rest.length - 1]);
  const verdict = instruction ? rest.slice(0, -1) : rest;
  const at = guardedAt(error);
  return {
    what: first,
    why: [...(at === undefined ? [] : [at]), ...verdict].join(" ") || first,
    next: instruction ? rest[rest.length - 1] : next,
  };
}

/**
 * Whether a drop-guard refusal is one the guard could not read its way through, rather than a
 * migration taking what another owner holds: an unreadable statement records its `reason`, and
 * the forms the guard cannot follow say so.
 */
function guardCouldNotRead(error: NextlyError): boolean {
  return (
    contextString(error, "reason") !== undefined ||
    /schema guard|cannot be checked/.test(error.publicMessage)
  );
}

/** The uninstall-time checks' shared cause line: the tables a full uninstall is judged by. */
const IDENTITY_CHECK =
  "A full uninstall reads each table's identity before and after the plugin's `onUninstall`, so its DOWN migrations never drop a table the hook put in place of the one they were judged against.";

export const PLUGIN_CODES = defineCodes({
  PLUGIN_ROLLBACK_MODULE_NOT_SHIPPED: {
    cause:
      "`nextly migrate:down --plugin` names a module the ledger records as applied that the configured version of the plugin no longer ships.",
    from: [
      {
        code: "INVALID_INPUT",
        reason: "plugin-module-not-shipped",
        describe: error => {
          const [what, ...next] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "A module's DOWN lives in the version of the plugin that shipped it. Nothing was changed.",
            next:
              next.join(" ") ||
              "Reinstall the version that shipped it before rolling it back.",
          };
        },
      },
    ],
  },
  PLUGIN_LIFECYCLE_LOCK_BUSY: {
    cause:
      "Another migration held the migrate lock, so a plugin install or uninstall ran nothing.",
    from: [
      {
        code: "CONFLICT",
        reason: "plugin-lifecycle-lock-busy",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "Plugins are installed and removed under the same lock as every schema change. Nothing was changed.",
            next: asSentence(
              rest.join(" ").replace(/^Nothing was changed — /, "") ||
                "Run it again once that migration finishes."
            ),
          };
        },
      },
    ],
  },
  PLUGIN_COMMAND_FROM_OLDER_RELEASE: {
    cause:
      "A plugin install or uninstall ran in production from a Nextly release older than the one that set the preset roles' grants, and changed nothing.",
    from: [
      {
        // Refused before anything is written (`refuseFromAnOlderRelease`): an install sets every
        // preset role's grants, which an older release than the recorded one leaves as they are.
        code: "CONFLICT",
        reason: "preset-grants-set-by-a-newer-release",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "An install sets every preset role's grants with the plugin's permissions, and a release older than the one that set them leaves them as they are, so neither command runs from it in production. Nothing was changed.",
            next: asSentence(
              rest.join(" ") ||
                "Run the command from the release that set them, or a newer one."
            ),
          };
        },
      },
    ],
  },
  PLUGIN_HOOK_SERVICES_REGISTERED: {
    cause:
      "A plugin's install or uninstall hook was not run, because the process already had services registered.",
    from: [
      {
        code: "CONFLICT",
        reason: "plugin-hook-services-registered",
        describe: error => ({
          what: error.publicMessage,
          why: "The hook runs with services of its own, and tearing them down afterwards would take the existing ones with them.",
          next: "Run the plugin command on its own, as `nextly plugins install` or `nextly plugins uninstall`, outside a process that has already started Nextly.",
        }),
      },
    ],
  },
  PLUGIN_HOOK_HANDLERS_RUNNING: {
    cause:
      "Event handlers a plugin's install or uninstall hook set off were still running when the command's wait ran out.",
    from: [
      {
        code: "CONFLICT",
        reason: "plugin-hook-handlers-running",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "Going on while they run could remove tables they are still reading, so the plugin's state was left as it was.",
            next:
              rest.join(" ") || "Run it again once what they do can finish.",
          };
        },
      },
    ],
  },
  OWNERSHIP_TAKEOVER_REFUSED: {
    cause:
      "A table or element recorded as one owner's would pass to another, so the change was refused.",
    from: [
      {
        code: "CONFLICT",
        reason: "table-owner-would-change",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "Each table and element has one owner, recorded in `nextly_schema_owners`, so no plugin or app takes over another's.",
            next:
              rest.join(" ") ||
              "Remove the earlier owner's rows from `nextly_schema_owners` if it was removed and its tables are meant to pass on.",
          };
        },
      },
      {
        code: "CONFLICT",
        reason: "element-owner-would-change",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "Each table and element has one owner, recorded in `nextly_schema_owners`, so no plugin or app takes over another's.",
            next:
              rest.join(" ") ||
              "Remove the earlier owner's rows from `nextly_schema_owners` if it was removed and its tables are meant to pass on.",
          };
        },
      },
    ],
  },
  PLUGIN_COLUMN_NOT_MIGRATED: {
    cause:
      "A column a plugin contributes to a table is not in the database, because the migration that adds it has not been applied.",
    from: [
      {
        code: "CONFLICT",
        reason: "contributed-column-not-migrated",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "The app's migrations add what a plugin contributes to the app's tables, and this one has not been applied here.",
            next:
              rest.join(" ") ||
              "Run `nextly migrate:create`, then `nextly migrate`.",
          };
        },
      },
    ],
  },
  PLUGIN_NEEDS_MIGRATED_DATABASE: {
    cause:
      "A plugin was installed or uninstalled on a database `nextly migrate` has not run on yet.",
    from: [
      {
        code: "CONFLICT",
        reason: "database-not-migrated",
        describe: error => ({
          what: "This database has not been migrated yet, so no plugin can be installed or uninstalled on it.",
          why: `It has none of ${contextNames(error, "missing")
            .map(table => `\`${table}\``)
            .join(", ")}, which record what each plugin owns.`,
          next: "Run `nextly migrate`, then run the command again.",
        }),
      },
    ],
  },
  PLUGIN_ACTION_ROW_NOT_FOUND: {
    cause:
      "A plugin's declared action named a row its caller may not read, or one that does not exist, so its route's handler did not run.",
    from: [
      {
        // A route bound to a declared action reads each row it names as the
        // caller, and answers a row it may not read as it answers a missing one.
        code: "NOT_FOUND",
        reason: "action-row-not-readable",
        describe: () => ({
          what: "A plugin's action named an entry that could not be found for this caller.",
          why: "An action acts only on entries its caller may read; one they may not read is answered as one that does not exist. Nothing was run.",
          next: "Run the action on an entry the caller can open in the admin.",
        }),
      },
    ],
  },
  ACTION_NOT_AVAILABLE: {
    cause:
      "A plugin's declared action was asked of an entry its rule does not hold for, or in a collection it is not offered on, so its route's handler did not run.",
    from: [
      {
        code: "ACTION_NOT_AVAILABLE",
        describe: error => ({
          what: error.publicMessage,
          why: "An action runs only on the entries its plugin declared it for, judged on each entry as its caller reads it. Nothing was run.",
          next: "Run the action on an entry the admin offers it on.",
        }),
      },
    ],
  },
  PLUGIN_NOT_FOUND: {
    cause:
      "The plugin named on the command line is not among the plugins the configuration lists.",
    from: [
      {
        // `plugins install` and `plugins uninstall` look the name up in the configuration.
        code: "NOT_FOUND",
        reason: "plugin-not-configured",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why:
              rest.join(" ") ||
              "The configuration registers no plugin by that name.",
            next: "Run `nextly plugins list` to see the configured plugins, and give one of their names exactly.",
          };
        },
      },
    ],
  },
  PLUGIN_INSTALL_TARGET_UNCLEAR: {
    cause:
      "`nextly plugins install` was given both a plugin name and `--all`, or neither.",
  },
  PLUGIN_PACKAGE_NOT_INSTALLED: {
    cause:
      "`nextly plugins add` found no installed package by the name it was given.",
  },
  PLUGIN_SHORT_NAME_UNKNOWN: {
    cause:
      "A plugin was named by a short name that is not in the catalogue of Nextly's own plugins, and a short name is never looked up on npm.",
  },
  PLUGIN_NAME_UNREADABLE: {
    cause:
      "A plugin was named by something that is neither a name to look up (a short name or a package name, with an optional version) nor a folder, git or web address.",
  },
  PLUGIN_NOT_A_NEXTLY_PLUGIN: {
    cause:
      "`nextly plugins add` was given a package that does not say it is a Nextly plugin: it has neither the `nextly-plugin` keyword nor `nextly` among its peer dependencies.",
  },
  PLUGIN_ARCHIVED: {
    cause:
      "`nextly plugins add` was given a Labs plugin that has been archived, so it is no longer added to sites.",
  },
  PLUGIN_DOES_NOT_FIT: {
    cause:
      "The version of a plugin `nextly plugins add` would add does not fit this site: its Nextly versions, its databases, the plugins it requires, or the plugins it can't run beside.",
  },
  PLUGIN_NOT_ON_REGISTRY: {
    cause:
      "The package registry has no package by the name `nextly plugins add` was given, or no version of it matching the one asked for.",
  },
  PLUGIN_REGISTRY_UNREACHABLE: {
    cause:
      "`nextly plugins add` could not read the plugin from the package registry, so it could not check that the plugin fits before installing it.",
  },
  PLUGIN_ADD_ON_SITE: {
    cause:
      "`nextly plugins add` was aimed at a saved site with `--site`. Plugins are added in code, on your machine, and reach a site when it is deployed.",
  },
  PLUGIN_ADD_JSON_NEEDS_PLAN: {
    cause:
      "`nextly plugins add` was run with `--json` without `--plan` or `--dry-run`. With `--json` it gives the plan as one document and changes nothing.",
    retired: {
      why: "`nextly plugins add --json` now applies the plan too, with `--yes`, and writes what it did as one document, with the package manager's output on standard error.",
    },
  },
  PLUGIN_ADD_NEEDS_APPROVAL: {
    cause:
      "`nextly plugins add` was run with no one at a terminal to approve the plan, or with `--json`, and without `--yes`, so it changed nothing.",
  },
  PLUGIN_ADD_NEEDS_CONSENT: {
    cause:
      "`nextly plugins add` refused a plugin that may reach the database directly or decide who is signed in: `nextly.config.ts` does not list it, and only you add that line. Nothing was changed.",
  },
  PLUGIN_ADD_ACCESS_DIFFERS: {
    cause:
      "Once installed, a plugin's package.json declares other access than the one the plan was read from, so `nextly plugins add` put every project file back and refused it.",
  },
  PLUGIN_ADD_CONSENT_NAME_DIFFERS: {
    cause:
      "A plugin asking for direct database access or sign-ins names itself otherwise than its package, so a line listing the package grants nothing. `nextly plugins add` put every file back.",
  },
  PLUGIN_HAS_INSTALL_SCRIPT: {
    cause:
      "A plugin's own package declares an install script (`preinstall`, `install` or `postinstall`). `nextly plugins add` never runs a plugin's own scripts, so it refuses the plugin before installing anything.",
  },
  PLUGIN_DECLARATION_DISAGREES: {
    cause:
      "Once installed, a plugin's own definition says something its declaration in package.json does not, so `nextly plugins add` put every project file back and refused it.",
  },
  PLUGIN_ADD_FAILED: {
    cause:
      "A step of `nextly plugins add` failed after the plan was approved, so every project file it changed was put back and the packages were installed again from the restored lockfile.",
  },
  PLUGIN_NOT_ADDED: {
    cause:
      "`nextly plugins update` named a plugin this project has not added: its package is not in package.json and node_modules.",
  },
  PLUGIN_UPDATE_TARGET_UNCLEAR: {
    cause:
      "`nextly plugins update` was given both a plugin name and `--all`, or neither.",
  },
  PLUGIN_UPDATE_NEEDS_APPROVAL: {
    cause:
      "`nextly plugins update` was run with no one at a terminal to approve the plan, or with `--json`, and without `--yes`, so it changed nothing.",
  },
  PLUGIN_UPDATE_NEW_ACCESS: {
    cause:
      "`nextly plugins update` found that the newer version asks for access the approved record does not hold, and no one at a terminal approved it, so it changed nothing.",
  },
  PLUGIN_UPDATE_FAILED: {
    cause:
      "A step of `nextly plugins update` failed after the plan was approved, so every project file it changed was put back and the packages were installed again from the restored lockfile, back at the version the site had.",
  },
  PLUGIN_DECLARATION_INVALID: {
    cause:
      "The `nextly.plugin` declaration in a package's package.json cannot be read, or names an export that makes no plugin.",
  },
  PLUGIN_DECLARATION_MALFORMED: {
    cause:
      "A package's declaration in the `nextly` key of its package.json names its format, and a field in it is missing or malformed.",
  },
  PLUGIN_DECLARATION_FORMAT_NEWER: {
    cause:
      "A package declares itself in the `nextly` key of its package.json in a format newer than this Nextly reads.",
  },
  PLUGIN_REGISTRATION_UNKNOWN: {
    cause:
      "`nextly plugins add` cannot tell how to register a package: it declares nothing, and its entry exports no single plugin.",
  },
  PLUGIN_OPTION_MISSING: {
    cause:
      "A plugin asks for options at install, and `nextly plugins add` was given none for some of them with no one at the terminal to ask.",
  },
  PLUGIN_OPTION_INVALID: {
    cause:
      "An option given to `nextly plugins add` is malformed, is not one the plugin asks for, or was refused by the plugin.",
  },
  PLUGIN_CONFIG_NOT_EDITABLE: {
    cause:
      "`nextly plugins add` cannot place a plugin in the configuration file safely, so it left the file as it was.",
  },
  PLUGIN_DISABLED: {
    cause:
      "The plugin to install or uninstall is disabled in the configuration, so its hooks would not run.",
    from: [
      {
        code: "PLUGIN_DISABLED",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "A disabled plugin's hooks do not run, so an install or uninstall of it could record a state its hook never produced. Nothing was changed.",
          }),
      },
    ],
  },
  PLUGIN_UNINSTALL_UNFINISHED: {
    cause:
      "A configured plugin's uninstall began and did not finish, so the app does not start with it.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_UNFINISHED",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "A plugin removed part way is refused in every environment, so its code never runs over the tables that are left.",
          }),
      },
    ],
  },
  PLUGIN_UNINSTALL_KEEP_DATA_MISMATCH: {
    cause:
      "An unfinished uninstall was run again with the other `--keep-data` setting than the one it began with.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_UNFINISHED",
        reason: "resumed-the-other-way",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "Run again, an uninstall carries on from where it stopped, and only the way it began: a full one may have dropped tables already, and one that kept its data has run `onUninstall` for tables it leaves.",
          }),
      },
    ],
  },
  PLUGIN_UNINSTALL_UNCONFIRMED: {
    cause:
      "A full plugin uninstall would delete data, and the deletion was not confirmed or consented to, so nothing changed.",
    from: [
      {
        // No consent covers the drops, with no terminal to ask, or the consent leaves one out.
        code: "PLUGIN_UNINSTALL_UNCONFIRMED",
        reason: "data-loss-needs-consent",
        describe: error => dataLossParts(error.publicMessage),
      },
      {
        // No consent covers the drops, with no terminal to ask, or the consent leaves one out.
        code: "PLUGIN_UNINSTALL_UNCONFIRMED",
        reason: "data-loss-not-covered",
        describe: error => dataLossParts(error.publicMessage),
      },

      {
        code: "PLUGIN_UNINSTALL_UNCONFIRMED",
        when: error => error.logContext?.verdict === "declined",
        describe: () => ({
          what: "Nothing was changed: the deletion was not confirmed.",
          why: "A full uninstall drops the plugin's tables, and the prompt that listed them was not answered yes.",
          next: "Run the uninstall again and confirm the deletion, or use --keep-data to leave the tables in place.",
        }),
      },
    ],
  },
  PLUGIN_UNINSTALL_IRREVERSIBLE: {
    cause:
      "A full uninstall was asked of a plugin with a migration that has no DOWN to undo it.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "A full uninstall undoes every migration or none: stopping at the first that cannot be undone would leave the plugin's schema half undone. Nothing was changed.",
          }),
      },
    ],
  },
  PLUGIN_MIGRATION_NOT_SHIPPED: {
    cause:
      "A full uninstall needs the DOWN of an applied migration the configured version of the plugin no longer ships.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "module-not-shipped",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "A migration's DOWN lives in the version of the plugin that shipped it. Nothing was changed.",
          }),
      },
    ],
  },
  PLUGIN_TABLES_NOT_MIGRATED: {
    cause:
      "A plugin's tables were created by a development push, so no applied migration can undo them.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "no-applied-module",
        describe: error => {
          // "<plugin> owns N table(s), listed above, but … to undo them — they were created by …"
          const [first = error.publicMessage, ...rest] = sentences(
            error.publicMessage
          );
          const dash = first.indexOf(" — ");
          const tables = contextNames(error, "tables");
          const listed =
            tables.length > 0 ? `Its tables: ${tables.join(", ")}.` : "";
          const unchanged = rest.filter(s => NOTHING_CHANGED.test(s));
          const next = rest.filter(s => !NOTHING_CHANGED.test(s)).join(" ");
          if (dash === -1) {
            return {
              what: first,
              why: [listed, ...unchanged].filter(Boolean).join(" "),
              next,
            };
          }
          const cause = first.slice(dash + 3);
          return {
            what: `${first.slice(0, dash)}.`,
            why: [
              `${cause.charAt(0).toUpperCase()}${cause.slice(1)}`,
              listed,
              ...unchanged,
            ]
              .filter(Boolean)
              .join(" "),
            next,
          };
        },
      },
    ],
  },
  PLUGIN_DOWN_KEEPS_TABLES: {
    cause:
      "A plugin's DOWN migrations, as written, do not drop every table it owns, so a full uninstall would leave some.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "down-leaves-tables",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "A full uninstall drops every table the plugin owns, and its DOWN statements are read for that before any of them runs.",
          }),
      },
    ],
  },
  PLUGIN_DOWN_LEFT_TABLES: {
    cause:
      "A plugin's DOWN migrations ran and left a table it owns in place, so the uninstall was not recorded.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "tables-left-by-down",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "Its DOWN statements were read to drop that table before they ran, so one did something its text does not say. Its migrations are recorded as rolled back.",
          }),
      },
    ],
  },
  PLUGIN_DOWN_LEFT_ELEMENTS: {
    cause:
      "A plugin's DOWN migrations ran and left a column, index, foreign key or check it added to another owner's table in place, so the uninstall was not recorded.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "elements-left-by-down",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "Its DOWN statements were to drop everything it added to other owners' tables, and one did not. Its migrations are recorded as rolled back, and its ownership records are kept so the element stays known as its own.",
          }),
      },
    ],
  },
  PLUGIN_TABLE_IDENTITY_UNREADABLE: {
    cause:
      "The database could not report the identity of a table a full uninstall drops, so the uninstall could not check its hook left it in place.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "table-identity-unreadable",
        describe: error =>
          refusal(error.publicMessage, { nextFrom: 1, why: IDENTITY_CHECK }),
      },
    ],
  },
  PLUGIN_HOOK_CHANGED_TABLES: {
    cause:
      "A plugin's `onUninstall` dropped, renamed or replaced a table its DOWN migrations were to drop.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "tables-changed-by-hook",
        describe: error =>
          refusal(error.publicMessage, { nextFrom: 1, why: IDENTITY_CHECK }),
      },
    ],
  },
  PLUGIN_HOOK_CHANGED_SCHEMA: {
    cause:
      "On SQLite, a plugin's `onUninstall` changed the database schema before its DOWN migrations ran.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_IRREVERSIBLE",
        reason: "schema-changed-by-hook",
        describe: error => refusal(error.publicMessage, { nextFrom: 2 }),
      },
    ],
  },
  PLUGIN_HAS_DEPENDENTS: {
    cause: "Another configured plugin depends on the plugin to uninstall.",
    from: [
      {
        code: "PLUGIN_HAS_DEPENDENTS",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "Removing it would leave the plugin that depends on it reading tables that are no longer there. Nothing was changed.",
          }),
      },
    ],
  },
  PLUGIN_UNINSTALL_WOULD_DROP_OTHERS: {
    cause:
      "A full uninstall would drop schema another owner built on the plugin's.",
    from: [
      {
        code: "PLUGIN_UNINSTALL_WOULD_DROP_OTHERS",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "Dropping it would delete data that belongs to the app or another plugin, which no consent to this uninstall covers. Nothing was changed.",
          }),
      },
    ],
  },
  PLUGIN_DEPENDENCY_NOT_INSTALLED: {
    cause:
      "A plugin to install depends on a plugin that is not installed on this database.",
    from: [
      {
        code: "PLUGIN_DEPENDENCY_NOT_INSTALLED",
        describe: error => {
          // A header, one line per dependency in the order to install them, "Nothing was changed."
          const lines = error.publicMessage.split("\n");
          const header = lines[0] ?? error.publicMessage;
          const last = lines.length > 1 ? lines[lines.length - 1] : "";
          return {
            what: header.replace(/, in this order:$/, "."),
            why: [
              "Install them in this order:",
              ...lines.slice(1, -1).map(line => line.trimStart()),
              last,
            ]
              .filter(Boolean)
              .join("\n"),
            next: "Install each dependency listed, in the order shown, then run this install again.",
          };
        },
      },
    ],
  },
  PLUGIN_NOT_INSTALLED: {
    cause:
      "In production, a configured plugin has not been installed on this database.",
    from: [
      {
        code: "PLUGIN_NOT_INSTALLED",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "In production a configured plugin starts only once `nextly plugins install` has run its `onInstall` and recorded it.",
          }),
      },
    ],
  },
  PLUGIN_SCHEMA_PREFIX_CHANGED: {
    cause:
      "A plugin's schema prefix is not the one its existing tables were created under.",
    from: [
      {
        // As `assertPluginPrefixesKept` throws it, before anything is planned: what changed, why
        // the prefix is fixed, and the declaration that keeps the tables.
        code: "CONFLICT",
        reason: "plugin-schema-prefix-changed",
        describe: error => {
          const [what = error.publicMessage, ...rest] = sentences(
            error.publicMessage
          );
          const next = rest.at(-1);
          return {
            what,
            why:
              rest.slice(0, -1).join(" ") ||
              "A plugin's prefix is fixed once its tables exist, since the rows cannot move to new names.",
            next:
              next ??
              "Declare the prefix its tables were created under in contributes.schema.prefix.",
          };
        },
      },
    ],
  },
  PLUGIN_SCHEMA_UNINSTALLED: {
    cause:
      "A plugin that has been uninstalled is still listed in the configuration.",
    from: [
      {
        code: "PLUGIN_SCHEMA_UNINSTALLED",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "Started again, it would run over tables its uninstall removed, and a development push would create them again, so it is refused in every environment.",
          }),
      },
    ],
  },
  PLUGIN_SCHEMA_BEHIND: {
    cause:
      "In production, a plugin expects a schema version its applied migrations have not reached.",
    from: [
      {
        // A start whose own migrations the data-loss consent refused: the first line says the
        // plugin is behind for it, and the rest is the consent's refusal, whose listing is why
        // and whose consent is what to do next.
        code: "PLUGIN_SCHEMA_BEHIND",
        reason: "data-loss-consent",
        describe: error => {
          const [what = error.publicMessage, ...refused] =
            error.publicMessage.split("\n");
          const consent = dataLossParts(refused.join("\n"));
          return {
            what,
            why: [consent.what, consent.why].filter(Boolean).join("\n"),
            next: consent.next,
          };
        },
      },
      {
        code: "PLUGIN_SCHEMA_BEHIND",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "The applied version is the newest `schemaVersion` among the plugin's migrations recorded as applied, and production does not start a plugin ahead of its tables.",
          }),
      },
    ],
  },
  PLUGIN_MIGRATIONS_UNAVAILABLE: {
    cause:
      "A plugin declares tables or table elements and ships no migrations to create them.",
    from: [
      {
        code: "PLUGIN_MIGRATIONS_UNAVAILABLE",
        describe: error => {
          // "A plugin declares … to create them. They exist in development through push; generate
          // the plugin's migrations before deploying."
          const [what = error.publicMessage, ...rest] = sentences(
            error.publicMessage
          );
          const [why, next] = rest.join(" ").split("; ");
          const tables = contextNames(error, "tables");
          return {
            what,
            why: [
              next === undefined
                ? why
                : `${why}, and a deployed database gets its tables only from migrations.`,
              ...(tables.length > 0
                ? [`Not migrated: ${tables.join(", ")}.`]
                : []),
            ]
              .filter(Boolean)
              .join(" "),
            next: "Generate the plugin's migrations before deploying, with `nextly migrate:create --plugin <entry>`.",
          };
        },
      },
    ],
  },
  MIGRATION_CHECKSUM_MISMATCH: {
    cause:
      "A plugin's migration changed after it was generated or after it was applied.",
    from: [
      {
        code: "MIGRATION_CHECKSUM_MISMATCH",
        // The module's own seal: the refusal records the checksum it carries as `expected`.
        when: error => error.logContext?.expected !== undefined,
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "An edited module is refused rather than re-hashed, so the SQL that runs is the SQL that was reviewed. Nothing was applied.",
          }),
      },
      {
        code: "MIGRATION_CHECKSUM_MISMATCH",
        // Against the ledger: the refusal records the checksum of what ran as `applied`.
        when: error => error.logContext?.applied !== undefined,
        describe: error => refusal(error.publicMessage, { nextFrom: 2 }),
      },
    ],
  },
  PLUGIN_APPLIED_MIGRATION_REMOVED: {
    cause:
      "A plugin no longer lists a migration the database records as applied.",
    from: [
      {
        code: "PLUGIN_MIGRATION_HISTORY_CHANGED",
        reason: "applied-module-missing",
        describe: error => refusal(error.publicMessage, { nextFrom: 2 }),
      },
    ],
  },
  PLUGIN_MIGRATION_BEFORE_APPLIED: {
    cause: "A plugin lists a migration that has not run ahead of one that has.",
    from: [
      {
        code: "PLUGIN_MIGRATION_HISTORY_CHANGED",
        reason: "pending-before-applied",
        describe: error => refusal(error.publicMessage, { nextFrom: 2 }),
      },
    ],
  },
  PLUGIN_MIGRATIONS_OUT_OF_ORDER: {
    cause:
      "A plugin lists its migrations in an order other than the order of their names.",
    from: [
      {
        code: "PLUGIN_MIGRATIONS_OUT_OF_ORDER",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "Every reader of a plugin's migrations runs them by name, so a list in another order is refused rather than sorted in silence.",
          }),
      },
    ],
  },
  PLUGIN_MIGRATION_SQL_MISSING: {
    cause:
      "A plugin migration changes the schema on this database's dialect and has no statements for it.",
    from: [
      {
        code: "PLUGIN_MIGRATION_SQL_MISSING",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "A module written for its author's SQL, such as one from `nextly migrate:create --plugin <entry> --blank`, runs only the statements it is given.",
          }),
      },
    ],
  },
  PLUGIN_MIGRATION_ADDS_UNFILLABLE_COLUMN: {
    cause:
      "A plugin migration would add a NOT NULL column with no default to a table that already has rows.",
    from: [
      {
        code: "PLUGIN_MIGRATION_ADDS_UNFILLABLE_COLUMN",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "SQLite refuses such a column, PostgreSQL refuses it once the table has rows, and MySQL fills the rows with 0 or '' without saying so, so it is refused on every dialect when the migration is generated.",
          }),
      },
    ],
  },
  PLUGIN_MIGRATION_DROPS_CREATED_SCHEMA: {
    cause:
      "A generated plugin migration would drop a table or column an earlier migration of the plugin created.",
    from: [
      {
        code: "PLUGIN_MIGRATION_DROPS_CREATED_SCHEMA",
        describe: error =>
          refusal(error.publicMessage, {
            nextFrom: 1,
            why: "The generator cannot tell a rename from a drop and an add, so it does not drop what the plugin created on its own.",
          }),
      },
    ],
  },
  PLUGIN_SCHEMA_VERSION_NOT_ADVANCED: {
    cause:
      "A plugin's declared `schemaVersion` does not move past the one on its last migration.",
    from: [
      {
        code: "PLUGIN_SCHEMA_VERSION_NOT_ADVANCED",
        describe: error => {
          const plugin = contextString(error, "plugin");
          const previous = contextNumber(error, "previousSchemaVersion");
          const declared = contextNumber(error, "declared");
          const named = plugin === undefined ? "the plugin" : `\`${plugin}\``;
          const behind =
            previous !== undefined &&
            declared !== undefined &&
            declared < previous;
          const [what = error.publicMessage, ...rest] = sentences(
            error.publicMessage
          );
          return {
            what,
            why: [
              ...rest,
              "The runner takes a plugin's schema version from its last migration, so a new migration that changes the schema must declare a higher one.",
            ].join(" "),
            next:
              previous === undefined
                ? `Raise \`schemaVersion\` in ${named}, then generate the migration again.`
                : behind
                  ? `Set \`schemaVersion\` in ${named} to ${String(previous)} or more, then generate the migration again.`
                  : `Raise \`schemaVersion\` in ${named} above ${String(previous)}, then generate the migration again.`,
          };
        },
      },
    ],
  },
  DROP_OF_FOREIGN_TABLE: {
    cause:
      "A migration would drop, rename or change a table, column or index that belongs to a different owner.",
    from: [
      {
        code: "DROP_OF_FOREIGN_TABLE",
        describe: error =>
          guardRefusal(
            error,
            "Change only what this migration's owner holds: a change to another owner's table belongs in that owner's migrations."
          ),
      },
    ],
  },
  MIGRATION_SQL_UNCHECKABLE: {
    cause:
      "A migration's SQL is in a form the schema guard cannot read, so it cannot check the migration leaves other owners' tables alone.",
    from: [
      {
        code: "DROP_OF_FOREIGN_TABLE",
        when: guardCouldNotRead,
        describe: error => {
          const reason = contextString(error, "reason");
          if (reason === undefined) {
            return guardRefusal(
              error,
              "Rewrite the statement as plain SQL on the table it names, one change per statement."
            );
          }
          // An unreadable statement: the guard records what it could not read as `reason`.
          const source = contextString(error, "source");
          const [what = error.publicMessage, ...rest] = sentences(
            error.publicMessage
          );
          return {
            what,
            why: [
              `${source === undefined ? "A statement" : `A statement in \`${source}\``} could not be read: ${reason}.`,
              ...rest,
            ].join(" "),
            next: "Rewrite that statement as plain SQL the guard can read; `--verbose` shows the statement.",
          };
        },
      },
    ],
  },
});

/** `nextly plugins info <name>` named a plugin the configuration does not list. */
export function pluginNotFound(name: string): CliError {
  return new CliError("PLUGIN_NOT_FOUND", {
    what: `Plugin "${name}" not found.`,
    why: "No plugin the configuration lists has that name or admin slug.",
    next: "Run `nextly plugins list` to see installed plugins.",
  });
}

/** `nextly plugins install` given a name with `--all`, or neither. */
export function installTargetUnclear(name: string | undefined): CliError {
  return new CliError("PLUGIN_INSTALL_TARGET_UNCLEAR", {
    what:
      name === undefined
        ? "`nextly plugins install` was not told which plugin to install."
        : `\`nextly plugins install\` was given both "${name}" and \`--all\`.`,
    why: "It installs one named plugin, or every configured plugin with `--all`, never both.",
    next: 'Name one plugin to install, or pass --all to install every configured plugin: "nextly plugins install <name>" or "nextly plugins install --all".',
  });
}

// ── nextly plugins add ──────────────────────────────────────────────────────

/**
 * `text` ending as a sentence, as written: its first word is often a name
 * (`siteUrl`, `nextly.config.ts`) that a capital would misspell, so the
 * callers write the capital themselves where one belongs.
 */
const closed = (text: string): string => {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

/** The package `nextly plugins add` was given is not in the project's `node_modules`. */
export function pluginPackageNotInstalled(pkg: string): CliError {
  return new CliError("PLUGIN_PACKAGE_NOT_INSTALLED", {
    what: `No installed package is named "${pkg}".`,
    why: "The package is read from the project's node_modules once it is installed, and it is not there. A folder or a git address is installed under the name in its own package.json.",
    next: `Install it, or give the name it is installed under, then run \`nextly plugins add ${pkg} --skip-install\`.`,
  });
}

/**
 * A short name the catalogue of Nextly's own plugins does not hold. It is
 * refused rather than looked up on npm, where anyone could have published a
 * package by that word. `nearest` holds the official short names nearest it,
 * a likely misspelling, which are offered by name and never installed in its
 * place; with none near, the person is pointed to the search.
 */
export function pluginShortNameUnknown(
  name: string,
  nearest: readonly string[] = [],
  version?: string
): CliError {
  const quoted = nearest.map(near => `"${near}"`);
  // The version given with the miss is kept in the command suggested.
  const at = version === undefined ? "" : `@${version}`;
  const next =
    nearest.length === 0
      ? `Run \`nextly plugins search ${name}\` to find plugins that match, each with the command that adds it.`
      : nearest.length === 1
        ? `Did you mean ${quoted[0]}? Run \`nextly plugins add ${nearest[0]}${at}\`.`
        : `Did you mean ${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}? Run \`nextly plugins add\` with the one you meant.`;
  return new CliError("PLUGIN_SHORT_NAME_UNKNOWN", {
    what: `No Nextly plugin is called "${name}".`,
    why: "A short name is looked up only in the catalogue of Nextly's own plugins, never on npm, so a package published under that word cannot stand in for one of them. Nothing was changed.",
    next,
  });
}

/**
 * A name given for a plugin that is neither a name to look up nor a folder,
 * git or web address: an alias such as `seo@npm:other`, or a word npm would
 * still read as a registry package. It is refused rather than passed on, so
 * no word reaches npm by that road.
 */
export function pluginNameUnreadable(given: string): CliError {
  return new CliError("PLUGIN_NAME_UNREADABLE", {
    what: `"${given}" is not a plugin name Nextly can read.`,
    why: "A plugin is named by its short name, its package name (with a version if you like), or a folder, git or web address. Anything else is refused rather than looked up on npm. Nothing was changed.",
    next: "Name it by its short name (`seo`), by its package name (`@acme/nextly-seo` or `nextly-plugin-seo`, optionally `@1.2.0`), or by its folder, git or web address. An `npm:` alias isn't read.",
  });
}

/** `name` at `version`, as a person reads it: `@acme/seo 1.2.0`, or the name alone. */
const withVersion = (name: string, version: string | undefined): string =>
  version === undefined ? name : `${name} ${version}`;

/**
 * A package that does not say it is a Nextly plugin, refused before anything
 * is installed: a package named like a plugin that is something else is never
 * added by mistake.
 */
export function pluginNotANextlyPlugin(
  pkg: string,
  version?: string
): CliError {
  return new CliError("PLUGIN_NOT_A_NEXTLY_PLUGIN", {
    what: `${withVersion(pkg, version)} is not a Nextly plugin.`,
    why: "A Nextly plugin says so in its package.json, with the `nextly-plugin` keyword or `nextly` among its peer dependencies, and this package has neither. Nothing was installed or changed.",
    next: "Check the package name. If it is your own plugin, add the `nextly-plugin` keyword to its package.json, then run the command again.",
  });
}

/**
 * The plugin is a Labs plugin that has been archived: it is refused whatever
 * the version, with the reason it was archived.
 */
export function pluginArchived(name: string, reason: string): CliError {
  return new CliError("PLUGIN_ARCHIVED", {
    what: `${name} is archived, so it can't be added.`,
    why: `${reason} Nothing was installed or changed.`,
    next: "Run `nextly plugins search` for a plugin that does what you need. A site that has it already keeps running; remove it before you upgrade Nextly past the versions it works with.",
  });
}

/**
 * The plugin, at the version that would be added, does not fit this site.
 * Each reason is named, and the newest earlier version that fits, where one
 * does, with the command that adds it.
 */
export function pluginDoesNotFit(args: {
  name: string;
  version: string | undefined;
  reasons: readonly string[];
  earlier?: string;
}): CliError {
  const { name, version, reasons, earlier } = args;
  return new CliError("PLUGIN_DOES_NOT_FIT", {
    what: `${withVersion(name, version)} doesn't fit this site.`,
    why: `${reasons.join(" ")} Nothing was installed or changed.`,
    next:
      earlier === undefined
        ? "Upgrade Nextly with `nextly upgrade` or change what the reasons name, then run the command again; or ask the plugin's author for a version that fits."
        : `Version ${earlier} fits this site. Run \`nextly plugins add ${name}@${earlier}\` to add it.`,
  });
}

/** The registry has no such package, or no version of it matching the one asked for. */
export function pluginNotOnRegistry(pkg: string, version?: string): CliError {
  return new CliError("PLUGIN_NOT_ON_REGISTRY", {
    what:
      version === undefined
        ? `The package registry has no package named "${pkg}".`
        : `The package registry has no version of "${pkg}" matching "${version}".`,
    why: "The plugin is read from the registry before anything is installed, so it can be checked first. Nothing was installed or changed.",
    next:
      version === undefined
        ? "Check the package name; a Nextly plugin is named by its short name, such as `seo`, or its full package name."
        : `Check the version, or run \`nextly plugins add ${pkg}\` for the version that fits this release.`,
  });
}

/** The registry could not be read, so the plugin could not be checked before installing it. */
export function pluginRegistryUnreachable(
  pkg: string,
  registry: string,
  reason: string
): CliError {
  return new CliError("PLUGIN_REGISTRY_UNREACHABLE", {
    what: `"${pkg}" could not be read from the package registry.`,
    why: `${closed(`The registry at ${registry} could not be reached: ${reason}`)} A plugin is checked before it is installed, and nothing was installed or changed.`,
    next: `Run the command again once the registry can be reached. To add a package you have installed yourself, run \`nextly plugins add ${pkg} --skip-install\`.`,
  });
}

/**
 * `nextly plugins add` aimed at a saved site: plugins are added in code, on
 * the person's machine, and reach a site through a deploy.
 */
export function pluginAddOnSite(
  site: string,
  command: "add" | "update" = "add"
): CliError {
  return new CliError("PLUGIN_ADD_ON_SITE", {
    what: `A plugin can't be ${command === "add" ? "added" : "updated"} on the site "${site}".`,
    why: "Plugins are added in code: the package, the configuration and the build change together, and a site gets them when it is deployed. Nothing was changed.",
    next: `Run \`nextly plugins ${command}\` without \`--site\` on your machine, commit the change, and deploy it.`,
  });
}

/** `nextly plugins update` named a plugin the project has not added. */
export function pluginNotAdded(name: string): CliError {
  return new CliError("PLUGIN_NOT_ADDED", {
    what: `${name} is not added to this project, so there is nothing to update.`,
    why: "Its package is not in the project's package.json and node_modules. Nothing was changed.",
    next: `Run \`nextly plugins add ${name}\` to add it, or \`nextly plugins list\` to see the plugins this project has.`,
  });
}

/** `nextly plugins update` given a name with `--all`, or neither. */
export function updateTargetUnclear(name: string | undefined): CliError {
  return new CliError("PLUGIN_UPDATE_TARGET_UNCLEAR", {
    what:
      name === undefined
        ? "`nextly plugins update` was not told which plugin to update."
        : `\`nextly plugins update\` was given both "${name}" and \`--all\`.`,
    why: "It updates one named plugin, or every plugin the project has added with `--all`, never both. Nothing was changed.",
    next: 'Name one plugin to update, or pass --all to update every plugin: "nextly plugins update <name>" or "nextly plugins update --all".',
  });
}

/**
 * The update's plan needs an approval nobody gave: no terminal to ask at, or
 * `--json`, and no `--yes`. `command` is the one that applies it.
 */
export function pluginUpdateNeedsApproval(
  name: string,
  command: string,
  reason: "no-terminal" | "json"
): CliError {
  return new CliError("PLUGIN_UPDATE_NEEDS_APPROVAL", {
    what: `The plan to update ${name} was not applied: nobody approved it.`,
    why: `${
      reason === "json"
        ? "With `--json` the command asks nothing."
        : "There is no terminal to ask at."
    } Updating a plugin installs new code and changes the project, so it needs \`--yes\` to go on without a question. Nothing was changed.`,
    next: `Read the plan, then run \`${command}\` to apply it.`,
  });
}

/**
 * The newer version asks for access the approved record does not hold, and
 * nobody at a terminal approved it: `--yes` does not, since access is never a
 * routine question.
 */
export function pluginUpdateNewAccess(
  name: string,
  version: string,
  access: readonly string[],
  reason: "no-terminal" | "json"
): CliError {
  return new CliError("PLUGIN_UPDATE_NEW_ACCESS", {
    what: `${name} ${version} asks for access that was not approved before: it ${access.join("; ")}.`,
    why: `${
      reason === "json"
        ? "With `--json` the command asks nothing."
        : "There is no terminal to ask at."
    } An update never widens what a plugin may do without the person approving it again, and \`--yes\` does not approve access. Nothing was changed.`,
    next: `Run \`nextly plugins update ${name}\` at a terminal and answer the question, or stay on the version you have.`,
  });
}

/** A step of the update failed: the files were put back, and the step and its reason named. */
export function pluginUpdateFailed(args: {
  name: string;
  from: string;
  step: string;
  reason: string;
  restored: readonly string[];
  reinstalled: boolean;
}): CliError {
  const put =
    args.restored.length === 0
      ? "No project file had changed."
      : `Put back as they were: ${args.restored.join(", ")}.`;
  return new CliError("PLUGIN_UPDATE_FAILED", {
    what: `Updating ${args.name} failed at its ${args.step} step; the site keeps ${args.from}.`,
    why: `${closed(args.reason)} ${put}${
      args.reinstalled
        ? " node_modules was installed again from the restored lockfile."
        : ""
    }`,
    next: "Fix what the reason names, then run the command again.",
  });
}

/**
 * The plan needs an approval nobody gave: no terminal to ask at, or `--json`,
 * and no `--yes`. `command` is the one that applies it.
 */
export function pluginAddNeedsApproval(
  name: string,
  command: string,
  reason: "no-terminal" | "json"
): CliError {
  return new CliError("PLUGIN_ADD_NEEDS_APPROVAL", {
    what: `The plan to add ${name} was not applied: nobody approved it.`,
    why: `${
      reason === "json"
        ? "With `--json` the command asks nothing."
        : "There is no terminal to ask at."
    } Adding a plugin installs code and changes the project, so it needs \`--yes\` to go on without a question. Nothing was changed.`,
    next: `Read the plan, then run \`${command}\` to apply it.`,
  });
}

/** What each kind of access only the app's config grants lets a plugin do, in words. */
const CONSENT_KIND_WORDS = {
  rawSql: "reach the database directly",
  login: "decide who is signed in",
} as const;

/**
 * The plugin asks for access only the app's own config grants, direct
 * database access or deciding who is signed in, and the config does not list
 * it: each kind with the exact line to add. The command never adds the line,
 * so it changed nothing.
 */
export function pluginAddNeedsConsent(
  name: string,
  needs: readonly { kind: keyof typeof CONSENT_KIND_WORDS; line: string }[]
): CliError {
  const asks = needs.map(need => CONSENT_KIND_WORDS[need.kind]);
  const lines = needs.map(need => `\`${need.line}\``);
  return new CliError("PLUGIN_ADD_NEEDS_CONSENT", {
    what: `${name} was not added: it asks to ${asks.join(" and ")}, which only your nextly.config.ts can grant.`,
    why: "Nextly never grants that itself, with or without `--yes`: the line naming the plugin goes in your own config, where it is reviewed with your code. Nothing was installed or changed.",
    next: `Review the plugin, add ${lines.length === 1 ? "this line" : "these lines"} to nextly.config.ts yourself: ${lines.join(" and ")}, then run the add again.`,
  });
}

/**
 * The installed package declares other access than the package.json the plan
 * was read from: the person approved what the plan showed, so the plugin is
 * not added, each difference named.
 */
export function pluginAddAccessDiffers(
  name: string,
  differences: readonly string[]
): CliError {
  return new CliError("PLUGIN_ADD_ACCESS_DIFFERS", {
    what: `${name} as installed declares other access than the plan you approved.`,
    why: `As installed, ${differences.join("; ")}. The plan was read from the package before it was installed, and an approval covers only what the plan showed, so the plugin was not added. Every project file was put back.`,
    next: "Check where the package is installed from: an override in package.json, a workspace link, or a registry that serves another package.json. To approve the package as it is there, add it from its folder (`nextly plugins add ./path/to/plugin`), which reads the plan from that folder.",
  });
}

/**
 * A plugin asking for access only the app's config grants names itself
 * otherwise than its package, so the line the plan named, listing the
 * package, grants nothing: refused after the install, every file put back.
 */
export function pluginAddConsentNameDiffers(
  packageName: string,
  pluginName: string,
  lines: readonly string[]
): CliError {
  return new CliError("PLUGIN_ADD_CONSENT_NAME_DIFFERS", {
    what: `${packageName} names its plugin "${pluginName}", not "${packageName}", and asks for access only your nextly.config.ts can grant.`,
    why: `The plan lists a plugin under its package's name, the only name known before the install, so ${lines.map(line => `\`${line}\``).join(" and ")} grants this plugin nothing. Every project file was put back.`,
    next: `If you added that line for this plugin, take it out of nextly.config.ts again. Ask the plugin's author to name the plugin "${packageName}": \`nextly plugins add\` adds a plugin asking for this access only under its package's name.`,
  });
}

/** The plugin's own package declares install scripts, which are never run. */
export function pluginHasInstallScript(
  name: string,
  version: string | undefined,
  scripts: readonly string[]
): CliError {
  const named = scripts.map(script => `\`${script}\``).join(", ");
  return new CliError("PLUGIN_HAS_INSTALL_SCRIPT", {
    what: `${withVersion(name, version)} declares an install script (${named}).`,
    why: "Nextly never runs a plugin's own install scripts: what a plugin needs is declared in its package.json and applied by `nextly plugins add`, with a plan first and a way back. Nothing was installed or changed.",
    next: "Ask the plugin's author to remove the script and declare what it sets up instead; if it is your own plugin, remove it, then run the command again.",
  });
}

/** The installed plugin's definition disagrees with its declaration, each difference named. */
export function pluginDeclarationDisagrees(
  name: string,
  differences: readonly string[]
): CliError {
  return new CliError("PLUGIN_DECLARATION_DISAGREES", {
    what: `The declaration of ${name} does not match the plugin's own definition.`,
    why: `${differences.join(" ")} The plan was made from the declaration, so the plugin was not added. Every project file was put back.`,
    next: "Tell the plugin's author: its own test suite can run `checkPluginPackageDeclaration` from `@nextlyhq/plugin-sdk` to find the same differences. If it is your own plugin, make the two agree, then run the command again.",
  });
}

/** A step of the apply failed: the files were put back, and the step and its reason named. */
export function pluginAddFailed(args: {
  name: string;
  step: string;
  reason: string;
  restored: readonly string[];
  reinstalled: boolean;
}): CliError {
  const put =
    args.restored.length === 0
      ? "No project file had changed."
      : `Put back as they were: ${args.restored.join(", ")}.`;
  return new CliError("PLUGIN_ADD_FAILED", {
    what: `Adding ${args.name} failed at its ${args.step} step.`,
    why: `${closed(args.reason)} ${put}${
      args.reinstalled
        ? " node_modules was installed again from the restored lockfile."
        : ""
    }`,
    next: "Fix what the reason names, then run the command again.",
  });
}

/** A package's `nextly.plugin` declaration is malformed, or names something that makes no plugin. */
export function pluginDeclarationInvalid(
  pkg: string,
  problem: string
): CliError {
  return new CliError("PLUGIN_DECLARATION_INVALID", {
    what: `The \`nextly.plugin\` declaration of "${pkg}" cannot be used.`,
    why: `${closed(problem)} The package's package.json declares how it is registered, and that is the plugin's to fix.`,
    next: `Register it by hand as the package's README shows, then run \`nextly plugins install\` with the plugin's name; and tell the plugin's author.`,
  });
}

/**
 * A package's declaration names its format and does not hold to it: refused
 * before anything in it is used. Today's `nextly.plugin` block alone, with no
 * format, keeps its own code.
 */
export function pluginDeclarationMalformed(
  pkg: string,
  problems: readonly string[]
): CliError {
  return new CliError("PLUGIN_DECLARATION_MALFORMED", {
    what: `The \`nextly\` declaration of "${pkg}" cannot be read.`,
    why: `${problems.map(problem => closed(problem)).join(" ")} The package's package.json says what the plugin needs, and that is the plugin's to fix. The package may already be installed; your configuration was not changed.`,
    next: "Tell the plugin's author, or add a version of the plugin whose declaration reads.",
  });
}

/**
 * A package declares itself in a format newer than this Nextly reads: refused
 * before anything in it is used, rather than read as if it meant what this
 * Nextly's format means.
 */
export function pluginDeclarationFormatNewer(
  pkg: string,
  format: number,
  core?: string
): CliError {
  return new CliError("PLUGIN_DECLARATION_FORMAT_NEWER", {
    what: `"${pkg}" declares itself in format ${format}, which this Nextly cannot read.`,
    why: `${newerFormatMessage(format, core)} The package may already be installed; your configuration was not changed.`,
    next:
      core === undefined
        ? "Upgrade Nextly with `nextly upgrade`, or add a version of the plugin this Nextly reads."
        : `Upgrade Nextly to a release in "${core}" with \`nextly upgrade\`, or add a version of the plugin this Nextly reads.`,
  });
}

/** A package with no declaration whose entry exports no single plugin definition. */
export function pluginRegistrationUnknown(pkg: string, why: string): CliError {
  return new CliError("PLUGIN_REGISTRATION_UNKNOWN", {
    what: `Nextly cannot tell how to register "${pkg}".`,
    why: `${closed(why)} A package that declares nothing is registered by the one plugin its entry exports.`,
    next: `Add it to \`plugins\` in nextly.config.ts as the package's README shows, then run \`nextly plugins install\` with the plugin's name.`,
  });
}

/** An option a plugin asks for at install, as its declaration describes it. */
export interface PluginInstallOption {
  name: string;
  description: string;
}

/** Options a plugin asks for that were not given, with no one at the terminal to ask. */
export function pluginOptionMissing(
  pkg: string,
  missing: readonly PluginInstallOption[]
): CliError {
  const flags = missing.map(option => `--option ${option.name}=<value>`);
  return new CliError("PLUGIN_OPTION_MISSING", {
    what: `"${pkg}" needs ${missing.map(option => option.name).join(", ")} to be installed.`,
    why: `${missing.map(option => `${option.name}: ${closed(option.description)}`).join(" ")} The configuration was not changed.`,
    next: `Run the command again with ${flags.join(" ")}, or in a terminal to be asked.`,
  });
}

/** An option given to `nextly plugins add` that cannot be used. */
export function pluginOptionInvalid(pkg: string, problem: string): CliError {
  return new CliError("PLUGIN_OPTION_INVALID", {
    what: `An option given for "${pkg}" cannot be used.`,
    why: `${closed(problem)} The configuration was not changed.`,
    next: "Run the command again with each option as `--option <name>=<value>`, named as the plugin asks.",
  });
}

/** The config file cannot be edited safely; the lines to add by hand. */
export function pluginConfigNotEditable(
  reason: string,
  lines: readonly string[],
  pluginName: string
): CliError {
  return new CliError("PLUGIN_CONFIG_NOT_EDITABLE", {
    what: "The plugin was not added to your configuration.",
    why: `${closed(reason)} The file was left as it was.`,
    next: `Add ${lines.map(line => `\`${line}\``).join(" and ")} to it, then run \`nextly plugins install ${pluginName}\`.`,
  });
}
