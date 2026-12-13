/**
 * Resolving a name given for a plugin. A short name (`seo`, `forms`,
 * `page-builder`, `mcp`), with or without a version, is looked up only in
 * Nextly's own catalogue, never on the registry: a short name that reached the
 * registry would let anyone who published a package by that word stand in for
 * Nextly's plugin. One the catalogue does not hold is refused, with the
 * official short names nearest it (a likely misspelling) offered instead, or,
 * when none is near, the person is pointed to `nextly plugins search`.
 *
 * @experimental Resolution may change before plugin installs are stable.
 *
 * @module plugins/catalogue/resolve
 */
import { nearestNames } from "../../cli/render/nearest-names";

import { PLUGIN_CATALOGUE, type PluginCatalogueEntry } from "./catalogue";
import { PACKAGE_NAME } from "./tier";

/**
 * The community naming convention for an unscoped plugin package, which is
 * read as a package rather than a short name.
 */
const COMMUNITY_PREFIX = "nextly-plugin-";

/** A packed package's file name, as npm tells one from a package name. */
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/i;

/**
 * What may follow a name's `@` and still be read as its version: a version,
 * a range (`^1.2.0`, `>=1 <2`, `1.x || 2.x`) or a tag (`latest`). An alias
 * (`npm:other`), an address or a path is not one: it would install another
 * package under the name.
 */
const VERSION = /^[\w.^~<>=|*+ -]+$/;

/** Whether what follows a name's `@`, if anything, is a version, range or tag. */
const readsAsVersion = (version: string | undefined): boolean =>
  version === undefined || VERSION.test(version);

/**
 * @experimental A name given for a plugin, read: a short name, a package on
 * the registry (each with the version or tag given after `@`, if any), or a
 * location (a folder, a git address or a URL), passed on as given.
 */
export type PluginNameReading =
  | { kind: "short-name"; name: string; version?: string }
  | { kind: "package"; name: string; version?: string }
  | { kind: "location"; location: string };

/**
 * @experimental Reads a name given for a plugin. This is the one place that
 * decides what a name is:
 *
 * - a scoped name (`@acme/seo`), or an unscoped one in the community
 *   convention (`nextly-plugin-*`), is a package;
 * - any other unscoped name is a short name, so a word near a Nextly
 *   plugin's (`form`) is refused rather than installed from whoever published
 *   it, version or not;
 * - anything that is not a package name with a version, range or tag after
 *   it (an alias such as `seo@npm:other`, a folder, an address) is a
 *   location, and never resolves through the catalogue.
 *
 * The version is split off before the name is read, so `seo@1.2.0` is still
 * the short name `seo`, and a package's tier and look-alike are read from its
 * name alone.
 */
export function readPluginName(given: string): PluginNameReading {
  // A tarball is a file to install, as npm reads one, even with no folder
  // before its name (`plugin.tgz`).
  if (TARBALL.test(given)) return { kind: "location", location: given };
  const at = given.indexOf("@", given.startsWith("@") ? 1 : 0);
  const name = at === -1 ? given : given.slice(0, at);
  const version = at === -1 ? undefined : given.slice(at + 1);
  // Package names are lower case; a short name is read in any case.
  const lower = name.toLowerCase();
  if (!PACKAGE_NAME.test(lower) || !readsAsVersion(version)) {
    return { kind: "location", location: given };
  }
  const kind =
    name.startsWith("@") || lower.startsWith(COMMUNITY_PREFIX)
      ? "package"
      : "short-name";
  // A scoped or community name keeps its spelling, so a registry refuses an
  // upper-case one in its own words rather than this reading hiding it.
  const read = kind === "short-name" ? lower : name;
  return version === undefined
    ? { kind, name: read }
    : { kind, name: read, version };
}

/**
 * @experimental A name given for a plugin, resolved: a catalogue plugin (with
 * the version given, if any) for a short name it holds, a short name it does
 * not hold (to be refused, with the catalogue's short names nearest it, which
 * may be none), or a package or location, passed on.
 */
export type PluginNameResolution =
  | { kind: "catalogue"; entry: PluginCatalogueEntry; version?: string }
  | { kind: "unknown-short-name"; name: string; nearest: string[] }
  | Exclude<PluginNameReading, { kind: "short-name" }>;

/** @experimental Resolves a name given for a plugin, through the catalogue alone. */
export function resolvePluginName(
  given: string,
  catalogue: readonly PluginCatalogueEntry[] = PLUGIN_CATALOGUE
): PluginNameResolution {
  const read = readPluginName(given);
  if (read.kind !== "short-name") return read;
  const entry = catalogue.find(listed => listed.shortName === read.name);
  if (entry === undefined) {
    // Near is the CLI's one rule for a misspelt word, so a mistyped plugin is
    // suggested as a mistyped command is. Only an offer: nothing resolves to it.
    const nearest = nearestNames(
      read.name,
      catalogue.map(listed => listed.shortName)
    );
    return { kind: "unknown-short-name", name: read.name, nearest };
  }
  return read.version === undefined
    ? { kind: "catalogue", entry }
    : { kind: "catalogue", entry, version: read.version };
}
