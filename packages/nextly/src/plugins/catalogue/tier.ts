/**
 * A plugin's tier: who stands behind it, read from its package name alone.
 *
 * - Official: `@nextlyhq/plugin-*`, built and supported by the Nextly team and
 *   versioned with Nextly.
 * - Labs: `@nextly-labs/*`, made by the team but experimental.
 * - Community: any other package.
 *
 * Only Nextly can publish under its two scopes, so the name is proof enough,
 * and nothing a package says about itself (its declaration, description or
 * keywords) can change the answer: a tier taken from what a package claims
 * would let any package claim to be Official.
 *
 * @experimental The tiers and their labels may change before plugin
 *   installs are stable.
 *
 * @module plugins/catalogue/tier
 */

/** @experimental Who stands behind a plugin. */
export type PluginTier = "official" | "labs" | "community";

/** The scope Nextly's own plugins are published under, each named `plugin-*`. */
export const OFFICIAL_SCOPE = "@nextlyhq";

/** The prefix every Official plugin's name starts with. */
const OFFICIAL_PREFIX = `${OFFICIAL_SCOPE}/plugin-`;

/** The scope Labs plugins are published under. */
export const LABS_SCOPE = "@nextly-labs";

/**
 * An npm package name, scoped or not, as the plugin declaration's format
 * reads one: the catalogue's tiers and its name resolution share this one
 * reading.
 */
export const PACKAGE_NAME =
  /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

/**
 * @experimental How each tier is shown wherever a plugin is: in an install
 * plan, a list and a plugin's details.
 */
export const PLUGIN_TIER_LABELS: Readonly<Record<PluginTier, string>> = {
  official: "Official",
  labs: "Labs · Experimental",
  community: "Community · not reviewed by Nextly",
};

/**
 * @experimental What each tier promises, in the words a plugin's page and
 * `nextly plugins info` state it. Community says only that Nextly has not
 * reviewed the plugin, which is all that is true of every community package.
 */
export const PLUGIN_TIER_SENTENCES: Readonly<Record<PluginTier, string>> = {
  official:
    "Built and supported by the Nextly team, tested with every release, and updated with Nextly.",
  labs: "Built by the Nextly team. Updates may change how it works, and it may be removed. Reviewed every six months.",
  community: "Not reviewed by Nextly.",
};

/** @experimental A plugin's tier, from its package name and nothing else. */
export function pluginTierOf(packageName: string): PluginTier {
  // The whole must be a package name, so a bare prefix (`@nextlyhq/plugin-`),
  // a path below one or a name with a version after it names no Nextly
  // plugin: a caller reads the name apart from its version first.
  if (!PACKAGE_NAME.test(packageName)) return "community";
  if (
    packageName.startsWith(OFFICIAL_PREFIX) &&
    packageName.length > OFFICIAL_PREFIX.length
  ) {
    return "official";
  }
  return packageName.startsWith(`${LABS_SCOPE}/`) ? "labs" : "community";
}
