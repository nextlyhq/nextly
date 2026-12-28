/**
 * Comparing a plugin package's declaration with the plugin's own definition.
 *
 * The same facts live in both: the declaration so they can be read before any
 * code runs, the definition because it is what a site enforces at start. Two
 * copies drift, so they are compared, in the plugin's own tests through
 * `checkPluginPackageDeclaration`, and each difference is named.
 *
 * Only what the definition can say is compared. The databases, companion
 * packages, env vars, files, the content a plugin reads and writes, its
 * public addresses and the steps before removing it have no counterpart in a
 * definition, so the declaration is the only place they are said.
 *
 * @module plugins/declaration/compare
 */
import { isContentTypeScope } from "../content-type-scope";
import { pluginCollectionSlugs } from "../plugin-admin-meta";
import type { PluginDefinition } from "../plugin-context";
import { manifestSummary } from "../plugin-introspection";
import { resolvedPagePlace } from "../plugin-landing";
import { pluginAdminSlug } from "../plugin-slug";
import { hostMatches, outboundEntry } from "../runtime/address-rules";
import { DEFAULT_TIMEOUT_SECONDS } from "../runtime/outbound-timeout";

import type {
  PluginContentTarget,
  PluginPackageAdmin,
  PluginPackageDeclaration,
} from "./format";

/** @experimental Which part of a declaration disagrees with the definition. */
export type PluginDeclarationDifferenceKind =
  | "core"
  | "requires"
  | "works-with"
  | "provides"
  | "tables"
  | "collections"
  | "singles"
  | "extends"
  | "access"
  | "steps"
  | "commands"
  | "agent-tools"
  | "sends-email"
  | "admin-pages"
  | "main-page"
  | "settings-page"
  | "setup-page"
  | "icon"
  | "tint";

/**
 * @experimental Which way the plugin's code differs from its declaration:
 * `more` where the definition reaches or does something the declaration does
 * not say (a host, a table, a step), `less` where the declaration says
 * something the definition does not reach or do, and `other` where the two
 * say different things neither of which holds the other (a range, a reason,
 * a page's place).
 */
export type PluginDeclarationDifferenceDirection = "more" | "less" | "other";

/** @experimental One way a declaration and a definition disagree, in plain words. */
export interface PluginDeclarationDifference {
  kind: PluginDeclarationDifferenceKind;
  direction: PluginDeclarationDifferenceDirection;
  message: string;
}

/**
 * The commands and agent tools a definition registers. A definition cannot
 * register either yet, so both are empty, and a declaration that names one
 * disagrees with its plugin until the plugin can register it. Kept as the one
 * place the comparison reads them, for the definition's operations to fill.
 */
function registeredOperations(_definition: PluginDefinition): {
  commands: string[];
  agentTools: string[];
} {
  return { commands: [], agentTools: [] };
}

/** `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
function quotedList(values: readonly string[]): string {
  const quoted = values.map(value => `"${value}"`);
  if (quoted.length <= 1) return quoted.join("");
  return `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
}

/**
 * The differences between two lists of names: each name only the definition
 * has, then each only the declaration has, in the words `noun` gives them.
 */
function compareNames(
  kind: PluginDeclarationDifferenceKind,
  noun: string,
  declared: readonly string[],
  defined: readonly string[]
): PluginDeclarationDifference[] {
  const inDeclaration = new Set(declared);
  const inDefinition = new Set(defined);
  const missing = [...inDefinition].filter(name => !inDeclaration.has(name));
  const extra = [...inDeclaration].filter(name => !inDefinition.has(name));
  const differences: PluginDeclarationDifference[] = [];
  if (missing.length > 0) {
    differences.push({
      kind,
      direction: "more",
      message: `The plugin's definition has the ${noun} ${quotedList(missing)}, which the declaration does not list.`,
    });
  }
  if (extra.length > 0) {
    differences.push({
      kind,
      direction: "less",
      message: `The declaration lists the ${noun} ${quotedList(extra)}, which the plugin's definition does not have.`,
    });
  }
  return differences;
}

