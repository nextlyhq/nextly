// The catalogue of Nextly's own plugins (Official and Labs) ships inside
// `nextly` as a data file, so the CLI and the admin can name and describe
// them without asking the registry. It is made from two things only: the
// catalogue's source list (`sources.json`: which packages, the short name
// each is added by, and whether a Labs plugin is archived or has graduated)
// and each package's own package.json (its one-line description, its
// declaration under `nextly`, and a Labs plugin's owner and next review under
// `nextlyLabs`). Nothing in it is written by hand, so it cannot drift from the
// plugins it describes.
//
// `write` rebuilds the data file; `check` rebuilds it in memory and refuses
// when the file on disk says anything else: a hand edit, or a package whose
// description or declaration changed without a rebuild. CI and the release's
// preflight run `check`, so a release never ships a catalogue that disagrees
// with its own plugins.
//
// Exit codes for `check`: 0 = the catalogue matches its packages, 1 = it does not.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { isCliEntry } from "./cli-entry.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CATALOGUE_DIR = "packages/nextly/src/plugins/catalogue";

/** The packages the catalogue holds, and the short name each is added by. */
const SOURCES_PATH = `${CATALOGUE_DIR}/sources.json`;

/** The data file `nextly` ships, made by this script. */
export const CATALOGUE_PATH = `${CATALOGUE_DIR}/catalogue.json`;

/**
 * The scope Labs plugins are published under. The catalogue holds only
 * Official and Labs plugins (its own test in `nextly` holds that, reading each
 * tier as `nextly` does), so every entry outside this scope is Official.
 */
const LABS_SCOPE = "@nextly-labs";

/** The prefix every Official plugin's name starts with, the only kind a Labs plugin graduates to. */
const OFFICIAL_PREFIX = "@nextlyhq/plugin-";

/**
 * An npm package name, scoped or not, with no version or path after it: the
 * pattern `nextly` reads every plugin name with (`PACKAGE_NAME` in its
 * declaration format). It is kept here because that module cannot be loaded
 * by plain node, and this script's test holds the two the same.
 */
export const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

/** The one owner a Labs plugin is shown with: the named people stay in the team's own tracker. */
const LABS_OWNER = "Nextly Labs";

/** A review date as the `nextlyLabs` block writes it. */
const REVIEW_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The data file's own format; `nextly` reads only the format it was built with. */
const CATALOGUE_FORMAT = 1;

/** Each workspace package's manifest, by package name. */
function workspaceManifests(base) {
  const manifests = new Map();
  for (const dir of readdirSync(join(base, "packages"))) {
    const path = join(base, "packages", dir, "package.json");
    if (!existsSync(path)) continue;
    const pkg = JSON.parse(readFileSync(path, "utf8"));
    manifests.set(pkg.name, pkg);
  }
  return manifests;
}

/**
 * Why an Official plugin's own words break its tier, if they do. Only Labs is
 * Experimental: an Official plugin whose one line, or the name people see for
 * it, calls it experimental would undo what its tier promises, and a plugin
 * too young to be Official is published in Labs instead.
 */
function officialCalledExperimental(name, pkg) {
  if (name.startsWith(`${LABS_SCOPE}/`)) return undefined;
  const experimental = /\bexperimental\b/i;
  if (experimental.test(pkg.description)) {
    return `${name}: is an Official plugin, and its description calls it experimental; publish it in Labs (${LABS_SCOPE}) or describe it without the word`;
  }
  const displayName = pkg.nextly?.displayName;
  if (typeof displayName === "string" && experimental.test(displayName)) {
    return `${name}: is an Official plugin, and its display name calls it experimental; publish it in Labs (${LABS_SCOPE}) or name it without the word`;
  }
  return undefined;
}

const isLabs = name => name.startsWith(`${LABS_SCOPE}/`);

