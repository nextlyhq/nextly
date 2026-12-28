// Nextly's own plugins declare, in their package.json, the Nextly versions they
// work with (`nextly.core`) and the versions of Nextly's other plugins they
// need or work with (`nextly.plugins.requires` / `worksWith`). Every package
// here releases at one version, so those floors are the release being cut:
// `>=<version>`. The SEO, Page Builder and AI plugins read their definition's
// ranges from the declaration, so a floor left at the last release would make
// the published plugin refuse nothing it should, and fail its own declaration
// test in the Version PR. A companion of Nextly's own (`nextly.companions`) is
// pinned to that package's version exactly, the copy the plugin depends on.
//
// So the floor is not edited by hand. The version step stamps every
// publishable plugin's declaration with its version (`stamp`), rebuilds the
// plugin catalogue `nextly` ships from them, and the guard (`check`) refuses a
// declaration naming any other floor: run straight after stamping, so the
// Version PR cannot be opened with a stale one. Both run with plain node from
// the repository's own files, with nothing built and nothing fetched.
//
// A plugin whose definition states a fixed floor of its own (`FIXED_FLOOR`)
// keeps it: its declaration test holds the declaration to that floor, so
// stamping it would fail that test. Moving such a plugin to the release floor
// is a change to its definition, which then leaves this list.
//
// Exit codes for `check`: 0 = every floor is the release's, 1 = one is not.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { writePluginCatalogue } from "../build-plugin-catalogue.mjs";
import { isCliEntry } from "../cli-entry.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The scope of Nextly's own packages, whose ranges are the release's floor. */
const NEXTLY_SCOPE = "@nextlyhq/";

/**
 * The plugins whose definitions state a fixed Nextly floor of their own,
 * which their declarations repeat: Forms (`>=0.0.2-alpha.21`) and MCP
 * (`>=0.0.2-alpha.65`).
 */
export const FIXED_FLOOR = new Set([
  "@nextlyhq/plugin-form-builder",
  "@nextlyhq/plugin-mcp",
]);

/** The plugin ranges a declaration may name another package in. */
const PLUGIN_RANGE_KINDS = ["requires", "worksWith"];

/** A package.json as the repository writes one: two spaces and a closing newline. */
const manifestText = pkg => `${JSON.stringify(pkg, null, 2)}\n`;

/** Each workspace package's manifest, with its path from `base`, in folder order. */
function workspaceManifests(base) {
  return readdirSync(join(base, "packages"))
    .sort()
    .map(dir => `packages/${dir}/package.json`)
    .filter(path => existsSync(join(base, path)))
    .map(path => ({
      path,
      pkg: JSON.parse(readFileSync(join(base, path), "utf8")),
    }));
}

/** The publishable plugins that declare themselves: `packages/plugin-*`, not private, with a `nextly` object. */
function declaringPlugins(base) {
  return workspaceManifests(base).filter(
    ({ path, pkg }) =>
      /^packages\/plugin-[^/]+\/package\.json$/.test(path) &&
      pkg.private !== true &&
      pkg.nextly !== null &&
      typeof pkg.nextly === "object"
  );
}

/**
 * Each range a declaration states that the release decides, with the floor it
 * must be: its `core`, unless the plugin keeps a fixed floor, and each
 * required or worked-with plugin of Nextly's own, at that package's version.
 */
function releaseRanges(pkg, versions, fixedFloor) {
  const ranges = [];
  if (!fixedFloor.has(pkg.name)) {
    ranges.push({
      field: "nextly.core",
      path: ["core"],
      range: pkg.nextly.core,
      wants: `>=${pkg.version}`,
    });
  }
  for (const kind of PLUGIN_RANGE_KINDS) {
    for (const [name, range] of Object.entries(
      pkg.nextly.plugins?.[kind] ?? {}
    )) {
      if (!name.startsWith(NEXTLY_SCOPE)) continue;
      // The named package's own version; every package releases at one, so a
      // package not in this repository takes the declaring plugin's.
      const wants = `>=${versions.get(name) ?? pkg.version}`;
      ranges.push({
        field: `nextly.plugins.${kind}.${name}`,
        path: ["plugins", kind, name],
        range,
        wants,
      });
    }
  }
  return [...ranges, ...companionRanges(pkg, versions)];
}

