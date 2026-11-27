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

/** What may follow a scope's slash, as npm accepts a new package name. */
const UNSCOPED_NAME = /^[a-z0-9][a-z0-9._~-]*$/;

/**
 * @experimental How each tier is shown wherever a plugin is: in an install
 * plan, a list and a plugin's details.
 */
export const PLUGIN_TIER_LABELS: Readonly<Record<PluginTier, string>> = {
  official: "Official",
  labs: "Labs · Experimental",
  community: "Community · not reviewed by Nextly",
};

/** @experimental A plugin's tier, from its package name and nothing else. */
export function pluginTierOf(packageName: string): PluginTier {
  // The rest of the name must itself be a package name, so a bare prefix
  // (`@nextlyhq/plugin-`) or a path below one names no Nextly plugin.
  if (packageName.startsWith(OFFICIAL_PREFIX)) {
    const rest = packageName.slice(OFFICIAL_PREFIX.length);
    if (rest !== "" && UNSCOPED_NAME.test(`plugin-${rest}`)) return "official";
  }
  if (packageName.startsWith(`${LABS_SCOPE}/`)) {
    const rest = packageName.slice(LABS_SCOPE.length + 1);
    if (UNSCOPED_NAME.test(rest)) return "labs";
  }
  return "community";
}
