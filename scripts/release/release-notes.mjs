// Builds the body of the consolidated GitHub Release for a lockstep train.
//
// Every publishable package shares one version through the Changesets `fixed`
// group, so a single changeset is written verbatim into every changelog it
// covers. Concatenating whole changelog sections therefore repeats the same
// human-authored prose once per package and adds a block of generated
// "Updated dependencies" bumps on top of it, which is how a release body
// reached 349k characters against GitHub's 125,000-character ceiling and
// failed the release step outright.
//
// The notes are instead the union of the distinct entries across the train:
// each changeset appears once, dependency bumps are dropped, and the result is
// capped below the API limit so long notes are truncated rather than fatal.
//
// An entry holding a paragraph that starts `**Compatibility:**` carries a step
// someone upgrading must take. Those entries open the notes, under "Before you
// upgrade", and the cap never cuts one: it drops ordinary entries first, then
// the rest of each step's entry, and when even the steps cannot all fit it
// names the ones left over and links each to its place in the changelog. A cut
// that took a step with it once left a release page without the command a
// production upgrade needed.
//
// Usage: node scripts/release/release-notes.mjs [--version <semver>]
//                                               [--max-length <chars>]

import { existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { getReleaseManifest, REPO_ROOT } from "./lib.mjs";

// GitHub rejects a release body over 125,000 characters with a 422. Sitting on
// the exact limit leaves no room for the truncation marker itself, so cap lower
// and let the marker fit inside the remaining margin.
export const MAX_BODY_LENGTH = 120000;

/** Change-type headings in the order a reader expects to meet them. */
const HEADING_ORDER = ["Major Changes", "Minor Changes", "Patch Changes"];

/**
 * The body of one version's section of a changelog: everything between
 * `## <version>` and the next `## ` heading. Returns an empty string when the
 * version has no section, which is the normal state for a package that was not
 * part of that train.
 */
export function extractVersionSection(changelog, version) {
  const wanted = `## ${version}`;
  const lines = changelog.split("\n");
  const collected = [];
  let inside = false;

  for (const line of lines) {
    if (!inside) {
      if (line.trim() === wanted) inside = true;
      continue;
    }
    if (line.startsWith("## ")) break;
    collected.push(line);
  }

  return collected.join("\n").trim();
}

/**
 * Splits a changelog section into its individual entries, each tagged with the
 * change-type heading it sits under.
 *
 * An entry starts at a top-level `- ` bullet and runs until the next one, so
 * the indented continuation lines of a multi-paragraph changeset stay attached
 * to it. Nested bullets (the `  - pkg@version` lines a dependency bump writes)
 * are indented and therefore never start a new entry, which is what keeps a
 * genuine entry sitting directly after one from being swallowed or split.
 */
export function parseChangelogSection(section) {
  const entries = [];
  let heading = null;
  let current = null;

  const flush = () => {
    if (!current) return;
    const text = current.lines.join("\n").replace(/\s+$/, "");
    if (text.length > 0) entries.push({ heading: current.heading, text });
    current = null;
  };

  for (const line of section.split("\n")) {
    const headingMatch = /^#{2,4}\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      flush();
      heading = headingMatch[1];
      continue;
    }

    if (line.startsWith("- ")) {
      flush();
      current = { heading, lines: [line] };
      continue;
    }

    if (current) current.lines.push(line);
  }

  flush();
  return entries;
}

/**
 * Whether an entry is a generated dependency bump rather than authored prose.
 *
 * Changesets writes one of these into every package in the fixed group on every
 * train, listing the sibling versions that moved. In a lockstep repo that is
 * always "all of them", so the block carries no information and accounts for
 * most of the volume. The prefix is only honoured at the very start of the
 * entry so prose that merely mentions updating dependencies is kept.
 */
export function isDependencyBumpEntry(text) {
  return /^-\s+Updated dependencies\b/.test(text);
}