/**
 * Each companion of Nextly's own a declaration names, with the version it
 * must be. A companion is installed beside the plugin for the site to import
 * (the Page Builder's renderer), so it must be the copy the plugin's own
 * dependency names: that package's version exactly, never a floor, or a newer
 * one would be installed beside it and the two would not share state.
 */
function companionRanges(pkg, versions) {
  return Object.entries(pkg.nextly.companions ?? {})
    .filter(([name]) => name.startsWith(NEXTLY_SCOPE))
    .map(([name, range]) => ({
      field: `nextly.companions.${name}`,
      path: ["companions", name],
      range,
      wants: versions.get(name) ?? pkg.version,
    }));
}

/** Every workspace package's version, by name. */
function versionsOf(base) {
  return new Map(
    workspaceManifests(base).map(({ pkg }) => [pkg.name, pkg.version])
  );
}

/** Each declared range that is not the release's floor, with the floor it must be. */
export function declarationMismatches(
  base = root,
  { fixedFloor = FIXED_FLOOR } = {}
) {
  const versions = versionsOf(base);
  return declaringPlugins(base).flatMap(({ path, pkg }) =>
    releaseRanges(pkg, versions, fixedFloor)
      .filter(({ range, wants }) => range !== wants)
      .map(({ field, range, wants }) => ({ path, field, range, wants }))
  );
}

/** Sets the value at `path` under `object`, which already holds every step but the last. */
function setAt(object, path, value) {
  const last = path[path.length - 1];
  const parent = path.slice(0, -1).reduce((at, step) => at[step], object);
  parent[last] = value;
}

/**
 * Stamps every publishable plugin's declaration with the release's floors,
 * changing nothing else in its package.json, rebuilds the plugin catalogue
 * from the stamped declarations, and returns the paths it rewrote. A second
 * run changes nothing.
 */
export async function stampPluginDeclarations(
  base = root,
  { fixedFloor = FIXED_FLOOR } = {}
) {
  const versions = versionsOf(base);
  const changed = [];
  for (const { path, pkg } of declaringPlugins(base)) {
    const stale = releaseRanges(pkg, versions, fixedFloor).filter(
      ({ range, wants }) => range !== wants
    );
    if (stale.length === 0) continue;
    for (const { path: at, wants } of stale) setAt(pkg.nextly, at, wants);
    writeFileSync(join(base, path), manifestText(pkg));
    changed.push(path);
  }
  // The catalogue `nextly` ships carries each declaration, so it is rebuilt
  // from the stamped ones by the script that owns it.
  await writePluginCatalogue(base);
  return changed;
}

/** Runs the guard: 0 when every declared floor is the release's, 1 when one is not. */
export function checkCommand(
  base = root,
  { fixedFloor = FIXED_FLOOR, log = console.log, error = console.error } = {}
) {
  const mismatches = declarationMismatches(base, { fixedFloor });
  if (mismatches.length === 0) {
    log(
      "plugin-declarations: every plugin declaration names this release's floor"
    );
    return 0;
  }
  for (const { path, field, range, wants } of mismatches) {
    error(
      `plugin-declarations: ${path} declares ${field} as ${range ?? "nothing"}, but this release's floor is ${wants}`
    );
  }
  error(
    "plugin-declarations: run `node scripts/release/plugin-declarations.mjs stamp`"
  );
  return 1;
}

if (isCliEntry(import.meta.url)) {
  const command = process.argv[2];
  if (command === "stamp") {
    const changed = await stampPluginDeclarations();
    console.log(
      `plugin-declarations: stamped ${changed.length} declaration(s)${changed.length > 0 ? `: ${changed.join(", ")}` : ""}`
    );
  } else if (command === "check") {
    process.exitCode = checkCommand();
  } else {
    console.error(
      "usage: node scripts/release/plugin-declarations.mjs stamp|check"
    );
    process.exit(64);
  }
}
