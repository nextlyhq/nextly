/**
 * The version `nextly plugins update` moves a plugin to: the one asked for,
 * or the newest newer one that fits the site and that every other plugin
 * of the site that needs this one accepts. A version another plugin does
 * not accept would be installed only for the site's start to refuse it.
 *
 * @module cli/commands/plugins-update/choose-version
 */
import gt from "semver/functions/gt.js";

import {
  pluginFitsSite,
  type PluginSiteFacts,
} from "../../../plugins/declaration/fits-site";
import { readPluginPackageDeclaration } from "../../../plugins/declaration/read";
import { satisfiesRange } from "../../../plugins/semver-range";
import { pluginDoesNotFit } from "../../errors/areas/plugins";
import { addWouldTake, sameTrack } from "../plugins-add/fit-check";
import { findInstalledPackage } from "../plugins-add/installed-package";
import {
  versionsNewestFirst,
  versionToInstall,
  type RegistryPackage,
} from "../plugins-add/registry-read";

/** Another plugin of the site that needs this one, and the range it accepts. */
export interface Consumer {
  name: string;
  range: string;
  /** `requires`: it can't run without this one; `worksWith`: it uses this one where present. */
  kind: "requires" | "worksWith";
}

/**
 * Each other plugin of `site` whose installed declaration requires
 * `target`, or works with it, and the range it gives, read from its
 * package.json.
 */
export async function consumersOf(
  cwd: string,
  site: PluginSiteFacts,
  target: string
): Promise<Consumer[]> {
  const consumers: Consumer[] = [];
  for (const name of Object.keys(site.plugins)) {
    if (name === target) continue;
    const manifest = (await findInstalledPackage(cwd, name))?.manifest;
    const reading = readPluginPackageDeclaration(manifest ?? {});
    if (reading.kind !== "declared") continue;
    const { requires, worksWith } = reading.declaration.plugins ?? {};
    const ranges = [
      { kind: "requires" as const, range: requires?.[target] },
      { kind: "worksWith" as const, range: worksWith?.[target] },
    ];
    for (const { kind, range } of ranges) {
      if (range !== undefined) consumers.push({ name, range, kind });
    }
  }
  return consumers;
}

/** Why the other plugins would not take `version` of `target`, one reason each. */
function consumerReasons(
  consumers: readonly Consumer[],
  target: string,
  version: string
): string[] {
  return consumers
    .filter(each => !satisfiesRange(version, each.range))
    .map(
      each =>
        `${each.name} needs ${target} ${each.range}, and this would be ${version}.`
    );
}

/**
 * The version to move to: the one asked for, refused where another plugin
 * of the site does not accept it; or the newest newer version that fits and
 * every other plugin accepts; with none, the newest newer version and why
 * it doesn't fit, or nothing newer at all.
 *
 * @throws CliError PLUGIN_DOES_NOT_FIT for a version asked for that another plugin does not accept.
 */
export function chooseVersion(input: {
  found: RegistryPackage;
  from: string;
  wanted: string | undefined;
  site: PluginSiteFacts;
  consumers: readonly Consumer[];
}):
  | { kind: "to"; version: string }
  | { kind: "none"; newer: { version: string; reasons: string[] } | null } {
  const { found, from, wanted, site, consumers } = input;
  const refusedBy = (version: string) =>
    consumerReasons(consumers, found.name, version);
  // A version asked for goes to the add's own reading of it, which refuses
  // one that is not published or does not fit; one another plugin refuses
  // is refused here, before anything is installed.
  if (wanted !== undefined) {
    // A tag or a range as the add resolves it, and that exact version is
    // what is checked and planned: a tag that moves between two reads of the
    // registry can't swap in another. One not published goes on as asked,
    // for the add's own reading to refuse.
    const resolved = versionToInstall(found, wanted, undefined);
    const reasons = resolved === undefined ? [] : refusedBy(resolved);
    if (reasons.length > 0) {
      throw pluginDoesNotFit({ name: found.name, version: resolved, reasons });
    }
    return { kind: "to", version: resolved ?? wanted };
  }
  const newer = versionsNewestFirst(found).filter(
    each => gt(each, from) && sameTrack(each, from)
  );
  const fits = newer.find(
    each => refusedBy(each).length === 0 && addWouldTake(found, each, site)
  );
  if (fits !== undefined) return { kind: "to", version: fits };
  const newest = newer[0];
  if (newest === undefined) return { kind: "none", newer: null };
  const fit = pluginFitsSite(
    readPluginPackageDeclaration(found.versions[newest] ?? {}),
    site
  );
  return {
    kind: "none",
    newer: {
      version: newest,
      reasons: [
        ...(fit.fits ? [] : fit.reasons.map(reason => reason.message)),
        ...refusedBy(newest),
      ],
    },
  };
}