/**
 * A version range as a definition holds it, trimmed, or nothing when it is
 * not text. A plugin written in JavaScript is not held to its types, so a
 * range it left out or gave as something else is named as a difference
 * rather than thrown on.
 */
function rangeText(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

/** A range as a sentence quotes it, or what stands for one that is missing. */
function quotedRange(value: unknown): string {
  const range = rangeText(value);
  return range === undefined ? "no range" : `"${range}"`;
}

/**
 * The differences between two maps of plugin name to version range: names
 * only one side has, and names whose ranges differ.
 */
function compareRanges(
  kind: PluginDeclarationDifferenceKind,
  noun: string,
  declaredUnder: string,
  definedUnder: string,
  declared: Readonly<Record<string, string>>,
  defined: Readonly<Record<string, unknown>>
): PluginDeclarationDifference[] {
  const differences = compareNames(
    kind,
    noun,
    Object.keys(declared),
    Object.keys(defined)
  );
  for (const [name, range] of Object.entries(defined)) {
    const said = declared[name];
    if (said !== undefined && said.trim() !== rangeText(range)) {
      differences.push({
        kind,
        direction: "other",
        message: `The declaration's ${declaredUnder} gives "${name}" the range "${said}", and the definition's ${definedUnder} gives it ${quotedRange(range)}.`,
      });
    }
  }
  return differences;
}

/** One content target as a name both sides spell the same way. */
function targetName(target: PluginContentTarget): string {
  if (typeof target === "string") return target;
  const kinds = [...new Set(target.every)].sort().join(" and ");
  const except = [...new Set(target.except ?? [])].sort();
  return except.length === 0
    ? `every ${kinds}`
    : `every ${kinds} except ${except.join(", ")}`;
}

/** The content types a definition's `contributes.extend` names, as target names. */
function extendedTargets(definition: PluginDefinition): string[] {
  const names: string[] = [];
  for (const extension of definition.contributes?.extend ?? []) {
    const { target } = extension;
    if (typeof target === "string") names.push(target);
    else if (Array.isArray(target)) names.push(...target);
    else if (isContentTypeScope(target)) {
      names.push(
        targetName({
          every: [...target.every],
          except: target.except && [...target.except],
        })
      );
    }
  }
  return [...new Set(names)];
}

/** Whether the definition and the declaration agree on one yes-or-no access. */
function compareFlag(
  declared: boolean,
  defined: boolean,
  what: string,
  where: string
): PluginDeclarationDifference[] {
  if (declared === defined) return [];
  return [
    {
      kind: "access",
      direction: defined ? "more" : "less",
      message: defined
        ? `The plugin's definition ${what} (${where}), and the declaration's access does not say so.`
        : `The declaration's access says the plugin ${what}, and its definition does not (${where}).`,
    },
  ];
}

/**
 * Whether the definition and the declaration give outbound requests the same
 * time limit, each read as the default when it says none. A raised limit is
 * reach, as a host is, so a definition that raises it without the
 * declaration saying so is named the way a host only it calls is.
 *
 * A definition with no `capabilities.net` has no outbound requests to limit,
 * so it is not described as giving them the default: a declaration naming a
 * limit is told the definition has no outbound access instead.
 */
function compareTimeout(
  declared: number | undefined,
  defined: number | undefined,
  definitionHasNet: boolean
): PluginDeclarationDifference[] {
  if (!definitionHasNet) {
    if (declared === undefined) return [];
    return [
      {
        kind: "access",
        direction: "less",
        message: `The declaration's access gives each outbound request ${declared} seconds, and the plugin's definition has no outbound access (capabilities.net).`,
      },
    ];
  }
  const said = declared ?? DEFAULT_TIMEOUT_SECONDS;
  const given = defined ?? DEFAULT_TIMEOUT_SECONDS;
  if (said === given) return [];
  return [
    {
      kind: "access",
      // A longer limit holds a request open longer: more reach.
      direction: given > said ? "more" : "less",
      message: `The plugin's definition gives each outbound request ${given} seconds (capabilities.net.timeoutSeconds), and the declaration's access gives it ${said}.`,
    },
  ];
}

/**
 * Whether the outbound entry `wide` allows everything `narrow` does: the same
 * port, and a host `wide`'s pattern matches as the runtime matches a request's
 * host (`hostMatches`), so a wildcard covers a host or a narrower wildcard
 * under it, and an exact host covers only itself.
 */
function outboundCovers(wide: string, narrow: string): boolean {
  const outer = outboundEntry(wide);
  const inner = outboundEntry(narrow);
  return outer.port === inner.port && hostMatches(inner.pattern, outer.pattern);
}

/**
 * The differences in the hosts the plugin may call, judged by what each entry
 * allows: a host the definition calls that no declared entry allows is more;
 * one a declared entry allows without naming it (a host under a declared
 * wildcard) is less; a declared entry that allows nothing the definition
 * calls is less.
 */
function compareOutbound(
  declared: readonly string[],
  defined: readonly string[]
): PluginDeclarationDifference[] {
  const listed = new Set(declared);
  const unlisted = defined.filter(entry => !listed.has(entry));
  const allowed = unlisted.filter(entry =>
    declared.some(pattern => outboundCovers(pattern, entry))
  );
  const beyond = unlisted.filter(entry => !allowed.includes(entry));
  const unused = declared.filter(
    pattern =>
      !defined.includes(pattern) &&
      !defined.some(entry => outboundCovers(pattern, entry))
  );
  const differences: PluginDeclarationDifference[] = [];
  if (beyond.length > 0) {
    differences.push({
      kind: "access",
      direction: "more",
      message: `The plugin's definition has the outbound host ${quotedList(beyond)}, which the declaration does not list.`,
    });
  }
  if (allowed.length > 0) {
    differences.push({
      kind: "access",
      direction: "less",
      message: `The plugin's definition has the outbound host ${quotedList(allowed)}, which the declaration allows without naming it.`,
    });
  }
  if (unused.length > 0) {
    differences.push({
      kind: "access",
      direction: "less",
      message: `The declaration lists the outbound host ${quotedList(unused)}, which the plugin's definition does not have.`,
    });
  }
  return differences;
}

/** The differences in what the plugin may access, in the words of `capabilities`. */
function compareAccess(
  declaration: PluginPackageDeclaration,
  definition: PluginDefinition
): PluginDeclarationDifference[] {
  // The same reading of a definition's reach that `nextly plugins info`
  // shows, so the comparison and the summary cannot disagree.
  const reach = manifestSummary(definition);
  const access = declaration.access ?? {};
  return [
    ...compareOutbound(access.outbound ?? [], reach.outbound),
    ...compareTimeout(
      access.timeoutSeconds,
      reach.timeoutSeconds,
      definition.capabilities?.net != null
    ),
    ...compareNames(
      "access",
      "secret setting",
      access.secrets ?? [],
      reach.secrets
    ),
    ...compareFlag(
      access.rawSql === true,
      reach.rawSql,
      "runs raw SQL",
      "capabilities.db.rawSql"
    ),
    ...compareFlag(
      access.login === true,
      reach.completesLogins,
      "decides who is signed in",
      "capabilities.auth.login or a determineUser auth hook"
    ),
    ...compareFlag(
      access.aiAppPasses === true,
      reach.issuesAiAppPasses,
      "lets AI apps act for the people who connect them",
      "capabilities.auth.aiAppPasses"
    ),
    ...compareSuperAdminEmails(
      access.superAdminEmails ?? [],
      definition.contributes?.superAdminEmails ?? []
    ),
  ];
}

/**
 * The emails to the site's owners each side names, by event, and for an
 * event both name, whether they give it the same words: what the person
 * adding the plugin was shown is what its code may send.
 */
function compareSuperAdminEmails(
  declared: ReadonlyArray<{ event: string; label: string; why: string }>,
  defined: ReadonlyArray<{ event: unknown; label?: unknown; why?: unknown }>
): PluginDeclarationDifference[] {
  const differences = compareNames(
    "access",
    "email to the site's owners",
    declared.map(email => email.event),
    defined.flatMap(email =>
      typeof email.event === "string" ? [email.event] : []
    )
  );
  for (const email of declared) {
    const match = defined.find(other => other.event === email.event);
    if (match === undefined) continue;
    const words = (value: unknown) =>
      typeof value === "string" ? value.trim() : undefined;
    if (
      words(match.label) !== email.label.trim() ||
      words(match.why) !== email.why.trim()
    ) {
      differences.push({
        kind: "access",
        direction: "other",
        message: `The declaration describes the email to the site's owners "${email.event}" in other words than the plugin's definition does (contributes.superAdminEmails).`,
      });
    }
  }
  return differences;
}

/** The differences in whether the plugin has install and uninstall steps. */
function compareSteps(
  declaration: PluginPackageDeclaration,
  definition: PluginDefinition
): PluginDeclarationDifference[] {
  const differences: PluginDeclarationDifference[] = [];
  const steps = [
    [
      "install",
      "onInstall",
      declaration.steps?.install === true,
      definition.onInstall,
    ],
    [
      "uninstall",
      "onUninstall",
      declaration.steps?.uninstall === true,
      definition.onUninstall,
    ],
  ] as const;
  for (const [step, hook, declared, defined] of steps) {
    const has = typeof defined === "function";
    if (declared === has) continue;
    differences.push({
      kind: "steps",
      direction: has ? "more" : "less",
      message: has
        ? `The plugin's definition has an ${step} step (${hook}), and the declaration's steps.${step} does not say so.`
        : `The declaration's steps.${step} says the plugin has an ${step} step, and its definition has no ${hook}.`,
    });
  }
  return differences;
}

/**
 * Whether both sides say the plugin sends email, and in the same words. A
 * definition written in JavaScript is not held to its types, so a reason that
 * is not text reads as none.
 */
function compareSendsEmail(
  declaration: PluginPackageDeclaration,
  definition: PluginDefinition
): PluginDeclarationDifference[] {
  const declared = declaration.sendsEmail?.reason.trim();
  const reason: unknown = definition.sendsEmail?.reason;
  const defined = typeof reason === "string" ? reason.trim() : undefined;
  if (declared === defined) return [];
  if (declared === undefined) {
    return [
      {
        kind: "sends-email",
        direction: "more",
        message: `The plugin's definition says it sends email ("${defined}"), and the declaration does not say so.`,
      },
    ];
  }
  if (defined === undefined) {
    return [
      {
        kind: "sends-email",
        direction: "less",
        message:
          "The declaration says the plugin sends email, and its definition does not say so.",
      },
    ];
  }
  return [
    {
      kind: "sends-email",
      direction: "other",
      message: `The declaration says the plugin sends email because "${declared}", and its definition says "${defined}".`,
    },
  ];
}

/** A page's path as both sides compare it: without the slashes it may start with. */
function pagePath(path: string): string {
  return path.replace(/^\/+/, "");
}

/** Where a page appears, in the words a difference names it by. */
function placeWords(place: string | undefined): string {
  return place === undefined ? "no place" : `"${place}"`;
}

/**
 * The differences in the admin pages the plugin adds and where each appears:
 * a page only one side has, and a page the two put in different places. The
 * definition's place is read as the admin draws it (`resolvedPagePlace`),
 * with no site override, so a page that names no place matches a declared
 * page that names none.
 */
function compareAdminPages(
  declared: PluginPackageAdmin,
  definition: PluginDefinition
): PluginDeclarationDifference[] {
  const pages = definition.contributes?.admin?.pages ?? [];
  const defined = new Map<string, string | undefined>();
  for (const page of pages) {
    const resolved = resolvedPagePlace(definition, page, undefined);
    defined.set(
      pagePath(page.path),
      resolved.named ? resolved.place : undefined
    );
  }
  const declaredPages = declared.pages ?? [];
  const differences = compareNames(
    "admin-pages",
    "admin page",
    declaredPages.map(page => page.path),
    [...defined.keys()]
  );
  for (const page of declaredPages) {
    if (!defined.has(page.path)) continue;
    const place = defined.get(page.path);
    if (page.place === place) continue;
    differences.push({
      kind: "admin-pages",
      direction: "other",
      message: `The declaration puts the admin page "${page.path}" in ${placeWords(page.place)}, and the plugin's definition puts it in ${placeWords(place)}.`,
    });
  }
  return differences;
}

/**
 * One of the plugin's own pages or collections as both sides name it: the
 * declaration by a page's path or `{ collection }`, the definition by the
 * admin address its `landing` or `settingsPage` gives (a query or hash
 * dropped). An address naming neither is kept as written, so a difference
 * quotes it.
 */
function destinationWords(
  value: string | { collection: string } | undefined
): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string"
    ? `the page "${value}"`
    : `the collection "${value.collection}"`;
}

