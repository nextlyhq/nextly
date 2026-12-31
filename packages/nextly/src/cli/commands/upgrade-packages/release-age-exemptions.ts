/**
 * Nextly's own entries in pnpm's `minimumReleaseAgeExclude`, brought in line
 * with what an upgrade installed.
 *
 * pnpm 12, installing a release younger than its `minimumReleaseAge`, adds the
 * new version to the exemption already naming the package, beside the old
 * one: `nextly@0.0.2-alpha.95 || 0.0.2-alpha.97`. The old version is no longer
 * installed, so its exemption only widens what may install without the wait.
 * After an upgrade, each exemption naming a Nextly package at exact versions
 * keeps only the versions the new lockfile still installs, as pnpm's own
 * `minimumReleaseAgeExcludePrune` does, and goes where it keeps none.
 *
 * Only those entries change, one line each, written back as they were spelled
 * (indent, quotes, a comment after them). Anything else is left as written:
 * another package's exemption, a bare name or a wildcard (which already cover
 * every version), a negation, a range, and every other setting. The file is
 * edited as lines rather than through a YAML library, so that its comments and
 * layout come back untouched and `nextly` adds no dependency for one list.
 *
 * @module cli/commands/upgrade-packages/release-age-exemptions
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import validVersion from "semver/functions/valid.js";

import { isNextlyPackage } from "./project-packages";

/** The file pnpm reads its settings from, at the root it installs. */
export const PNPM_WORKSPACE_FILE = "pnpm-workspace.yaml";

/** One exemption changed: as it read, and as it reads now (undefined where it went). */
export interface ExemptionChange {
  from: string;
  to: string | undefined;
}