/**
 * What opens an upgrade step. A paragraph starting with it, once indentation
 * is set aside, is the step; the word anywhere else is ordinary text.
 */
export const UPGRADE_STEP_MARKER = "**Compatibility:**";

/**
 * The paragraphs of a text, split at blank lines. Each loses the indentation
 * its first line has, from every line, so a changelog entry's continuation
 * paragraph (indented under its bullet) reads as written in the changeset and
 * a list nested inside it keeps its own nesting.
 */
function paragraphsOf(text) {
  return text
    .split(/\n[ \t]*\n/)
    .map(paragraph => {
      const lines = paragraph.split("\n");
      const indent = /^[ \t]*/.exec(lines[0])[0].length;
      return lines
        .map(line =>
          line.slice(Math.min(indent, /^[ \t]*/.exec(line)[0].length))
        )
        .join("\n")
        .trimEnd();
    })
    .filter(paragraph => paragraph.length > 0);
}

/** A Markdown link, as the changelog writer renders a pull request, commit or user. */
const LINK = String.raw`\[[^\]\n]*\]\([^)\s]*\)`;

/**
 * What the changelog writer (`@changesets/changelog-github`) puts before a
 * changeset's first line: the bullet, then, where it has them, the pull
 * request's link, the commit's link and `Thanks <users>!`, then ` - `. Only
 * that shape counts, so a summary whose own words come first never has its
 * later text read as the start of a paragraph.
 */
const ENTRY_LEAD = new RegExp(
  String.raw`^-(?:(?: ${LINK}| Thanks ${LINK}(?:, ${LINK})*!)+ -)? `
);

/**
 * The upgrade step a changelog entry or a changeset carries: every paragraph
 * that starts with {@link UPGRADE_STEP_MARKER}, in order, or `null` when it
 * carries none.
 *
 * A changeset that opens with its step has that paragraph written onto the
 * entry's bullet, after its links and attribution, so an entry's first
 * paragraph is read from past that lead. Any later paragraph, a list item
 * among them, is read as it stands.
 */
export function upgradeStepOf(text) {
  const steps = paragraphsOf(text)
    .map((paragraph, index) =>
      index === 0 ? paragraph.replace(ENTRY_LEAD, "") : paragraph
    )
    .filter(paragraph => paragraph.startsWith(UPGRADE_STEP_MARKER));
  return steps.length === 0 ? null : steps.join("\n\n");
}

/** The most characters of a misspelt lead a refusal quotes. */
const QUOTED_LEAD_LENGTH = 60;

/**
 * The places a text marks an upgrade step in a spelling {@link upgradeStepOf}
 * does not read, each quoted from its first line; empty when there are none.
 *
 * Three spellings count: a heading naming compatibility (which the changelog
 * would also read as a heading of its own, splitting the entry); a paragraph
 * opening in bold that names it some other way than the marker, such as
 * `**Compatibility.**`, `**Compatibility: the whole sentence**` or
 * `**For plugin authors (compatibility):**`; and a paragraph opening with the
 * word as a plain label, `Compatibility:`, the marker without its bold. Each
 * would print the step as an ordinary entry, one the cap may drop. The word
 * anywhere else is prose.
 */
export function otherUpgradeStepSpellings(text) {
  const leads = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (/^#{1,6}\s/.test(trimmed) && /compatib/i.test(trimmed)) {
      leads.push(trimmed);
    }
  }
  for (const paragraph of paragraphsOf(text)) {
    if (paragraph.startsWith(UPGRADE_STEP_MARKER)) continue;
    const bold = /^(\*\*|__)([\s\S]+?)\1/.exec(paragraph);
    const plain = /^compatib\w*\s*[:.—–-]/i.test(paragraph);
    if ((bold && /compatib/i.test(bold[2])) || plain) {
      leads.push(paragraph.split("\n")[0]);
    }
  }
  return leads.map(lead =>
    lead.length <= QUOTED_LEAD_LENGTH
      ? lead
      : `${lead.slice(0, QUOTED_LEAD_LENGTH)}…`
  );
}

