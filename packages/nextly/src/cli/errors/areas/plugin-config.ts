/**
 * Codes for what a plugin declares in the configuration: its routes, schema contributions,
 * permissions, admin widgets, client configuration, document views and blocks.
 *
 * Each is refused while the configuration loads, so any command that loads it can end with one.
 * The refusals keep a generic public message ("Plugin configuration is invalid.") for the HTTP
 * surface and write the sentence an author acts on to `logMessage`, which names the plugin and the
 * declaration. These read that sentence, splitting it into what, why and next where it already
 * says all three, rather than rewording it. Plugin resolution raises one code for many causes,
 * told apart by `logContext.reason`, and each reason here has a code of its own.
 *
 * @module cli/errors/areas/plugin-config
 */

import {
  BUILDER_DEFINITION_MISSING_ISSUE,
  RELATION_TARGET_MISSING_ISSUE,
} from "../../../domains/schema/ui-schema/definition-issues";
import type { NextlyError } from "../../../errors/nextly-error";
import type { CliErrorParts } from "../cli-error";
import { defineCodes, type FromError } from "../define";
import {
  asSentence,
  contextNames,
  contextNumber,
  contextString,
  sentences,
} from "../messages";

/** A string the error's log context carries under `key`, or `fallback`. */
function field(error: NextlyError, key: string, fallback = ""): string {
  return contextString(error, key) ?? fallback;
}

/** A number the error's log context carries under `key`, as text. */
function count(error: NextlyError, key: string): string {
  const value = contextNumber(error, key);
  return value === undefined ? "" : String(value);
}

/** The strings the error's log context lists under `key`. */
function names(error: NextlyError, key: string): string[] {
  return contextNames(error, key);
}

/** The message of each issue of `code` a validation error lists, in its order. */
function issueMessages(error: NextlyError, code: string): string[] {
  const data = error.publicData as
    | { errors?: Array<{ code?: unknown; message?: unknown }> }
    | undefined;
  return (data?.errors ?? [])
    .filter(issue => issue.code === code)
    .map(issue => (typeof issue.message === "string" ? issue.message : ""));
}

/** The sentence the throw site wrote for whoever fixes it; the public message is generic. */
function detail(error: NextlyError): string {
  return (error.logMessage ?? error.publicMessage).trim();
}

/**
 * `text` closed with a stop, its first letter kept: a problem that begins with an option's name
 * (`rawBody is only meaningful …`) must not have that name capitalised.
 */
