/**
 * Searching Nextly's own plugins, Official and Labs, in the catalogue this
 * release ships: which ones some words match, and whether each fits a site.
 * Read from the catalogue and the site alone, never from the registry, so a
 * search gives the same answer offline. Plugins made by other people are not
 * in the catalogue, so a search never lists one.
 *
 * @experimental The search and its result may change before plugin installs
 *   are stable.
 *
 * @module plugins/catalogue/search
 */
import { pluginFitsSite, type PluginSiteFacts } from "../declaration/fits-site";

import type { PluginCatalogueEntry } from "./catalogue";
import type { PluginTier } from "./tier";

/** @experimental What a search asks: the words to match, and whether plugins that don't fit are listed too. */
export interface PluginSearchQuery {
  readonly words: readonly string[];
  readonly all: boolean;
}

/** @experimental One plugin a search lists. */
export interface PluginSearchEntry {
  readonly package: string;
  readonly shortName: string;
  readonly tier: PluginTier;
  readonly description: string;
  /** Whether it fits the site (`pluginFitsSite`). */
  readonly fits: boolean;
  /** Why it doesn't fit, one sentence each; only on a plugin that doesn't. */
  readonly whyNot?: string[];
  /** The command that adds it: `nextly plugins add <shortName>`. */
  readonly add: string;
  /**
   * Only on an archived Labs plugin, with the reason: still listed, so a
   * person who has it learns why, but `nextly plugins add` refuses it.
   */
  readonly archived?: { readonly reason: string };
}

/** @experimental What a search answers. */
export interface PluginSearchResult {
  /** The plugins listed, in the catalogue's order. */
  readonly plugins: PluginSearchEntry[];
  /** How many plugins the words matched that don't fit and were left out; 0 when all are listed. */
  readonly leftOut: number;
}

/** Whether every word is in the plugin's short name, package name or one line, in any case. */
function matches(
  entry: PluginCatalogueEntry,
  words: readonly string[]
): boolean {
  const text = [entry.shortName, entry.package, entry.description]
    .join("\n")
    .toLowerCase();
  return words.every(word => text.includes(word.toLowerCase()));
}

/** The plugin as a search lists it, with its fit to `site`. */
function entryOf(
  entry: PluginCatalogueEntry,
  site: PluginSiteFacts
): PluginSearchEntry {
  const fit = pluginFitsSite(entry.declaration, site);
  return {
    package: entry.package,
    shortName: entry.shortName,
    tier: entry.tier,
    description: entry.description,
    fits: fit.fits,
    // Left out on a plugin that fits, so `whyNot` is there only when there is a reason.
    ...(fit.fits ? {} : { whyNot: fit.reasons.map(reason => reason.message) }),
    add: `nextly plugins add ${entry.shortName}`,
    // Left out on a plugin that isn't archived, as `whyNot` is on one that fits.
    ...(entry.archived === undefined ? {} : { archived: entry.archived }),
  };
}

/**
 * @experimental The plugins of `catalogue` every word of `query` matches,
 * each with its fit to `site`. A plugin that doesn't fit is listed only when
 * `query.all` asks for every one; otherwise it is counted in `leftOut`. No
 * words match every plugin.
 */
export function searchPluginCatalogue(
  catalogue: readonly PluginCatalogueEntry[],
  query: PluginSearchQuery,
  site: PluginSiteFacts
): PluginSearchResult {
  const matched = catalogue
    .filter(entry => matches(entry, query.words))
    .map(entry => entryOf(entry, site));
  const plugins = query.all ? matched : matched.filter(entry => entry.fits);
  return { plugins, leftOut: matched.length - plugins.length };
}
