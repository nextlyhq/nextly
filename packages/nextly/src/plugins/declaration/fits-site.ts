/**
 * Whether a plugin package fits a site, read from its declaration alone: no
 * code of the plugin's runs and nothing is fetched, so the answer is the same
 * offline. `nextly plugins search` asks it of each catalogue plugin, and
 * `nextly plugins add` asks it of the package it is about to add.
 *
 * @module plugins/declaration/fits-site
 */
import { satisfiesRange } from "../semver-range";

import type { PluginDatabaseKind, PluginPackageDeclaration } from "./format";
import type { PluginPackageDeclarationReading } from "./read";

/**
 * @experimental What a site is, as far as a plugin's fit goes: its Nextly
 * version, its database (undefined where the environment names none, and
 * then not checked), and each plugin its configuration registers, by package
 * name, with its version.
 */
export interface PluginSiteFacts {
  readonly nextlyVersion: string;
  readonly database: PluginDatabaseKind | undefined;
  readonly plugins: Readonly<Record<string, string>>;
}

/** @experimental Why a plugin does not fit a site. */
export type PluginSiteFitReasonKind =
  | "no-declaration"
  | "newer-format"
  | "unreadable"
  | "core"
  | "database"
  | "requires-missing"
  | "requires-version"
  | "works-with-version"
  | "conflicts";

/** @experimental One reason a plugin does not fit, in a sentence a person reads. */
export interface PluginSiteFitReason {
  readonly kind: PluginSiteFitReasonKind;
  readonly message: string;
}

/** @experimental Whether a plugin fits a site, with every reason it does not. */
export type PluginSiteFit =
  | { readonly fits: true }
  | {
      readonly fits: false;
      readonly reasons: readonly PluginSiteFitReason[];
    };

/** Each database by the name people know it by. */
const DATABASE_NAMES: Readonly<Record<PluginDatabaseKind, string>> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  sqlite: "SQLite",
};

/** `"a"`, `"a or b"`, `"a, b or c"`. */
function eitherOf(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
}

/** Whether the site's Nextly is in the declaration's range. */
function coreReasons(
  declaration: PluginPackageDeclaration,
  site: PluginSiteFacts
): PluginSiteFitReason[] {
  if (satisfiesRange(site.nextlyVersion, declaration.core)) return [];
  return [
    {
      kind: "core",
      message: `It needs Nextly ${declaration.core}, and this site has ${site.nextlyVersion}.`,
    },
  ];
}

/** Whether the declaration lists the site's database, where the site's is known. */
function databaseReasons(
  declaration: PluginPackageDeclaration,
  site: PluginSiteFacts
): PluginSiteFitReason[] {
  if (site.database === undefined) return [];
  if (declaration.databases.includes(site.database)) return [];
  const names = declaration.databases.map(kind => DATABASE_NAMES[kind]);
  return [
    {
      kind: "database",
      message: `It works with ${eitherOf(names)}, and this site uses ${DATABASE_NAMES[site.database]}.`,
    },
  ];
}

/** Each plugin the declaration requires that the site lacks, or has outside its range. */
function requiredPluginReasons(
  declaration: PluginPackageDeclaration,
  site: PluginSiteFacts
): PluginSiteFitReason[] {
  const reasons: PluginSiteFitReason[] = [];
  for (const [name, range] of Object.entries(
    declaration.plugins?.requires ?? {}
  )) {
    const version = site.plugins[name];
    if (version === undefined) {
      reasons.push({
        kind: "requires-missing",
        message: `It needs the plugin ${name}, which this site doesn't have.`,
      });
    } else if (!satisfiesRange(version, range)) {
      reasons.push({
        kind: "requires-version",
        message: `It needs ${name} ${range}, and this site has ${version}.`,
      });
    }
  }
  return reasons;
}

/**
 * Each plugin the declaration works with that the site has outside the range
 * it accepts. One the site lacks is fine: it is optional. A site's start
 * refuses a present one out of range (`validatePluginVersions`, through
 * `optionalDependsOn`), so it is a reason here too.
 */
function worksWithReasons(
  declaration: PluginPackageDeclaration,
  site: PluginSiteFacts
): PluginSiteFitReason[] {
  return Object.entries(declaration.plugins?.worksWith ?? {})
    .filter(([name, range]) => {
      const version = site.plugins[name];
      return version !== undefined && !satisfiesRange(version, range);
    })
    .map(([name, range]) => ({
      kind: "works-with-version",
      message: `It works with ${name} ${range}, and this site has ${site.plugins[name]}.`,
    }));
}

/** Each plugin the declaration says it can't run beside that the site has. */
function conflictReasons(
  declaration: PluginPackageDeclaration,
  site: PluginSiteFacts
): PluginSiteFitReason[] {
  return (declaration.plugins?.conflicts ?? [])
    .filter(name => site.plugins[name] !== undefined)
    .map(name => ({
      kind: "conflicts",
      message: `It can't run beside ${name}, which this site has.`,
    }));
}

/** The one reason a reading other than a declaration this Nextly reads gives. */
const UNDECLARED: Readonly<
  Record<
    Exclude<PluginPackageDeclarationReading["kind"], "declared">,
    PluginSiteFitReason
  >
> = {
  none: { kind: "no-declaration", message: "It has no declaration to check." },
  registration: {
    kind: "no-declaration",
    message: "It has no declaration to check.",
  },
  "newer-format": { kind: "newer-format", message: "It needs a newer Nextly." },
  invalid: { kind: "unreadable", message: "Its declaration can't be read." },
};

/**
 * @experimental Whether the package whose declaration `reading` is fits
 * `site`: its Nextly range holds the site's Nextly, it lists the site's
 * database, each plugin it requires is there in its range, each plugin it
 * works with is in its range where the site has it, and none it can't run
 * beside is. Only a declaration this Nextly reads can fit: none to check,
 * one in a newer format and one that doesn't read each give their one reason.
 * Every reason is named, in the order a person would fix them.
 */
export function pluginFitsSite(
  reading: PluginPackageDeclarationReading,
  site: PluginSiteFacts
): PluginSiteFit {
  if (reading.kind !== "declared") {
    return { fits: false, reasons: [UNDECLARED[reading.kind]] };
  }
  const { declaration } = reading;
  const reasons = [
    ...coreReasons(declaration, site),
    ...databaseReasons(declaration, site),
    ...requiredPluginReasons(declaration, site),
    ...worksWithReasons(declaration, site),
    ...conflictReasons(declaration, site),
  ];
  return reasons.length === 0 ? { fits: true } : { fits: false, reasons };
}