/** The top-level key whose list is edited. */
const LIST_KEY = /^minimumReleaseAgeExclude:\s*(#.*)?$/;
/** The setting that gives each project of a workspace a lockfile of its own. */
const UNSHARED_LOCKFILES =
  /^sharedWorkspaceLockfile:[ \t]*false[ \t]*(#.*)?\r?$/m;
/** A list item: its lead (indent and dash), its value, and a comment after it. */
const ITEM = /^(\s*-\s+)(.*?)(\s+#.*)?$/;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the lockfile installs `name` at a version matching `versionPattern`
 * (a regular expression's source). pnpm's lockfile names
 * each package as `name@version`, quoted where it starts with `@`, and adds
 * its peers in brackets: so the key starts a line's text or follows a quote,
 * and ends at a quote, a colon or a bracket.
 */
function lockfileInstalls(
  lockfile: string,
  name: string,
  versionPattern: string
) {
  return new RegExp(
    `(?:^|[\\s'"])${escaped(name)}@${versionPattern}(?=['":(\\s]|$)`,
    "m"
  ).test(lockfile);
}

/** Any version, as `lockfileInstalls` takes a pattern: a digit, then no key's end. */
const VERSION_PATTERN = `\\d[^'":(\\s]*`;

/** An item's value without its quotes, and the quote it was written with. */
function unquoted(value: string): { text: string; quote: string } {
  const quote = value[0];
  if ((quote === "'" || quote === '"') && value.endsWith(quote)) {
    return { text: value.slice(1, -1), quote };
  }
  return { text: value, quote: "" };
}

/**
 * The entry's package and exact versions, where it names a Nextly package at
 * exact versions only. A scoped name's own `@` is its first character.
 */
function nextlyVersionsOf(
  entry: string
): { name: string; versions: string[] } | undefined {
  const at = entry.indexOf("@", 1);
  if (at <= 0) return undefined;
  const name = entry.slice(0, at);
  if (!isNextlyPackage(name) || /[*?!]/.test(name)) return undefined;
  const versions = entry
    .slice(at + 1)
    .split("||")
    .map(version => version.trim());
  return versions.every(version => validVersion(version) === version)
    ? { name, versions }
    : undefined;
}

/**
 * `workspaceYaml` with each Nextly exemption keeping only the versions
 * `lockfile` installs, and each change made. Text that holds no such entry
 * comes back as it was.
 */
export function withoutGoneNextlyExemptions(
  workspaceYaml: string,
  lockfile: string
): { text: string; changes: ExemptionChange[] } {
  const changes: ExemptionChange[] = [];
  const kept: string[] = [];
  let inList = false;
  for (const written of workspaceYaml.split("\n")) {
    // The list runs from its key to the next key at the left margin.
    if (/^[^\s#-]/.test(written)) inList = LIST_KEY.test(written.trimEnd());
    const rewritten = inList ? rewrittenItem(written, lockfile) : undefined;
    if (rewritten === undefined) {
      kept.push(written);
      continue;
    }
    changes.push(rewritten.change);
    if (rewritten.line !== undefined) kept.push(rewritten.line);
  }
  return { text: kept.join("\n"), changes };
}

/**
 * A line of the list as it reads with only the installed versions kept, the
 * line undefined where none are, or undefined where the line is not a Nextly
 * exemption naming a version the lockfile no longer installs.
 */
function rewrittenItem(
  written: string,
  lockfile: string
): { line: string | undefined; change: ExemptionChange } | undefined {
  // A file saved with Windows line endings keeps them.
  const end = written.endsWith("\r") ? "\r" : "";
  const item = ITEM.exec(end === "" ? written : written.slice(0, -1));
  if (item === null) return undefined;
  const { text, quote } = unquoted(item[2]);
  const entry = nextlyVersionsOf(text);
  if (entry === undefined) return undefined;
  // A package the lockfile does not install at all keeps its exemption: one
  // written ahead of adding a plugin, say, is not the upgrade's to remove.
  if (!lockfileInstalls(lockfile, entry.name, VERSION_PATTERN))
    return undefined;
  const installed = entry.versions.filter(version =>
    lockfileInstalls(lockfile, entry.name, escaped(version))
  );
  if (installed.length === entry.versions.length) return undefined;
  if (installed.length === 0) {
    return { line: undefined, change: { from: text, to: undefined } };
  }
  const now = `${entry.name}@${installed.join(" || ")}`;
  return {
    line: `${item[1]}${quote}${now}${quote}${item[3] ?? ""}${end}`,
    change: { from: text, to: now },
  };
}

/**
 * The workspace file pnpm reads for a project: the nearest one in its folder
 * or a folder above, as pnpm finds its workspace root; where there is none,
 * the one pnpm would create, beside the lockfile at `root`.
 */
export function workspaceFileOf(projectDir: string, root: string): string {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    const file = join(dir, PNPM_WORKSPACE_FILE);
    if (existsSync(file)) return file;
    if (dirname(dir) === dir) return join(root, PNPM_WORKSPACE_FILE);
  }
}

/**
 * `file` with its Nextly exemptions brought in line with `lockfileFile`, or
 * undefined where either is missing or nothing changes. Only where the two
 * share a folder: a workspace whose projects keep lockfiles of their own
 * (`sharedWorkspaceLockfile: false`) has versions this lockfile cannot see,
 * and an exemption one of them still needs must not go.
 */
export function trimmedWorkspaceFile(
  file: string,
  lockfileFile: string
): { file: string; text: string; changes: ExemptionChange[] } | undefined {
  if (dirname(file) !== dirname(lockfileFile)) return undefined;
  if (!existsSync(file) || !existsSync(lockfileFile)) return undefined;
  const settings = readFileSync(file, "utf8");
  // The same holds at the root of such a workspace: its own lockfile does
  // not describe its projects' installs.
  if (UNSHARED_LOCKFILES.test(settings)) return undefined;
  const result = withoutGoneNextlyExemptions(
    settings,
    readFileSync(lockfileFile, "utf8")
  );
  return result.changes.length === 0 ? undefined : { file, ...result };
}

/** How a change reads in the command's output. */
export function describeChange({ from, to }: ExemptionChange): string {
  return to === undefined
    ? `${PNPM_WORKSPACE_FILE}: removed the release-age exemption ${from}, whose versions are no longer installed.`
    : `${PNPM_WORKSPACE_FILE}: the release-age exemption ${from} now names ${to.slice(to.indexOf("@", 1) + 1)} only.`;
}