/** Comparison key that ignores whitespace differences between changelog copies. */
function dedupeKey(heading, text) {
  return `${heading ?? ""}\n${text.replace(/\s+/g, " ").trim()}`;
}

/**
 * The distinct authored entries across every package in the train, in
 * first-seen order. Packages sharing a changeset produce byte-identical
 * entries, so the first copy encountered stands for all of them, and the
 * package it was found in (`packageName`, `packageDir`) is where a link to it
 * points.
 */
export function collectUniqueEntries(packages, version) {
  const seen = new Set();
  const entries = [];

  for (const pkg of packages) {
    const section = extractVersionSection(pkg.changelog ?? "", version);
    if (!section) continue;

    for (const entry of parseChangelogSection(section)) {
      if (isDependencyBumpEntry(entry.text)) continue;

      const key = dedupeKey(entry.heading, entry.text);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ ...entry, packageName: pkg.name, packageDir: pkg.dir });
    }
  }

  return entries;
}

/** Groups entries under their change-type heading, known headings first. */
function groupByHeading(entries) {
  const groups = new Map();

  for (const entry of entries) {
    const heading = entry.heading ?? "Changes";
    if (!groups.has(heading)) groups.set(heading, []);
    groups.get(heading).push(entry.text);
  }

  return [...groups.entries()].sort((a, b) => {
    const rankA = HEADING_ORDER.indexOf(a[0]);
    const rankB = HEADING_ORDER.indexOf(b[0]);
    if (rankA === rankB) return 0;
    if (rankA === -1) return 1;
    if (rankB === -1) return -1;
    return rankA - rankB;
  });
}

/** What joins two blocks of the body. */
const SEPARATOR = "\n\n";

/**
 * Trims a body to `maxLength` at a block boundary, appending `marker` so the
 * reader knows detail is missing.
 *
 * `head` and `tail` are the parts of the body that must outlive truncation, so
 * their rendered size and the separators that attach them are reserved out of
 * the budget before a single `block` is measured. Dropping blocks from the end
 * without that reservation would take the tail with them, since it sits after
 * every block that can be dropped. With an empty `head`, every block, the
 * intro included, may go.
 *
 * The final hard slice is a backstop for the degenerate case where the marker
 * and the reserved parts together already exceed the whole budget: the step
 * must never hand GitHub a body it will reject, and a bounded slice terminates
 * where shedding more blocks cannot.
 */
function fitWithinLimit(head, blocks, tail, marker, maxLength) {
  const joined = [...head, ...blocks, ...tail].join(SEPARATOR);
  if (joined.length <= maxLength) return joined;

  const fixed = [...head, marker, ...tail].join(SEPARATOR).length;
  const kept = [];
  let used = fixed;

  for (const block of blocks) {
    const cost = block.length + SEPARATOR.length;
    if (used + cost > maxLength) break;
    kept.push(block);
    used += cost;
  }

  const truncated = [...head, ...kept, marker, ...tail].join(SEPARATOR);
  return truncated.length <= maxLength
    ? truncated
    : truncated.slice(0, maxLength);
}

/** The heading the upgrade steps sit under, ahead of every other change. */
const BEFORE_YOU_UPGRADE = "## Before you upgrade";

/** The most characters of a step's first sentence its name in the notes keeps. */
const STEP_NAME_LENGTH = 160;

/**
 * The anchor GitHub gives a changelog's `## <version>` heading: lower case,
 * with every character but letters, digits, spaces, `-` and `_` dropped and
 * spaces turned to `-`, so `0.0.2-alpha.43` is `002-alpha43`.
 */
function headingAnchor(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}

