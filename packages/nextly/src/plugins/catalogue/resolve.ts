/**
 * Resolving a name given for a plugin. A short name (`seo`, `forms`,
 * `page-builder`, `mcp`) is looked up only in Nextly's own catalogue, never on
 * the registry: a short name that reached the registry would let anyone who
 * published a package by that word stand in for Nextly's plugin. One the
 * catalogue does not hold is refused, and the person is pointed to
 * `nextly plugins search`.
 *
 * @experimental Resolution may change before plugin installs are stable.
 *
 * @module plugins/catalogue/resolve
 */
import { PLUGIN_CATALOGUE, type PluginCatalogueEntry } from "./catalogue";

/** A bare npm-style name: no scope, version, tag, folder or address. */
const BARE_NAME = /^[a-z0-9][a-z0-9._-]*$/i;

/**
 * The community naming convention for an unscoped plugin package, which is
 * read as a package rather than a short name.
 */
const COMMUNITY_PREFIX = "nextly-plugin-";

/**
 * @experimental Whether a name given for a plugin is a short name, to be
 * resolved through the catalogue, or a package (a scoped name, a name with a
 * version or tag, a folder or an address, or an unscoped name in the
 * community convention, `nextly-plugin-*`).
 *
 * This is the one place that decides it: a bare word is a short name, so a
 * word near a Nextly plugin's (`form`) is refused rather than installed from
 * whoever published it.
 */
export function pluginNameKind(name: string): "short-name" | "package" {
  if (!BARE_NAME.test(name)) return "package";
  return name.toLowerCase().startsWith(COMMUNITY_PREFIX)
    ? "package"
    : "short-name";
}

/**
 * @experimental A name given for a plugin, resolved: a catalogue plugin for a
 * short name it holds, a short name it does not hold (to be refused), or a
 * package, passed on as given.
 */
export type PluginNameResolution =
  | { kind: "catalogue"; entry: PluginCatalogueEntry }
  | { kind: "unknown-short-name"; name: string }
  | { kind: "package"; name: string };

/** @experimental Resolves a name given for a plugin, through the catalogue alone. */
export function resolvePluginName(
  name: string,
  catalogue: readonly PluginCatalogueEntry[] = PLUGIN_CATALOGUE
): PluginNameResolution {
  if (pluginNameKind(name) === "package") return { kind: "package", name };
  // Package names are lower case, so a short name is read the same in any case.
  const shortName = name.toLowerCase();
  const entry = catalogue.find(listed => listed.shortName === shortName);
  return entry === undefined
    ? { kind: "unknown-short-name", name }
    : { kind: "catalogue", entry };
}