/** A definition's admin address as `destinationWords` names it. */
function definedDestination(
  definition: PluginDefinition,
  href: unknown
): string | undefined {
  if (href === undefined) return undefined;
  // A definition written in JavaScript is not held to its types: a value
  // that is not text is named by its kind.
  if (typeof href !== "string") return `a ${typeof href}`;
  const [path = ""] = href.split(/[?#]/, 1);
  const pagesBase = `/admin/plugins/${pluginAdminSlug(definition.name)}/`;
  if (path.startsWith(pagesBase)) {
    return destinationWords(pagePath(path.slice(pagesBase.length)));
  }
  const collectionsBase = "/admin/collections/";
  if (path.startsWith(collectionsBase)) {
    const [slug = ""] = path.slice(collectionsBase.length).split("/", 1);
    return destinationWords({ collection: slug });
  }
  return `"${href}"`;
}

/**
 * Whether the two sides mark the same page (or collection) for one role:
 * `declaredKey` in the declaration's `admin`, `definedKey` in the definition.
 */
function compareMark(
  kind: PluginDeclarationDifferenceKind,
  what: string,
  declaredKey: string,
  definedKey: string,
  declared: string | undefined,
  defined: string | undefined
): PluginDeclarationDifference[] {
  if (declared === defined) return [];
  return [
    {
      kind,
      direction: "other",
      message: `For the plugin's ${what}, the declaration's admin.${declaredKey} names ${declared ?? "nothing"}, and its definition's ${definedKey} names ${defined ?? "nothing"}.`,
    },
  ];
}

/**
 * Whether the two sides give the same value for one of the plugin's looks,
 * its icon or its tint. A definition written in JavaScript is not held to its
 * types, so a value that is not text reads as none.
 */
function compareLook(
  kind: "icon" | "tint",
  declared: string | undefined,
  definedValue: unknown
): PluginDeclarationDifference[] {
  const defined = typeof definedValue === "string" ? definedValue : undefined;
  if (declared === defined) return [];
  const words = (value: string | undefined) =>
    value === undefined ? "none" : `"${value}"`;
  return [
    {
      kind,
      direction: "other",
      message: `The declaration's admin.${kind} is ${words(declared)}, and the plugin's definition's admin.appearance.${kind} is ${words(defined)}.`,
    },
  ];
}

/**
 * The differences in where the plugin shows in the admin: its pages and
 * their places, its main, settings and setup pages, its icon and its tint.
 */
function compareAdmin(
  declaration: PluginPackageDeclaration,
  definition: PluginDefinition
): PluginDeclarationDifference[] {
  const declared = declaration.admin ?? {};
  const admin = definition.admin;
  return [
    ...compareAdminPages(declared, definition),
    ...compareMark(
      "main-page",
      "main page",
      "main",
      "admin.landing",
      destinationWords(declared.main),
      definedDestination(definition, admin?.landing)
    ),
    ...compareMark(
      "settings-page",
      "settings page",
      "settings",
      "admin.settingsPage",
      destinationWords(declared.settings),
      definedDestination(definition, admin?.settingsPage)
    ),
    ...compareMark(
      "setup-page",
      "setup page",
      "setup",
      "admin.setup.page",
      destinationWords(declared.setup),
      definedDestination(definition, admin?.setup?.page)
    ),
    ...compareLook("icon", declared.icon, admin?.appearance?.icon),
    ...compareLook("tint", declared.tint, admin?.appearance?.tint),
  ];
}

/**
 * @experimental Every way `declaration` disagrees with `definition`, the
 * plugin's own definition: its Nextly range, the plugins it requires or works
 * with, the capabilities it provides, what it may access, its tables,
 * collections and Singles, the content types it extends, its install and
 * uninstall steps, the commands and agent tools it registers, whether it
 * sends email, and where it shows in the admin (its pages and their places,
 * its main, settings and setup pages, its icon and its tint). Empty when they
 * agree.
 *
 * Names are compared as the plugin declares them, before a site renames
 * anything.
 */
export function comparePluginPackageDeclaration(
  declaration: PluginPackageDeclaration,
  definition: PluginDefinition
): PluginDeclarationDifference[] {
  const differences: PluginDeclarationDifference[] = [];

  if (declaration.core.trim() !== rangeText(definition.nextly)) {
    differences.push({
      kind: "core",
      direction: "other",
      message: `The declaration says the plugin works with Nextly "${declaration.core}", and its definition says ${quotedRange(definition.nextly)}.`,
    });
  }

  differences.push(
    ...compareRanges(
      "requires",
      "required plugin",
      "plugins.requires",
      "dependsOn",
      declaration.plugins?.requires ?? {},
      definition.dependsOn ?? {}
    ),
    ...compareRanges(
      "works-with",
      "plugin it works with",
      "plugins.worksWith",
      "optionalDependsOn",
      declaration.plugins?.worksWith ?? {},
      definition.optionalDependsOn ?? {}
    ),
    // The capabilities the plugin provides (core's "ai", "page-metadata"),
    // which core finds the providing plugin by. A declaration that leaves
    // `provides` out is read as providing nothing, so a plugin's own test
    // holds the two lists to each other; the install is what lets an older
    // manifest without the field through.
    ...compareNames(
      "provides",
      "capability it provides",
      declaration.provides ?? [],
      definition.provides ?? []
    ),
    ...compareAccess(declaration, definition),
    ...compareNames(
      "tables",
      "table",
      declaration.tables ?? [],
      (definition.contributes?.schema?.tables ?? []).map(table => table.name)
    ),
    ...compareNames(
      "collections",
      "collection",
      declaration.collections ?? [],
      pluginCollectionSlugs(definition)
    ),
    ...compareNames(
      "singles",
      "Single",
      declaration.singles ?? [],
      (definition.contributes?.singles ?? []).map(single => single.slug)
    ),
    ...compareNames(
      "extends",
      "extended content type",
      (declaration.extends ?? []).map(targetName),
      extendedTargets(definition)
    ),
    ...compareSteps(declaration, definition)
  );

  const operations = registeredOperations(definition);
  differences.push(
    ...compareNames(
      "commands",
      "command",
      declaration.commands ?? [],
      operations.commands
    ),
    ...compareNames(
      "agent-tools",
      "agent tool",
      declaration.agentTools ?? [],
      operations.agentTools
    ),
    ...compareSendsEmail(declaration, definition),
    ...compareAdmin(declaration, definition)
  );

  return differences;
}