/**
 * The first sentence of an upgrade step, without its marker, to name the step
 * by when it does not fit. A sentence longer than {@link STEP_NAME_LENGTH}
 * stops at the last whole word before it. A name is a pointer to the step,
 * never a cut copy of it: the step itself is either in the notes whole or
 * reached through the link beside its name.
 */
function stepName(step) {
  const firstLine = step
    .slice(UPGRADE_STEP_MARKER.length)
    .trim()
    .split("\n")[0];
  const sentence = /^.*?[.!?](?=\s|$)/.exec(firstLine)?.[0] ?? firstLine;
  if (sentence.length <= STEP_NAME_LENGTH) return sentence;
  const cut = sentence.slice(0, STEP_NAME_LENGTH);
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > 0 ? cut.slice(0, lastSpace) : cut}…`;
}

/**
 * The release body for one lockstep version.
 *
 * `packages` are `{ name, dir, changelog }` taken from the release manifest,
 * not from the publish step's output: a recovery run publishes only the
 * stragglers, and notes built from that would describe a three-package release.
 * `dir` is the package's folder from the repository root, where a link to an
 * entry in its changelog points; without it the link goes to the tag.
 *
 * Entries with an upgrade step come first, under "Before you upgrade". To fit
 * the limit the body gives up, in order: ordinary entries from the end; then
 * the rest of each step's entry, keeping its step paragraphs and linking to
 * the changelogs for the whole; then, when the step paragraphs alone do not
 * fit, the paragraphs from the last one, each named with a link in its place
 * and the body opening with a line that says so. A step is never cut part-way.
 */
export function buildReleaseNotes({
  version,
  packages,
  repoUrl,
  maxLength = MAX_BODY_LENGTH,
}) {
  const tag = `v${version}`;
  const tagUrl = `${repoUrl}/tree/${tag}`;
  const entries = collectUniqueEntries(packages, version).map(entry => ({
    ...entry,
    step: upgradeStepOf(entry.text),
  }));
  const steps = entries.filter(entry => entry.step !== null);
  const ordinary = entries.filter(entry => entry.step === null);

  const intro =
    `Released ${packages.length} packages at \`${version}\` in lockstep. ` +
    `Every package below ships at this version.`;

  const changes = [];
  if (entries.length === 0) {
    changes.push(
      "## What's changed",
      `No changelog entries were recorded for \`${version}\`. ` +
        `See the \`CHANGELOG.md\` files at [${tag}](${tagUrl}).`
    );
  } else if (ordinary.length > 0) {
    changes.push("## What's changed");
    for (const [heading, texts] of groupByHeading(ordinary)) {
      changes.push(`### ${heading}`);
      changes.push(...texts);
    }
  }

  // The inventory is the one section a reader cannot rebuild from the entries,
  // and the intro promises it, so it is held apart from the blocks truncation
  // may drop and is instead reserved out of the budget.
  const tail = [
    "## Packages",
    packages.map(pkg => `- \`${pkg.name}\``).join("\n"),
  ];

  const marker =
    `> Notes truncated to stay within GitHub's release body limit. ` +
    `The complete changelog for every package is in its \`CHANGELOG.md\` at ` +
    `[${tag}](${tagUrl}).`;

  if (steps.length === 0) {
    return fitWithinLimit([], [intro, ...changes], tail, marker, maxLength);
  }

  // Every step entry whole, with as many ordinary entries as fit after them.
  const head = [intro, BEFORE_YOU_UPGRADE, ...steps.map(entry => entry.text)];
  const everything = [...head, ...changes, ...tail].join(SEPARATOR);
  if (
    everything.length <= maxLength ||
    [...head, marker, ...tail].join(SEPARATOR).length <= maxLength
  ) {
    return fitWithinLimit(head, changes, tail, marker, maxLength);
  }

  // Every step's paragraphs whole, and the rest of each entry left to the
  // changelogs.
  const stepsOnly = [
    intro,
    BEFORE_YOU_UPGRADE,
    `> Only the upgrade steps fit within GitHub's release body limit. Each ` +
      `change in full, and every other change, is in the \`CHANGELOG.md\` ` +
      `files at [${tag}](${tagUrl}).`,
    ...steps.map(entry => entry.step),
    ...tail,
  ].join(SEPARATOR);
  if (stepsOnly.length <= maxLength) return stepsOnly;

  // As many whole step paragraphs as fit, in order, and a name and a link for
  // each of the rest.
  const anchor = headingAnchor(version);
  const named = entry => {
    const link = entry.packageDir
      ? `${repoUrl}/blob/${tag}/${entry.packageDir}/CHANGELOG.md#${anchor}`
      : tagUrl;
    return `- \`${entry.packageName}\`: ${stepName(entry.step)} ([changelog](${link}))`;
  };
  const opening =
    `> Some upgrade steps are only in the changelog: the ones that did not ` +
    `fit are named at the end of "Before you upgrade", each with a link to ` +
    `it. Every change is in the \`CHANGELOG.md\` files at [${tag}](${tagUrl}).`;
  let body = "";
  for (let whole = steps.length - 1; whole >= 0; whole -= 1) {
    body = [
      opening,
      intro,
      BEFORE_YOU_UPGRADE,
      ...steps.slice(0, whole).map(entry => entry.step),
      steps.slice(whole).map(named).join("\n"),
      ...tail,
    ].join(SEPARATOR);
    if (body.length <= maxLength) return body;
  }
  // Even every step named does not fit: the bounded slice keeps the body
  // within the limit, as for any other degenerate cap.
  return body.slice(0, maxLength);
}