function closed(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** `message` either side of `marker`, or undefined when the marker is not in it. */
function cut(message: string, marker: string): [string, string] | undefined {
  const at = message.indexOf(marker);
  if (at === -1) return undefined;
  return [message.slice(0, at), message.slice(at + marker.length)];
}

/**
 * A message that says what happened and then, from `marker` on, what to do, as its two parts.
 * `marker` begins the next step and stays in it, unless it is only the separator `"; "`. The
 * whole message is what happened when the marker is missing.
 */
function whatThenNext(
  message: string,
  marker: string,
  fallbackNext: string
): { what: string; next: string } {
  const parts = cut(message, marker);
  if (parts === undefined) return { what: message, next: fallbackNext };
  const next =
    marker.trim() === ";"
      ? asSentence(parts[1])
      : `${marker.trimStart()}${parts[1]}`.trim();
  return { what: asSentence(parts[0]), next };
}

/** Owners as a reader names them: `app` is the configuration itself. */
function ownersOf(error: NextlyError): string {
  const owners = names(error, "owners").map(owner =>
    owner === "app" ? "`nextly.config.ts`" : `"${owner}"`
  );
  return owners.join(" and ");
}

/** A plugin resolution refusal with the given reason. */
function resolved(
  reason: string,
  describe: (error: NextlyError) => CliErrorParts
): FromError[] {
  return [{ code: "PLUGIN_RESOLUTION_ERROR", reason, describe }];
}

/**
 * A plugin's admin widget or client configuration that is not JSON: the first sentence names the
 * plugin and the keys, and the rest says why only JSON can be sent.
 */
function notJson(error: NextlyError, declared: string): CliErrorParts {
  const message = detail(error);
  const parts = cut(message, ". It is serialized");
  const keys = names(error, "keys");
  return {
    what: parts === undefined ? message : `${parts[0]}.`,
    why:
      parts === undefined
        ? "It is sent to the browser as JSON, so it may hold only strings, numbers, booleans, null, arrays and plain objects."
        : `It is serialized${parts[1]}`,
    next:
      keys.length > 0
        ? `Remove ${keys.map(key => `\`${key}\``).join(", ")} from ${declared}, or give ${keys.length === 1 ? "it" : "each"} a value of strings, numbers, booleans, null, arrays or plain objects.`
        : `Declare ${declared} as plain JSON: strings, numbers, booleans, null, arrays and plain objects.`,
  };
}

/**
 * A plugin declaration refusal whose message opens with its own stable prefix
 * (`NEXTLY_JOB_COLLISION: …`): known by that prefix, and read as the sentence after it.
 */
const prefixed = (prefix: string, why: string, next: string) => [
  {
    code: "INVALID_INPUT",
    when: (error: NextlyError) => error.publicMessage.startsWith(`${prefix}:`),
    describe: (error: NextlyError) => ({
      what: asSentence(error.publicMessage.slice(prefix.length + 1)),
      why,
      next,
    }),
  },
];

export const PLUGIN_CONFIG_CODES = defineCodes({
  PLUGIN_JOB_SLUG_TAKEN: {
    cause:
      "A plugin declares a job slug that another plugin, a reserved namespace or a built-in job type already uses.",
    from: prefixed(
      "NEXTLY_JOB_COLLISION",
      "Jobs are queued and run by their slug, so each slug names one job.",
      "Rename the plugin's job, or remove one of the two plugins that declare it."
    ),
  },
  PLUGIN_WIDGET_SOURCE_INVALID: {
    cause:
      "A plugin contributes a widget source with no id, or without the resolver functions a source needs.",
    from: prefixed(
      "NEXTLY_WIDGET_SOURCE_INVALID",
      "The dashboard reads a widget's data through its source's resolver, found by the source's id.",
      "Give the source an `id` and a `resolve` function (and `resolveMany`, if it declares one, as a function), or update the plugin."
    ),
  },
  PLUGIN_WIDGET_SOURCE_RESERVED: {
    cause:
      "A plugin contributes a widget source in a namespace Nextly reserves.",
    from: prefixed(
      "NEXTLY_WIDGET_SOURCE_RESERVED",
      "Nextly's own widget sources live in that namespace, so a plugin's would shadow one.",
      "Give the source an id in the plugin's own namespace, or update the plugin."
    ),
  },
  PLUGIN_WIDGET_SOURCE_NAMESPACE: {
    cause:
      "A plugin contributes a widget source whose id is not in the plugin's own namespace.",
    from: prefixed(
      "NEXTLY_WIDGET_SOURCE_NAMESPACE",
      "A contributed source's id starts with its plugin's name, so two plugins' sources cannot collide.",
      "Prefix the source's id with the plugin's name, or update the plugin."
    ),
  },
  PLUGIN_WIDGET_SOURCE_KIND: {
    cause:
      "A plugin contributes a widget source of a kind the dashboard does not draw.",
    from: prefixed(
      "NEXTLY_WIDGET_SOURCE_KIND",
      "The dashboard draws a source by its kind, and knows only its own kinds.",
      "Give the source one of the kinds the plugin SDK lists, or update the plugin."
    ),
  },
  PLUGIN_WIDGET_SOURCE_COLLISION: {
    cause: "Two plugins contribute a widget source with the same id.",
    from: prefixed(
      "NEXTLY_WIDGET_SOURCE_COLLISION",
      "A widget finds its data by its source's id, so each id names one source.",
      "Rename one of the two sources, or remove one of the plugins."
    ),
  },
  PLUGIN_MIGRATION_NAME_DUPLICATE: {
    cause: "A plugin ships two migrations with the same name, ignoring case.",
    from: [
      {
        code: "INVALID_INPUT",
        when: error => typeof error.logContext?.clashesWith === "string",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why:
              rest[0] ??
              "Each module's name is its key in the migration ledger.",
            next:
              rest.slice(1).join(" ") ||
              "Rename one, then reseal it with `migrationChecksum`.",
          };
        },
      },
    ],
  },
  PLUGIN_MIGRATION_MODULE_EXISTS: {
    cause:
      "`nextly migrate:create --plugin` would write a migration module where one already exists, so it wrote nothing.",
    from: [
      {
        code: "CONFLICT",
        reason: "state",
        when: error => typeof error.logContext?.modulePath === "string",
        describe: error => {
          const [what, ...rest] = sentences(error.publicMessage);
          return {
            what: what ?? error.publicMessage,
            why: "An existing module is never overwritten: it may already have run on a database.",
            next:
              rest.join(" ") ||
              "Run the command again for a module with a new name.",
          };
        },
      },
    ],
  },
  NEXTLY_ROUTE_COLLISION: {
    cause: "Two plugin routes answer the same method and path.",
    from: [
      {
        code: "NEXTLY_ROUTE_COLLISION",
        describe: error => ({
          what: asSentence(detail(error)),
          why: "Both patterns match the same requests with as many fixed segments each, so nothing decides which of them answers.",
          next: "Change the path of one of the two routes, or configure only one of the two plugins in `nextly.config.ts`.",
        }),
      },
    ],
  },
  NEXTLY_ROUTE_INVALID_PATH: {
    cause: "A plugin declares a route whose path does not start with `/`.",
    from: [
      {
        code: "NEXTLY_ROUTE_INVALID_PATH",
        describe: error => ({
          what: asSentence(detail(error)),
          why: "A route's path is mounted under `/plugins/<plugin>`, so it must be absolute within that namespace.",
          next: `Start the route's path with "/", as in "/${field(error, "path")}".`,
        }),
      },
    ],
  },
  PLUGIN_ROUTE_ROOT_UNREACHABLE: {
    cause:
      "A plugin declares a root-mounted route at a path a request never reaches it on.",
    from: [
      {
        code: "NEXTLY_ROUTE_UNREACHABLE_ROOT",
        describe: error => {
          const parts = cut(detail(error), ", which cannot answer: ");
          return {
            what:
              parts === undefined
                ? asSentence(detail(error))
                : `${parts[0]}, which cannot answer.`,
            why:
              parts === undefined
                ? "Another handler answers that path before the root pass is consulted."
                : asSentence(parts[1]),
            next: 'Leave the route under the plugin\'s namespace (`mount: "plugin"`), or move it to a path whose first segment no built-in handler claims.',
          };
        },
      },
    ],
  },
  PLUGIN_ROUTE_MOUNT_INVALID: {
    cause:
      'A plugin declares a route whose `mount` is neither "plugin" nor "root".',
    from: [
      {
        code: "NEXTLY_ROUTE_INVALID_MOUNT",
        describe: error => {
          const parts = cut(detail(error), "; expected ");
          return {
            what: asSentence(parts?.[0] ?? detail(error)),
            why: `A route is registered under the mount it declares and looked up under "plugin" or "root", so it would never match.`,
            next: 'Set the route\'s `mount` to "plugin" or "root", or leave it out for "plugin".',
          };
        },
      },
    ],
  },
  PLUGIN_RESOLUTION_ERROR: {
    cause:
      "A plugin's declaration could not be resolved: a dependency, a version range, a capability, a name or a setting it declares is missing, in conflict or not valid.",
    from: [
      ...resolved("invalid-route-options", error => {
        const route = cut(detail(error), ": ");
        return {
          what:
            route === undefined
              ? asSentence(detail(error))
              : `${route[0]} declares an option that cannot apply.`,
          why: closed(route?.[1] ?? field(error, "problem")),
          next: "Correct the option named in the route's declaration in the plugin.",
        };
      }),
      ...resolved("missing-dependency", error => ({
        what: detail(error),
        why: `"${field(error, "dependency")}" is in the \`dependsOn\` of "${field(error, "plugin")}", and not in \`plugins\` in \`nextly.config.ts\`.`,
        next: `Add "${field(error, "dependency")}" to \`plugins\` in \`nextly.config.ts\`, or install a release of "${field(error, "plugin")}" that does not need it.`,
      })),
      ...resolved("dependency-cycle", error => ({
        what: detail(error),
        why: "Each plugin is set up after the plugins it depends on, so in a cycle none of them can be set up first.",
        next: "Remove one `dependsOn` or `optionalDependsOn` entry from a plugin in the cycle.",
      })),
      ...resolved("invalid-nextly-range", error => ({
        what: detail(error),
        why: "`nextly` must be a semver range, such as `^1.2.0`, so it can be checked against the installed version.",
        next: `Correct the \`nextly\` range of "${field(error, "plugin")}", or install a release of it that declares a valid one.`,
      })),
      ...resolved("core-incompatible", error => ({
        what: detail(error),
        why: `The installed \`nextly\` is outside the plugin's \`nextly\` range, ${field(error, "range")}.`,
        next: `Install a release of "${field(error, "plugin")}" that supports Nextly ${field(error, "coreVersion")}, or a version of \`nextly\` in ${field(error, "range")}.`,
      })),
      ...resolved("version-incompatible", error => ({
        what: detail(error),
        why: `The configured "${field(error, "dependency")}" is outside the range the \`dependsOn\` of "${field(error, "plugin")}" accepts.`,
        next: `Install a version of "${field(error, "dependency")}" in ${field(error, "range")}, or a release of "${field(error, "plugin")}" that accepts ${field(error, "actual")}.`,
      })),
      ...resolved("optional-version-incompatible", error => ({
        what: detail(error),
        why: `An optional dependency need not be configured, but once it is, its version must be in the plugin's \`optionalDependsOn\` range.`,
        next: `Install a version of "${field(error, "dependency")}" in ${field(error, "range")}, or a release of "${field(error, "plugin")}" that accepts ${field(error, "actual")}.`,
      })),
      ...resolved("menu-item-unowned-collection", error => ({
        ...whatThenNext(
          detail(error),
          " Name one of: ",
          "Name one of the plugin's own collections in the menu item."
        ),
        why: "A plugin's menu items link only to the collections the plugin itself contributes.",
      })),
      ...resolved("admin-permission-list-invalid", error => ({
        what: detail(error),
        why: "`requiredPermission` on a menu item or an admin page takes one permission or a list, any one of which is enough. An empty list would hide it from everyone, and anything that is not a permission slug can't be checked.",
        next: "Name at least one permission, each by its slug, or remove `requiredPermission` if every signed-in user may see it.",
      })),
      ...resolved("settings-permission-without-settings", error => ({
        what: detail(error),
        why: "`settingsPermission` guards the plugin's settings, and the plugin declares no `contributes.settings`.",
        next: "Add the settings schema under `contributes.settings`, or remove `settingsPermission`.",
      })),
      ...resolved("settings-permission-undeclared", error => ({
        what: detail(error),
        why: "`settingsPermission` must name a permission the plugin declares itself, so that a role can be given it.",
        next: `Declare "${field(error, "settingsPermission")}" among the plugin's own permissions, or set \`settingsPermission\` to one it already declares.`,
      })),
      ...resolved("limit-rule-invalid", error => ({
        what: detail(error),
        why: "A limit rule is checked when the configuration loads, so a rule that cannot be enforced stops the start rather than letting every request past.",
        next: `Correct the limit rule "${field(error, "rule")}" so that it does what the message says it must.`,
      })),
      ...resolved("plugin-name-reserved", error => ({
        ...whatThenNext(
          detail(error),
          " Choose another",
          "Choose another name for the plugin."
        ),
        why: "The site's own permissions are stored under the owner `app`, and a plugin's under its name, so a plugin named `app` could not be told apart from the site.",
      })),
      ...resolved("duplicate-admin-slug", error => ({
        ...whatThenNext(detail(error), " Rename one", "Rename one of them."),
        why: "A plugin's admin slug is made from its name, and these two names make the same one.",
      })),
      ...resolved("plugin-event-name-reserved", error => ({
        what: detail(error),
        why: "Events under that prefix are Nextly's own, so a plugin's would be taken for one of them.",
        next: "Rename the event so that it starts with the plugin's admin slug and a dot.",
      })),
      ...resolved("plugin-event-outside-namespace", error => ({
        what: detail(error),
        why: "A plugin's events are named under its admin slug, so no two plugins emit the same event.",
        next: `Rename the event "${field(error, "event")}" so that it starts with "${field(error, "expectedPrefix")}".`,
      })),
      ...resolved("plugin-challenge-id-reserved", error => ({
        what: detail(error),
        why: "A challenge is looked up by its id, so the plugin's would stand in for Nextly's own.",
        next: `Give the challenge "${field(error, "challengeId")}" another id.`,
      })),
      ...resolved("plugin-challenge-id-duplicate", error => {
        const [first, second] = names(error, "plugins");
        return {
          what: detail(error),
          why: "A challenge is looked up by its id, so each id names one challenge.",
          next:
            first === second
              ? `Declare the challenge "${field(error, "challengeId")}" once in "${first}".`
              : `Rename the challenge "${field(error, "challengeId")}" in one of the two plugins.`,
        };
      }),
      ...resolved("hook-point-reserved", error => ({
        what: detail(error),
        why: "Hook points under that prefix are Nextly's own seams, so a plugin's would be taken for one of them.",
        next: `Rename the hook point "${field(error, "hookPoint")}" so that it starts with the plugin's admin slug and a dot.`,
      })),
      ...resolved("hook-point-outside-prefix", error => ({
        what: detail(error),
        why: "A plugin's hook points are named under its admin slug, so no two plugins declare the same one.",
        next: `Rename the hook point "${field(error, "hookPoint")}" so that it starts with "${field(error, "expectedPrefix")}.".`,
      })),
      ...resolved("hook-point-collision", error => ({
        what: detail(error),
        why: "A hook point is looked up by its name, so each name is declared by one plugin.",
        next: `Rename the hook point "${field(error, "hookPoint")}" in one of the two plugins.`,
      })),
      ...resolved("hook-point-kind-mismatch", error => {
        const parts = cut(detail(error), ". ");
        return {
          what: parts === undefined ? detail(error) : `${parts[0]}.`,
          why:
            parts?.[1] ??
            "A hook point runs only as the kind its plugin declares.",
          next: `Execute "${field(error, "point")}" as a ${field(error, "declared")}, the kind its plugin declares.`,
        };
      }),
      ...resolved("admin-place-malformed", error =>
        // No place at all: the declarations themselves were not a list, so no
        // rename can help.
        field(error, "place") === "" && field(error, "declared") !== ""
          ? {
              what: detail(error),
              why: "A plugin declares its admin places as a list, one entry for each place.",
              next: `Declare \`contributes.admin.places\` in "${field(error, "plugin")}" as a list of places, each \`{ name }\`.`,
            }
          : {
              what: detail(error),
              why: "An admin place is named by its plugin's slug and a dot, so where it belongs can be read from the name.",
              next: `Rename the place in "${field(error, "plugin")}" to lower-case letters, digits and single dashes, starting with the plugin's admin slug and a dot.`,
            }
      ),
      ...resolved("admin-place-reserved-slug", error => ({
        what: detail(error),
        why: `Admin places under "${field(error, "slug")}" are Nextly's own, and every place a plugin declares starts with its slug.`,
        next: `Rename the plugin "${field(error, "plugin")}" so that its admin slug is not "${field(error, "slug")}".`,
      })),
      ...resolved("admin-place-reserved", error => ({
        what: detail(error),
        why: "Admin places under that segment are Nextly's own, so a plugin's would be taken for one of them.",
        next: `Rename the place "${field(error, "place")}" so that it starts with the plugin's admin slug and a dot.`,
      })),
      ...resolved("admin-place-outside-namespace", error => ({
        what: detail(error),
        why: "A plugin's admin places are named under its admin slug, so no plugin declares another's.",
        next: `Rename the place "${field(error, "place")}" so that it starts with "${field(error, "expectedPrefix")}".`,
      })),
      ...resolved("admin-place-collision", error => ({
        what: detail(error),
        why: "An admin place is looked up by its name, so each name is declared once.",
        next: `Declare the place "${field(error, "place")}" once.`,
      })),
      ...resolved("admin-place-unknown", error => ({
        what: detail(error),
        why: "A contribution renders at the place it names, so the place must be one of Nextly's or one an enabled plugin declares.",
        next:
          field(error, "owningPrefix") === ""
            ? `Name one of Nextly's admin places instead of "${field(error, "place")}".`
            : `Enable the plugin whose admin slug is "${field(error, "owningPrefix")}" and declare it in the \`dependsOn\` of "${field(error, "plugin")}", or correct the place's name.`,
      })),
      ...resolved("list-filter-invalid", error => ({
        what: detail(error),
        why: "A filter is offered in the entry list's toolbar, so each option needs a value the page's URL can keep, a label, and a well-formed `where`.",
        next: `Correct the filter in \`contributes.admin.filters\` of "${field(error, "plugin")}" as the line above says.`,
      })),
      ...resolved("list-filter-outside-namespace", error => ({
        what: detail(error),
        why: "A plugin's filters are named under its admin slug, so no two plugins declare the same one.",
        next: `Rename the filter "${field(error, "filter")}" so that it starts with "${field(error, "expectedPrefix")}".`,
      })),
      ...resolved("list-filter-duplicate", error => ({
        what: detail(error),
        why: "A filter is kept in the page's URL by its name, so each name is declared once.",
        next: `Declare the filter "${field(error, "filter")}" once.`,
      })),
      ...resolved("admin-contribution-invalid", error => ({
        what: detail(error),
        why: "A contribution is drawn where its place puts it, so it needs a kind that place takes, the fields that kind draws with, and rules the admin can evaluate.",
        next: `Correct the contribution in \`contributes.admin.contributions\` of "${field(error, "plugin")}" as the line above says.`,
      })),
      ...resolved("admin-contribution-outside-namespace", error => ({
        what: detail(error),
        why: "A plugin's contributions are named under its admin slug, so no two plugins declare the same one and each can be ordered against by name.",
        next: `Rename the contribution "${field(error, "contribution")}" so that it starts with "${field(error, "expectedPrefix")}".`,
      })),
      ...resolved("admin-contribution-duplicate", error => ({
        what: detail(error),
        why: "Other contributions are ordered against a contribution by its id, so each id is declared once.",
        next: `Declare the contribution "${field(error, "contribution")}" once.`,
      })),
      ...resolved("admin-contribution-kind-not-accepted", error => ({
        what: detail(error),
        why: "Each admin place draws only the kinds of contribution its page has room for.",
        next: `Move "${field(error, "contribution")}" to a place that takes a ${field(error, "kind")}, or contribute a kind "${field(error, "place")}" takes.`,
      })),
      ...resolved("contribution-order-unknown", error => ({
        what: detail(error),
        why: "A contribution is placed `before` or `after` another one of its kind at the same place, contributed or built in.",
        next: `Name a ${field(error, "kind")} at "${field(error, "place")}" that exists, or drop the reference.`,
      })),
      ...resolved("contribution-order-cycle", error => ({
        what: detail(error),
        why: "Contributions ordered before and after each other leave no order that keeps every request.",
        next: "Drop one of the `before` or `after` references between the contributions named above.",
      })),
      ...resolved("contribution-replace-unknown", error => ({
        what: detail(error),
        why: "A contribution may replace only a part the page draws itself, of its own kind, at its place.",
        next: `Replace one of the built-in parts named at "${field(error, "place")}", or drop \`replaces\`.`,
      })),
      ...resolved("contribution-replace-not-allowed", error => ({
        what: detail(error),
        why: "Some of a page's own parts stay whatever plugins add, such as the dashboard's grid of cards, which is each person's own arrangement.",
        next: `Place the contribution beside "${field(error, "replaces")}" with \`before\` or \`after\` instead of \`replaces\`.`,
      })),
      ...resolved("contribution-replace-twice", error => ({
        what: detail(error),
        why: "A built-in part can be replaced by one contribution only, or which one is drawn would depend on load order.",
        next: `Keep \`replaces: "${field(error, "replaces")}"\` on one of the contributions named above.`,
      })),
      ...resolved("principal-kind-invalid", error => {
        const parts = cut(detail(error), " cannot be used: ");
        return {
          what:
            parts === undefined ? detail(error) : `${parts[0]} cannot be used.`,
          why: closed(parts?.[1] ?? field(error, "problem")),
          next: "Correct the plugin's `contributes.principals` entry as the Why line says.",
        };
      }),
      ...resolved("principal-kind-collision", error => ({
        what: detail(error),
        why: "A kind of signed-in person is recognised by its full name, so each name is registered once.",
        next: `Rename the kind "${field(error, "principalKind")}" in one of the two plugins.`,
      })),
      ...resolved("plugin-audit-kind-outside-prefix", error => ({
        what: detail(error),
        why: "A plugin's audit kinds are named under its admin slug, so no two plugins record the same kind.",
        next: `Rename the audit kind "${field(error, "auditKind")}" so that it starts with "${field(error, "expectedPrefix")}.".`,
      })),
      ...resolved("plugin-audit-kind-invalid", error => {
        const parts = cut(detail(error), "; ");
        return {
          what: parts === undefined ? detail(error) : `${parts[0]}.`,
          why: asSentence(
            parts?.[1] ??
              "A kind may use only lowercase letters, digits, dots, underscores and dashes"
          ),
          next: "Rename the audit kind using only those characters.",
        };
      }),
      ...resolved("plugin-audit-kind-too-long", error => ({
        what: detail(error),
        why: "The audit trail stores each entry's kind in a column of that width.",
        next: `Shorten the audit kind to ${count(error, "maxLength")} characters or fewer.`,
      })),
      ...resolved("plugin-audit-kind-declared-twice", error => ({
        ...whatThenNext(
          detail(error),
          "; ",
          "Declare it once with the full list of metadata keys."
        ),
        why: "An audit kind is declared once, with every metadata key it records.",
      })),
      ...resolved("capability-not-listed", error => ({
        ...whatThenNext(
          detail(error),
          " Review the plugin, then ",
          "Review the plugin, then list it for the capability in `nextly.config.ts`."
        ),
        why: "A capability that reaches this far is granted only to the plugins the app lists for it by name.",
      })),
      ...resolved("invalid-allowed-part", error => ({
        what: `Plugin "${field(error, "plugin")}": \`${field(error, "path")}\` ${field(error, "problem")}.`,
        why: "A plugin's optional part is merged into it where `nextly.config.ts` lists the plugin, so it may hold only what can come and go with that line.",
        next: field(error, "next"),
      })),
      ...resolved("plugin-definition-unreadable", error => ({
        what: detail(error),
        why: "Each plugin's definition is read once, before anything starts, and an error thrown by the definition itself stops there.",
        next: "Correct the plugin's definition, or install a release of the plugin whose definition can be read.",
      })),
      ...resolved("plugin-code-replaced-by-setup", error => {
        const head = cut(detail(error), " That capability grants ");
        const tail =
          head === undefined
            ? undefined
            : cut(head[1], " Leave the definitions ");
        return {
          what: head?.[0] ?? detail(error),
          why:
            tail === undefined
              ? "The app's consent covers the plugin it configured, with that plugin's own code."
              : `That capability grants ${tail[0]}`,
          next:
            tail === undefined
              ? "Leave the definitions of plugins that declare the capability as configured in setup transformers."
              : `Leave the definitions ${tail[1]}`,
        };
      }),
      ...resolved("capability-added-by-setup", error => {
        const head = cut(detail(error), " That capability grants ");
        const tail = head === undefined ? undefined : cut(head[1], " Declare ");
        return {
          what: head?.[0] ?? detail(error),
          why:
            tail === undefined
              ? "The app's consent covers only a plugin that declares the capability in its own manifest."
              : `That capability grants ${tail[0]}`,
          next:
            tail === undefined
              ? "Declare the capability in the manifest of the plugin the app configures, rather than in a setup transformer."
              : `Declare ${tail[1]}`,
        };
      }),
      ...resolved("unknown-capability", error => ({
        what: detail(error),
        why: "`capabilities` accepts only the capabilities Nextly defines: `net`, `db`, `secrets` and `auth`.",
        next: `Remove "${field(error, "capability")}" from the plugin's \`capabilities\`, or correct its spelling.`,
      })),
      ...resolved("invalid-schema-version", error => {
        const parts = cut(detail(error), "; ");
        return {
          what: parts === undefined ? detail(error) : `${parts[0]}.`,
          why: asSentence(parts?.[1] ?? "It must be a positive integer"),
          next: "Set the plugin's `schemaVersion` to a positive integer, such as `1`, or install a release of the plugin that does.",
        };
      }),
      ...resolved("invalid-manifest", error => {
        const parts = cut(detail(error), `at "${field(error, "path")}": `);
        return {
          what:
            parts === undefined
              ? detail(error)
              : `${parts[0]}at "${field(error, "path")}".`,
          why: asSentence(parts?.[1] ?? field(error, "issue")),
          next: `Correct \`${field(error, "path")}\` in the plugin's definition, or install a release of the plugin whose definition is valid.`,
        };
      }),
      ...resolved("invalid-outbound-host", error => ({
        what: detail(error),
        why: "Each `capabilities.net.outbound` entry is a hostname, with an optional port, such as `api.example.com:443`; not a URL or an IP address.",
        next: `Replace "${field(error, "host")}" with the hostname alone, and its port if it needs one.`,
      })),
      {
        code: "PLUGIN_RESOLUTION_ERROR",
        reason: "invalid-outbound-timeout",
        when: error => error.logContext?.problem === "without-outbound",
        describe: error => ({
          what: detail(error),
          why: "The time limit is how long `ctx.fetch` may wait on the hosts in `capabilities.net.outbound`, so without hosts it limits nothing.",
          next: "Declare the hosts the plugin calls under `capabilities.net.outbound`, or remove `capabilities.net.timeoutSeconds`.",
        }),
      },
      ...resolved("invalid-outbound-timeout", error => {
        const parts = cut(detail(error), "; ");
        return {
          what: parts === undefined ? detail(error) : `${parts[0]}.`,
          why: asSentence(
            parts?.[1] ?? "It must be a whole number of seconds from 1 to 300"
          ),
          next: "Set `capabilities.net.timeoutSeconds` to a whole number from 1 to 300, or remove it for the 30-second default.",
        };
      }),
      ...resolved("secrets-without-settings", error => ({
        what: detail(error),
        why: "A secret path names a setting to encrypt, so without `contributes.settings` it names nothing.",
        next: "Add the settings schema under `contributes.settings`, or remove `capabilities.secrets`.",
      })),
      {
        code: "PLUGIN_RESOLUTION_ERROR",
        reason: "invalid-secret-path",
        when: error => typeof error.logContext?.path === "string",
        describe: error => ({
          what: detail(error),
          why: "Each setting is encrypted once, so each path is listed once.",
          next: `Remove the second "${field(error, "path")}" from \`capabilities.secrets\`.`,
        }),
      },
      ...resolved("invalid-secret-path", error => ({
        what: detail(error),
        why: "Each entry in `capabilities.secrets` names a setting by its dotted path in `contributes.settings`.",
        next: "Remove the empty entry from `capabilities.secrets`, or write the path of the setting it is for.",
      })),
      ...resolved("unknown-secret-path", error => ({
        what: detail(error),
        why: "A secret path the schema does not have would leave the credential it is for stored in plain text.",
        next: `Correct "${field(error, "path")}" to the path of a setting in \`contributes.settings\`, or add that setting.`,
      })),
      ...resolved("secret-path-names-group", error => ({
        ...whatThenNext(detail(error), "; ", "Name the value inside it."),
        why: "A secret is one stored value, so its path ends at a single setting.",
      })),
      ...resolved("secret-path-not-string", error => {
        const parts = cut(detail(error), "; ");
        return {
          what: parts === undefined ? detail(error) : `${parts[0]}.`,
          why: asSentence(parts?.[1] ?? "a secret is stored as a string"),
          next: `Point "${field(error, "path")}" at a text setting, or make the setting it names a string.`,
        };
      }),
      ...resolved("plugin-name-too-long-for-settings", error => ({
        what: detail(error),
        why: "Settings are stored under the plugin's name, in a column of that width.",
        next: `Use a release of the plugin whose name is ${count(error, "maxLength")} characters or fewer.`,
      })),
      ...resolved("settings-key-too-long", error => ({
        what: detail(error),
        why: "Settings are stored by key, in a column of that width.",
        next: `Shorten "${field(error, "key")}" to ${count(error, "maxLength")} characters or fewer.`,
      })),
      ...resolved("capability-provided-twice", error => ({
        what: detail(error),
        why: "Each capability has one provider, so a plugin that requires it knows which implementation it gets.",
        next: `Configure only one of ${names(error, "providers")
          .map(name => `"${name}"`)
          .join(" and ")}, or disable one of them.`,
      })),
      ...resolved("missing-capability", error => ({
        what: detail(error),
        why: `"${field(error, "capability")}" is in the \`requires\` of "${field(error, "plugin")}", and no enabled plugin lists it in \`provides\`.`,
        next: `Add and enable a plugin that provides "${field(error, "capability")}", or install a release of "${field(error, "plugin")}" that does not require it.`,
      })),
      ...resolved("capability-version-incompatible", error => ({
        what: detail(error),
        why: `The provider's version is outside the range in the \`requires\` of "${field(error, "plugin")}".`,
        next: `Install a version of "${field(error, "provider")}" in ${field(error, "range")}, or a release of "${field(error, "plugin")}" that accepts ${field(error, "providerVersion")}.`,
      })),
      ...resolved("ai-plugin-with-setup", error => {
        const named = names(error, "plugins");
        const quotedNames = named.map(name => `"${name}"`).join(" and ");
        return {
          what: detail(error),
          why: "A plugin that provides AI stays quiet while AI is turned off, and none of its start-up or request code runs then, `setup` included, so everything it adds to the site must be declared in `contributes`, which core reads and keeps.",
          next:
            named.length > 1
              ? `Move what the \`setup\` functions of ${quotedNames} add into their \`contributes\`, then remove each \`setup\`, or install releases of them that do.`
              : `Move what the \`setup\` of ${quotedNames} adds into its \`contributes\`, then remove \`setup\`, or install a release of it that does.`,
        };
      }),
    ],
  },

  NEXTLY_SCHEMA_SLUG_COLLISION: {
    cause:
      "A plugin contributes an entity whose slug the configuration or another plugin already uses.",
    from: [
      {
        code: "NEXTLY_SCHEMA_SLUG_COLLISION",
        describe: error => ({
          what: asSentence(detail(error)),
          why: `A slug names one collection, single or field group, and "${field(error, "slug")}" is claimed twice; "code" is \`nextly.config.ts\`.`,
          next: `Rename the entity in \`nextly.config.ts\`, or rename the plugin's with \`.rename()\`, for example \`plugin.rename({ "${field(error, "slug")}": "new-slug" })\`.`,
        }),
      },
    ],
  },
  NEXTLY_SCHEMA_EXTEND_TARGET_UNKNOWN: {
    cause:
      "A plugin extends an entity that neither the configuration, a plugin nor the Schema Builder declares.",
    from: [
      {
        code: "NEXTLY_SCHEMA_EXTEND_TARGET_UNKNOWN",
        describe: error => {
          const parts = cut(detail(error), " (");
          return {
            what: asSentence(parts?.[0] ?? detail(error)),
            why: `"${field(error, "target")}" is not a code-first or plugin collection, single or field group in the merged schema, and the Schema Builder has none by that slug.`,
            next: `Correct the target "${field(error, "target")}" in the plugin's \`contributes.extend\`, or create the entity it names.`,
          };
        },
      },
    ],
  },
  NEXTLY_SCHEMA_EXTEND_FIELD_DUPLICATE: {
    cause:
      "A plugin extends an entity with a field whose name the entity already has.",
    from: [
      {
        code: "NEXTLY_SCHEMA_EXTEND_FIELD_DUPLICATE",
        describe: error => ({
          what: asSentence(detail(error)),
          why: `"${field(error, "target")}" already has a field named "${field(error, "field")}", of its own or added by another plugin; names are compared without regard to case.`,
          next: `Rename the field "${field(error, "field")}" in the plugin's \`contributes.extend\`, or rename the target's own field.`,
        }),
      },
    ],
  },
  NEXTLY_SCHEMA_RELATION_TARGET_MISSING: {
    cause:
      "A relationship field in the configuration or a plugin names a collection that does not exist.",
    from: [
      {
        code: "NEXTLY_SCHEMA_RELATION_TARGET_MISSING",
        describe: error => ({
          what: asSentence(detail(error)),
          why: `No collection in \`nextly.config.ts\`, its plugins or the Schema Builder has the slug "${field(error, "target")}", and it is not \`users\` or \`media\`.`,
          next: `Set \`relationTo\` on "${field(error, "source")}.${field(error, "field")}" to an existing collection, or create the collection "${field(error, "target")}".`,
        }),
      },
    ],
  },
  NEXTLY_SCHEMA_RENAME_UNKNOWN_TARGET: {
    cause:
      "A plugin's `.rename()` names an entity the plugin does not contribute.",
    from: [
      {
        code: "NEXTLY_SCHEMA_RENAME_UNKNOWN_TARGET",
        describe: error => ({
          what: asSentence(detail(error)),
          why: "`.rename()` renames only the collections, singles and field groups the plugin itself contributes.",
          next: `Remove "${field(error, "target")}" from the \`.rename()\` map in \`nextly.config.ts\`, or correct it to a slug the plugin contributes.`,
        }),
      },
    ],
  },
  NEXTLY_SCHEMA_CROSS_PLUGIN_RELATION: {
    cause:
      "A plugin relates to another plugin's entity without declaring that plugin in `dependsOn`.",
    from: [
      {
        code: "NEXTLY_SCHEMA_CROSS_PLUGIN_RELATION",
        describe: error => ({
          what: asSentence(detail(error)),
          why: `A plugin can relate to another plugin's entity only when it depends on that plugin, so "${field(error, "targetPlugin")}" is sure to be configured and set up first.`,
          next: `Add "${field(error, "targetPlugin")}" to the \`dependsOn\` of "${field(error, "sourcePlugin")}", with the range of its versions that it supports.`,
        }),
      },
    ],
  },
  BUILDER_SLUG_COLLISION: {
    cause:
      "An entity in `ui-schema.json` has the slug of a collection in `nextly.config.ts`.",
    retired: {
      why: "`nextly migrate:check` now warns about such an entity, naming its kind, as `nextly migrate:create` does: the code-first definition of that kind wins.",
    },
  },
  BUILDER_RELATION_TARGET_UNKNOWN: {
    cause:
      "A relationship field in `ui-schema.json` names a collection that neither file declares.",
    from: [
      {
        code: "VALIDATION_ERROR",
        issue: RELATION_TARGET_MISSING_ISSUE,
        describe: error => {
          const listed = issueMessages(error, RELATION_TARGET_MISSING_ISSUE);
          const file = field(error, "definitionFile", "ui-schema.json");
          return {
            what:
              listed.length === 1
                ? `A field in \`${file}\` relates to a collection that does not exist.`
                : `${listed.length} fields in \`${file}\` relate to collections that do not exist.`,
            why: listed.join("\n"),
            next: `Point each field listed at a collection in \`nextly.config.ts\` or \`${file}\`, or create the collection it names, then run the command again.`,
          };
        },
      },
    ],
  },
  BUILDER_DEFINITION_MISSING: {
    cause:
      "The newest migration snapshot records a Schema Builder entity that neither `nextly.config.ts` nor `ui-schema.json` declares.",
    from: [
      {
        code: "VALIDATION_ERROR",
        issue: BUILDER_DEFINITION_MISSING_ISSUE,
        describe: error => {
          const lost = issueMessages(error, BUILDER_DEFINITION_MISSING_ISSUE);
          const file = field(error, "definitionFile", "ui-schema.json");
          return {
            what:
              lost.length === 1
                ? `The newest migration snapshot records a Builder ${lost[0]} that neither \`nextly.config.ts\` nor \`${file}\` declares.`
                : `The newest migration snapshot records ${lost.length} Builder entities that neither \`nextly.config.ts\` nor \`${file}\` declares: ${lost.join(", ")}.`,
            why: `\`${file}\` is part of the code: \`migrate:create\` reads the Builder's entities from it. Without them, a migration written now would drop each one's table and its content.`,
            next: `Restore \`${file}\` from version control and commit it with your migrations. To remove an entity, delete it in the Schema Builder, which writes the migration that drops it. Then run the command again.`,
          };
        },
      },
    ],
  },

  NEXTLY_PERMISSION_COLLISION: {
    cause:
      "A plugin's custom permission repeats another, targets a resource Nextly reserves, or repeats one Nextly creates itself.",
    from: [
      {
        code: "NEXTLY_PERMISSION_COLLISION",
        reason: "duplicate-permission",
        describe: error => ({
          what: `The custom permission "${field(error, "action")}-${field(error, "resource")}" is declared twice, by ${ownersOf(error)}.`,
          why: "A permission is one action on one resource, compared without regard to case, and the database holds one row for it.",
          next: "Remove one of the two declarations, or give one of them another action or resource.",
        }),
      },
      {
        code: "NEXTLY_PERMISSION_COLLISION",
        reason: "system-resource-reserved",
        describe: error => ({
          what: `The custom permission "${field(error, "action")}-${field(error, "resource")}", declared by ${ownersOf(error)}, is on a resource Nextly reserves.`,
          why: `"${field(error, "resource")}" is one of Nextly's own resources, whose permissions it seeds itself.`,
          next: "Declare the permission on a resource of the plugin's own.",
        }),
      },
      {
        code: "NEXTLY_PERMISSION_COLLISION",
        reason: "crud-permission-reserved",
        describe: error => ({
          what: `The custom permission "${field(error, "action")}-${field(error, "resource")}", declared by ${ownersOf(error)}, repeats one Nextly creates.`,
          why: `Nextly creates "${field(error, "action")}" on "${field(error, "resource")}" itself, for the collection or single with that slug.`,
          next: "Remove the declaration, since the permission already exists, or name another action for what it guards.",
        }),
      },
    ],
  },

  NEXTLY_PLUGIN_REMOVED_WIDGET_CHANNEL: {
    cause:
      "A plugin declares widgets or widget data sources through a key Nextly no longer reads.",
    from: [
      {
        code: "NEXTLY_PLUGIN_REMOVED_WIDGET_CHANNEL",
        describe: error => ({
          what: `Plugin "${field(error, "plugin")}" declares \`${field(error, "key")}\`, which Nextly no longer reads.`,
          why: "A plugin adds dashboard widgets one way: each declared with `defineWidget()` under `contributes.dashboard.widgets`, whose `load` reads its data as the person asking.",
          next: "Declare each widget with `defineWidget()` under `contributes.dashboard.widgets`, read its data in that widget's `load`, and remove the key. If the plugin is not yours, update it to a release that declares its widgets that way.",
        }),
      },
    ],
  },
  PLUGIN_ADMIN_WIDGET_NOT_JSON: {
    cause:
      "A plugin's admin widget holds a value that cannot be sent to the browser as JSON.",
    from: [
      {
        code: "NEXTLY_PLUGIN_ADMIN_WIDGET_INVALID",
        when: error => Array.isArray(error.logContext?.keys),
        describe: error =>
          notJson(error, "the widget in `contributes.admin.widgets`"),
      },
    ],
  },
  PLUGIN_ADMIN_WIDGET_UNDRAWABLE: {
    cause:
      "A plugin's admin widget describes neither a component nor an archetype the admin can draw.",
    from: [
      {
        code: "NEXTLY_PLUGIN_ADMIN_WIDGET_INVALID",
        describe: error => {
          // "Plugin … that <reason>. A widget is drawn one of two ways …: ship a … whichever way
          // you choose. The type states this too, …": what, then why, with the how in between.
          const message = detail(error);
          const head = cut(message, ". A widget is drawn");
          const how =
            head === undefined ? undefined : cut(head[1], ": ship a ");
          const rest =
            how === undefined ? undefined : cut(how[1], " The type states");
          if (head === undefined || how === undefined || rest === undefined) {
            return {
              what: message,
              why: "A widget must ship a `component`, or declare an `archetype` other than `custom` with the `query` the host draws it from.",
              next: "Give the widget a `component`, or an `archetype` and its `query`, and an `id` of real text.",
            };
          }
          return {
            what: `${head[0]}.`,
            why: `A widget is drawn${how[0]}. The type states${rest[1]}`,
            next: `Ship a ${rest[0]}`,
          };
        },
      },
    ],
  },
  PLUGIN_CLIENT_CONFIG_NOT_JSON: {
    cause:
      "A plugin's `admin.clientConfig` holds a value that cannot be sent to the browser as JSON.",
    from: [
      {
        code: "NEXTLY_PLUGIN_CLIENT_CONFIG_INVALID",
        describe: error => notJson(error, "`contributes.admin.clientConfig`"),
      },
    ],
  },
  PLUGIN_DOCUMENT_VIEW_COLLISION: {
    cause: "Two plugin document views answer the same address.",
    from: [
      {
        code: "NEXTLY_PLUGIN_DOCUMENT_VIEW_INVALID",
        when: error => typeof error.logContext?.other === "string",
        describe: error => {
          const parts = cut(
            detail(error),
            ". One address can draw one screen: "
          );
          return {
            what: asSentence(parts?.[0] ?? detail(error)),
            why: "One address can draw one screen.",
            next: asSentence(parts?.[1] ?? "Rename one of the two paths"),
          };
        },
      },
    ],
  },
  PLUGIN_DOCUMENT_VIEW_FIELD_TYPE_UNOWNED: {
    cause:
      "A plugin scopes a document view to a field type the plugin does not contribute.",
    from: [
      {
        code: "NEXTLY_PLUGIN_DOCUMENT_VIEW_INVALID",
        when: error =>
          detail(error).includes(
            "a field type this plugin does not contribute"
          ),
        describe: error => {
          const parts = cut(detail(error), ". A view can be scoped");
          return {
            what: asSentence(parts?.[0] ?? detail(error)),
            why: asSentence(
              `A view can be scoped${parts?.[1] ?? " only to one of its own field types"}`
            ),
            next: "Scope the view to a field type the plugin contributes, or to a collection by its slug.",
          };
        },
      },
    ],
  },
  PLUGIN_DOCUMENT_VIEW_INVALID: {
    cause:
      "A plugin declares a document view with no component, a label that is not text, or a path the admin cannot route.",
    from: [
      {
        code: "NEXTLY_PLUGIN_DOCUMENT_VIEW_INVALID",
        describe: error => ({
          what: asSentence(detail(error)),
          why: "A document view needs a component to draw, a label of text if it has one, and a path of one address segment, of lowercase letters, digits and single dashes, that the document does not already use.",
          next: "Correct the view the message names in the plugin's `contributes.admin`.",
        }),
      },
    ],
  },
  PLUGIN_DOCUMENT_SURFACE_COLLISION: {
    cause: "Two plugins override the same document action on one collection.",
    from: [
      {
        code: "NEXTLY_PLUGIN_DOCUMENT_SURFACE_INVALID",
        when: error => typeof error.logContext?.other === "string",
        describe: error => {
          const parts = cut(
            detail(error),
            ". One action can be drawn one way: "
          );
          return {
            what: asSentence(parts?.[0] ?? detail(error)),
            why: "One action can be drawn one way.",
            next: asSentence(parts?.[1] ?? "Drop one of the two overrides"),
          };
        },
      },
    ],
  },
  PLUGIN_DOCUMENT_SURFACE_INVALID: {
    cause:
      "A plugin overrides a document action it may not override, or declares a document action override or panel section with nothing to draw.",
    from: [
      {
        code: "NEXTLY_PLUGIN_DOCUMENT_SURFACE_INVALID",
        describe: error => ({
          what: asSentence(detail(error)),
          why: "A plugin may hide or replace only the delete and unpublish actions; a replacement needs a component to open and a label of text if it has one, and a panel section needs a title and a component.",
          next: "Correct the override or section the message names in the plugin's `contributes.admin.views`.",
        }),
      },
    ],
  },
  BLOCK_SCHEMA_DERIVATION_FAILED: {
    cause:
      "The block document schema could not be derived, because something in the process extended `Object.prototype`.",
    from: [
      {
        code: "SCHEMA_DERIVATION_FAILED",
        describe: error => ({
          what: error.publicMessage,
          why:
            field(error, "cause") ||
            "The emitted schema lost the block node's fields.",
          next: "Find the code that adds properties to `Object.prototype`, often a dependency, and remove it; `--verbose` shows where the schema was derived.",
        }),
      },
    ],
  },
});