/** Whether `value` is a YYYY-MM-DD date the calendar has: `2027-02-30` is not one. */
function isCalendarDate(value) {
  if (typeof value !== "string" || !REVIEW_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * A Labs plugin's owner and next review, read from the `nextlyLabs` block of
 * its package.json, or why they cannot be. A package without the block keeps
 * its entry with neither: the labs repository's own check warns about that.
 * The owner shown is always "Nextly Labs", so a block naming anyone else is
 * refused rather than published.
 */
function labsFieldsOf(name, pkg) {
  const block = pkg.nextlyLabs;
  if (!isLabs(name) || block === undefined) return { fields: {} };
  if (block === null || typeof block !== "object" || Array.isArray(block)) {
    return { problem: `${name}: its nextlyLabs block is ${shown(block)}; it must be { "owner": "${LABS_OWNER}", "nextReview": "YYYY-MM-DD" }` };
  }
  if (block.owner !== LABS_OWNER) {
    return { problem: `${name}: its nextlyLabs owner is ${shown(block.owner)}; a Labs plugin is shown as owned by "${LABS_OWNER}"` };
  }
  if (!isCalendarDate(block.nextReview)) {
    return { problem: `${name}: its nextlyLabs nextReview is ${shown(block.nextReview)}; it must be a date, YYYY-MM-DD` };
  }
  return { fields: { owner: block.owner, nextReview: block.nextReview } };
}

/** An archived mark as the source list gives it: `{ "reason": "..." }`, with a reason. */
function archivedMark(name, archived) {
  const reason = archived?.reason;
  if (typeof reason !== "string" || reason.trim() === "") {
    return { problem: `${name}: its archived mark gives no reason; give one as { "reason": "..." } in ${SOURCES_PATH}` };
  }
  return { fields: { archived: { reason } } };
}

/**
 * A graduation as the source list gives it: the name of an Official plugin,
 * read as `nextly plugins add` reads a name, so the command the plan gives
 * for it is one that adds it: no path below the package, and no version.
 */
function graduatedMark(name, graduatedTo) {
  const official =
    typeof graduatedTo === "string" &&
    PACKAGE_NAME.test(graduatedTo) &&
    graduatedTo.startsWith(OFFICIAL_PREFIX) &&
    graduatedTo.length > OFFICIAL_PREFIX.length;
  if (!official) {
    return { problem: `${name}: graduatedTo is ${shown(graduatedTo)}, which is not an Official plugin (${OFFICIAL_PREFIX}<name>)` };
  }
  return { fields: { graduatedTo } };
}

/**
 * A Labs plugin's archived or graduated mark, read from its line in the
 * source list, or why it cannot be. A plugin that leaves Labs leaves the labs
 * repository too, so the mark is kept here, beside its short name. Only a
 * Labs plugin is archived or graduated, never both, and it graduates to an
 * Official plugin.
 */
function marksOf(source) {
  const { package: name, archived, graduatedTo } = source;
  if (archived === undefined && graduatedTo === undefined) return { fields: {} };
  if (!isLabs(name)) {
    return { problem: `${name}: is an Official plugin, and only a Labs plugin is archived or graduated` };
  }
  if (archived !== undefined && graduatedTo !== undefined) {
    return { problem: `${name}: is marked both archived and graduated in ${SOURCES_PATH}; keep the one that is true` };
  }
  return archived !== undefined ? archivedMark(name, archived) : graduatedMark(name, graduatedTo);
}

/**
 * The catalogue as the source list and the packages make it, with each reason
 * it cannot be made. An entry carries the package's name, its short name, its
 * one-line description, a Labs plugin's owner and next review when its
 * package gives them, its archived or graduated mark when the source list
 * gives one, and its declaration (`nextly`) when it has one; the tier is not
 * stored, since `nextly` reads it from the name.
 */
export function buildPluginCatalogue(base = root) {
  const sources = JSON.parse(readFileSync(join(base, SOURCES_PATH), "utf8")).plugins;
  const manifests = workspaceManifests(base);
  const problems = [];
  const plugins = [];
  for (const source of sources) {
    const pkg = manifests.get(source.package);
    if (pkg === undefined) {
      problems.push(`${source.package}: no package under packages/ has this name`);
      continue;
    }
    // A private package is never published, so a short name for it would
    // resolve to a package nobody can install.
    if (pkg.private === true) {
      problems.push(`${source.package}: is private, so it is not published and cannot be in the catalogue`);
      continue;
    }
    if (typeof pkg.description !== "string" || pkg.description.trim() === "") {
      problems.push(`${source.package}: its package.json has no description to show as its one line`);
      continue;
    }
    const claim = officialCalledExperimental(source.package, pkg);
    if (claim !== undefined) {
      problems.push(claim);
      continue;
    }
    const labs = labsFieldsOf(source.package, pkg);
    const marks = marksOf(source);
    const refused = [labs.problem, marks.problem].filter(problem => problem !== undefined);
    if (refused.length > 0) {
      problems.push(...refused);
      continue;
    }
    const entry = {
      package: source.package,
      shortName: source.shortName,
      description: pkg.description,
      ...labs.fields,
      ...marks.fields,
    };
    if (pkg.nextly !== undefined) entry.nextly = pkg.nextly;
    plugins.push(entry);
  }
  return { catalogue: { format: CATALOGUE_FORMAT, plugins }, problems };
}

/** A value as one line of JSON, to show what differs. */
const shown = value => (value === undefined ? "nothing" : JSON.stringify(value));

/** The catalogue on disk, parsed, or why it cannot be read. */
function readHeldCatalogue(base) {
  try {
    return { held: JSON.parse(readFileSync(join(base, CATALOGUE_PATH), "utf8")) };
  } catch (error) {
    return { unreadable: `${CATALOGUE_PATH}: cannot be read (${error.message})` };
  }
}

/** How one entry on disk differs from the one its sources make: each field, or that it is missing. */
function entryDifferences(entry, heldEntry) {
  if (heldEntry === undefined) return [`${entry.package}: missing from the catalogue`];
  return [...new Set([...Object.keys(entry), ...Object.keys(heldEntry)])]
    .filter(key => !isDeepStrictEqual(entry[key], heldEntry[key]))
    .map(key => `${entry.package}: ${key} is ${shown(heldEntry[key])} in the catalogue, but its sources say ${shown(entry[key])}`);
}

/** The entries on disk that the source list does not name. */
function extraEntries(heldEntries, catalogue) {
  const built = new Set(catalogue.plugins.map(entry => entry.package));
  return [...heldEntries.keys()]
    .filter(name => !built.has(name))
    .map(name => `${shown(name)}: in the catalogue, but not in ${SOURCES_PATH}`);
}

/**
 * Every way the catalogue on disk differs from the one the source list and
 * the packages make, or none. Values are compared as data, so a formatter
 * re-wrapping the file is not a difference.
 */
export function pluginCatalogueDifferences(base = root) {
  const { catalogue, problems } = buildPluginCatalogue(base);
  if (problems.length > 0) return problems;
  const { held, unreadable } = readHeldCatalogue(base);
  if (unreadable !== undefined) return [unreadable];

  const format =
    held?.format === catalogue.format
      ? []
      : [`format: the catalogue says ${shown(held?.format)}, this script writes ${catalogue.format}`];
  const heldEntries = new Map((Array.isArray(held?.plugins) ? held.plugins : []).map(entry => [entry?.package, entry]));
  const differences = [
    ...format,
    ...catalogue.plugins.flatMap(entry => entryDifferences(entry, heldEntries.get(entry.package))),
    ...extraEntries(heldEntries, catalogue),
  ];
  // Whatever the entry-by-entry reading cannot name (the order, a key beside
  // `plugins`) still differs from what `write` makes.
  if (differences.length === 0 && !isDeepStrictEqual(held, catalogue)) {
    return [`${CATALOGUE_PATH}: differs from what this script writes (the order of its entries, or a field beside them)`];
  }
  return differences;
}

/**
 * Rebuilds the data file, formatted as the repository's Prettier formats it,
 * so a commit hook leaves it as written. Throws, writing nothing, when the
 * catalogue cannot be made.
 */
export async function writePluginCatalogue(base = root) {
  const { catalogue, problems } = buildPluginCatalogue(base);
  if (problems.length > 0) {
    throw new Error(`the plugin catalogue cannot be made:\n  ${problems.join("\n  ")}`);
  }
  const path = join(base, CATALOGUE_PATH);
  const prettier = await import("prettier");
  const options = (await prettier.resolveConfig(path)) ?? {};
  const text = await prettier.format(JSON.stringify(catalogue), { ...options, filepath: path });
  writeFileSync(path, text);
  return catalogue;
}

/** Runs the check: 0 when the catalogue matches its packages, 1 when it does not. */
export function checkCommand(base = root, { log = console.log, error = console.error } = {}) {
  const differences = pluginCatalogueDifferences(base);
  if (differences.length === 0) {
    log("plugin-catalogue: the catalogue matches its packages");
    return 0;
  }
  for (const difference of differences) error(`plugin-catalogue: ${difference}`);
  // When the catalogue cannot be made at all, `write` refuses the same
  // packages, so the fix starts in them rather than in a rebuild.
  const unbuildable = buildPluginCatalogue(base).problems.length > 0;
  error(
    unbuildable
      ? `plugin-catalogue: fix each package.json named above (or ${SOURCES_PATH}), then run \`pnpm plugins:catalogue write\` and commit ${CATALOGUE_PATH}`
      : `plugin-catalogue: run \`pnpm plugins:catalogue write\` and commit ${CATALOGUE_PATH}`
  );
  return 1;
}

if (isCliEntry(import.meta.url)) {
  const command = process.argv[2];
  if (command === "write") {
    const catalogue = await writePluginCatalogue();
    console.log(`plugin-catalogue: wrote ${catalogue.plugins.length} plugin(s) to ${CATALOGUE_PATH}`);
  } else if (command === "check") {
    process.exitCode = checkCommand();
  } else {
    console.error("usage: node scripts/build-plugin-catalogue.mjs write|check");
    process.exit(64);
  }
}