/**
 * Repository the tag links should point at. Actions supplies
 * `GITHUB_REPOSITORY`; the Changesets changelog config carries the same value
 * for local runs, so neither path hardcodes the slug.
 */
function resolveRepoUrl() {
  const fromEnv = process.env.GITHUB_REPOSITORY;
  if (fromEnv) return `https://github.com/${fromEnv}`;

  const configPath = join(REPO_ROOT, ".changeset", "config.json");
  if (existsSync(configPath)) {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const repo = Array.isArray(config.changelog)
      ? config.changelog[1]?.repo
      : undefined;
    if (repo) return `https://github.com/${repo}`;
  }

  throw new Error(
    "cannot resolve the repository: set GITHUB_REPOSITORY or add changelog.repo to .changeset/config.json"
  );
}

/** Reads a flag's value from argv, or `undefined` when it is absent. */
function readOption(argv, flag) {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function main() {
  const argv = process.argv.slice(2);
  const manifest = getReleaseManifest();

  if (manifest.length === 0) {
    throw new Error("release manifest is empty: nothing to write notes for");
  }

  const version = readOption(argv, "--version") ?? manifest[0].version;

  const rawMaxLength = readOption(argv, "--max-length");
  const maxLength =
    rawMaxLength === undefined ? MAX_BODY_LENGTH : Number(rawMaxLength);
  if (!Number.isInteger(maxLength) || maxLength <= 0) {
    throw new Error(
      `--max-length must be a positive integer, got ${rawMaxLength}`
    );
  }

  const packages = manifest.map(entry => {
    const changelogPath = join(entry.dir, "CHANGELOG.md");
    return {
      name: entry.name,
      dir: relative(REPO_ROOT, entry.dir).split(sep).join("/"),
      changelog: existsSync(changelogPath)
        ? readFileSync(changelogPath, "utf8")
        : "",
    };
  });

  process.stdout.write(
    `${buildReleaseNotes({
      version,
      packages,
      repoUrl: resolveRepoUrl(),
      maxLength,
    })}\n`
  );
}

// Only run when invoked directly, so the exported helpers stay importable from
// tests without producing output.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    console.error(`release notes failed: ${error.message}`);
    process.exit(1);
  }
}
