/**
 * Whether the package `nextly plugins add` is about to add fits the site,
 * read from its package.json alone: from the registry before anything is
 * installed, or from the package as installed for a folder or
 * `--skip-install`. The fit itself is the declaration's own check
 * (`pluginFitsSite`), the one `nextly plugins search` asks too; this module
 * adds what only adding asks: whether the package is a Nextly plugin at all,
 * and which other published version fits where the one asked for does not.
 *
 * @module cli/commands/plugins-add/fit-check
 */
import gt from "semver/functions/gt.js";
import lt from "semver/functions/lt.js";
import prerelease from "semver/functions/prerelease.js";

import {
  PLUGIN_CATALOGUE,
  type PluginCatalogueEntry,
} from "../../../plugins/catalogue/catalogue";
import {
  pluginFitsSite,
  type PluginSiteFacts,
  type PluginSiteFit,
} from "../../../plugins/declaration/fits-site";
import {
  readPluginPackageDeclaration,
  type PluginPackageDeclarationReading,
} from "../../../plugins/declaration/read";
import {
  pluginArchived,
  pluginDeclarationFormatNewer,
  pluginDeclarationMalformed,
  pluginDoesNotFit,
  pluginNotANextlyPlugin,
} from "../../errors/areas/plugins";
import { CliError } from "../../errors/cli-error";

import type { PackageManifest } from "./installed-package";
import { versionsNewestFirst, type RegistryPackage } from "./registry-read";

/** The keyword a package lists to say it is a Nextly plugin. */
export const PLUGIN_KEYWORD = "nextly-plugin";

/**
 * Whether `manifest` says it is a Nextly plugin: the `nextly-plugin` keyword,
 * or `nextly` among its peer dependencies. A package that says neither is not
 * added, so a package named like a plugin that is something else is never
 * installed by mistake.
 */
export function isNextlyPluginManifest(manifest: PackageManifest): boolean {
  const keywords = manifest.keywords;
  if (Array.isArray(keywords) && keywords.includes(PLUGIN_KEYWORD)) {
    return true;
  }
  const peers = manifest.peerDependencies;
  return typeof peers === "object" && peers !== null && "nextly" in peers;
}

/**
 * What the fit check found: the declaration as read, and the fit, or
 * `unchecked` for a package that declares no needs (it has no declaration, or
 * only today's registration block), which is added as before, with the plan
 * saying its fit was not checked.
 */
export interface PluginFitCheck {
  readonly reading: PluginPackageDeclarationReading;
  readonly fit: PluginSiteFit | "unchecked";
}

/**
 * Whether `add` would take `version` of `found` on `site`: the very check it
 * makes of the version asked for (`checkPluginFits`), so a version offered in
 * its place is never one it then refuses. Asked without the registry's
 * record, so it offers no version of its own.
 */
export function addWouldTake(
  found: RegistryPackage,
  version: string,
  site: PluginSiteFacts
): boolean {
  try {
    checkPluginFits({
      name: found.name,
      version,
      manifest: found.versions[version] ?? {},
      site,
    });
    return true;
  } catch (error) {
    if (error instanceof CliError) return false;
    throw error;
  }
}

/** Whether `version` is one a person on `from` would be offered: a prerelease only beside one. */
export function sameTrack(version: string, from: string): boolean {
  return prerelease(from) !== null || prerelease(version) === null;
}

/**
 * The newest version of `found` older than `version` that fits `site`, or
 * undefined where none does. Prereleases are offered only when `version` is
 * one, so a person on stable releases is never sent to an alpha.
 */
function earlierFittingVersion(
  found: RegistryPackage,
  version: string,
  site: PluginSiteFacts
): string | undefined {
  return versionsNewestFirst(found).find(
    each =>
      lt(each, version) &&
      sameTrack(each, version) &&
      addWouldTake(found, each, site)
  );
}

/**
 * The newest version of `found` newer than `version` that fits `site`, or
 * undefined where none does: for a plugin already added at `version`.
 */
export function newerFittingVersion(
  found: RegistryPackage,
  version: string,
  site: PluginSiteFacts
): string | undefined {
  return versionsNewestFirst(found).find(
    each =>
      gt(each, version) &&
      sameTrack(each, version) &&
      addWouldTake(found, each, site)
  );
}

/**
 * Checks `manifest`, the package.json of `name` at `version`, against `site`,
 * and refuses before anything changes: a Labs plugin the catalogue marks
 * archived (whatever the version, with the reason), a package that is not a
 * Nextly plugin, a declaration this Nextly cannot read, or one that does not
 * fit, naming every reason and, where `found` holds one, the newest earlier
 * version that fits and the command that adds it. `catalogue` is the one this
 * release ships unless a caller gives another.
 *
 * @throws CliError PLUGIN_ARCHIVED, PLUGIN_NOT_A_NEXTLY_PLUGIN,
 *   PLUGIN_DECLARATION_FORMAT_NEWER, PLUGIN_DECLARATION_MALFORMED or
 *   PLUGIN_DOES_NOT_FIT.
 */
export function checkPluginFits(args: {
  name: string;
  version: string | undefined;
  manifest: PackageManifest;
  site: PluginSiteFacts;
  found?: RegistryPackage;
  catalogue?: readonly PluginCatalogueEntry[];
}): PluginFitCheck {
  const { name, version, manifest, site, found } = args;
  // Archived is about the package, not a version of it, so it is asked
  // first: no version of an archived plugin is added, or offered instead.
  const archived = (args.catalogue ?? PLUGIN_CATALOGUE).find(
    entry => entry.package === name
  )?.archived;
  if (archived !== undefined) throw pluginArchived(name, archived.reason);
  if (!isNextlyPluginManifest(manifest)) {
    throw pluginNotANextlyPlugin(name, version);
  }
  const reading = readPluginPackageDeclaration(manifest);
  switch (reading.kind) {
    case "none":
    case "registration":
      return { reading, fit: "unchecked" };
    case "newer-format":
      throw pluginDeclarationFormatNewer(name, reading.format, reading.core);
    case "invalid":
      // Today's registration block alone keeps its own refusal, made where
      // the registration is read; only a declaration with a format is
      // refused here.
      if (reading.of === "registration") return { reading, fit: "unchecked" };
      throw pluginDeclarationMalformed(name, reading.problems);
    case "declared": {
      const fit = pluginFitsSite(reading, site);
      if (fit.fits) return { reading, fit };
      const earlier =
        found !== undefined && version !== undefined
          ? earlierFittingVersion(found, version, site)
          : undefined;
      throw pluginDoesNotFit({
        name,
        version,
        reasons: fit.reasons.map(reason => reason.message),
        earlier,
      });
    }
  }
}
