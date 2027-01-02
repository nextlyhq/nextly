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
import { PACKAGE_NAME } from "../declaration/format";
import { isValidRange } from "../semver-range";

import { PLUGIN_CATALOGUE, type PluginCatalogueEntry } from "./catalogue";

/**
 * The community naming convention for an unscoped plugin package, which is
 * read as a package rather than a short name.
 */
const COMMUNITY_PREFIX = "nextly-plugin-";

/** A packed package's file name, as npm tells one from a package name. */
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/i;

/**
 * Where a folder, git or web address begins, as npm reads one: a relative
 * path (the current or parent folder alone, `.` or `..`, included), a
 * home or absolute path (a Windows drive included), `file:`, any `scheme://`
 * address (`https://`, `git+ssh://`), a git host's shorthand, an scp-style
 * git address, or an unscoped `owner/repo`. Only these are locations; a name
 * that is neither a location nor a readable name is refused, so no word
 * reaches the registry by being passed on.
 */
const LOCATION =
  /^(?:\.{1,2}(?:[\\/]|$)|~[\\/]|\/|[A-Za-z]:[\\/]|file:|[a-z][a-z0-9+.-]*:\/\/|(?:github|gitlab|bitbucket|gist):|git@|[A-Za-z0-9][\w.-]*\/[^/])/;

/** A dist-tag (`latest`, `alpha`), as a registry names a release beside its version. */
const TAG = /^\w[\w.-]*$/;

/**
 * Whether what follows a name's `@`, if anything, is its version: a version,
 * a range (`^1.2.0`, `>=1 <2`, `1.x || 2.x`) or a tag (`latest`). An alias
 * (`npm:other`), an address or a path is not one: it would install another
 * package under the name.
 */
const readsAsVersion = (version: string | undefined): boolean =>
  version === undefined || isValidRange(version) || TAG.test(version);

/**
 * @experimental A name given for a plugin, read: a short name, a package on
 * the registry (each with the version or tag given after `@`, if any), a
 * location (a folder, a git address or a URL), passed on as given, or an
 * unreadable name, to be refused.
 */
export type PluginNameReading =
  | { kind: "short-name"; name: string; version?: string }
  | { kind: "package"; name: string; version?: string }
  | { kind: "location"; location: string }
  | { kind: "unreadable"; given: string };

/**
 * @experimental Reads a name given for a plugin. This is the one place that
 * decides what a name is:
 *
 * - a scoped name (`@acme/seo`), or an unscoped one in the community
 *   convention (`nextly-plugin-*`), is a package;
 * - any other unscoped name is a short name, so a word near a Nextly
 *   plugin's (`form`) is refused rather than installed from whoever published
 *   it, version or not;
 * - a folder, git or web address, or a tarball, is a location, passed on as
 *   given and never resolved through the catalogue;
 * - anything else that is not a package name with a version, range or tag
 *   after it (an alias such as `seo@npm:other`, a name npm would still read
 *   as a registry package, such as `seo!`) is unreadable, and refused.
 *
 * The version is split off before the name is read, so `seo@1.2.0` is still
 * the short name `seo`, and a package's tier and look-alike are read from its
 * name alone.
 */
export function readPluginName(given: string): PluginNameReading {
  const at = given.indexOf("@", given.startsWith("@") ? 1 : 0);
  const name = at === -1 ? given : given.slice(0, at);
  // A tarball is a file to install, as npm reads one, even with no folder
  // before its name (`plugin.tgz`). npm reads the suffix on the part before
  // any `@`, and never on a scoped name, so `@acme/other.tgz` is a package and
  // `seo@npm:other.tgz` an alias. The other locations begin as LOCATION says.
  const tarball = !name.startsWith("@") && TARBALL.test(name);
  if (tarball || LOCATION.test(given)) {
    return { kind: "location", location: given };
  }
  // Nothing after the `@` is no version: npm reads `seo@` as `seo` at any
  // version, so it is read as the name alone, and resolves as `seo` does.
  const after = at === -1 ? "" : given.slice(at + 1);
  const version = after === "" ? undefined : after;
  // Package names are lower case; a short name is read in any case.
  const lower = name.toLowerCase();
  if (!PACKAGE_NAME.test(lower) || !readsAsVersion(version)) {
    // An alias (`seo@npm:other`), an address after the name, or a word npm
    // would still read as a registry package (`seo!`): refused, never passed on.
    return { kind: "unreadable", given };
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
  | {
      kind: "unknown-short-name";
      name: string;
      version?: string;
      nearest: string[];
    }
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
    return read.version === undefined
      ? { kind: "unknown-short-name", name: read.name, nearest }
      : {
          kind: "unknown-short-name",
          name: read.name,
          version: read.version,
          nearest,
        };
  }
  return read.version === undefined
    ? { kind: "catalogue", entry }
    : { kind: "catalogue", entry, version: read.version };
}
