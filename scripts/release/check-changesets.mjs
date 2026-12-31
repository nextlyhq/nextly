// Refuses a changeset that does not cover every package in the lockstep group,
// and a `fixed` group that no longer describes the workspace.
//
// The packages version together, so a release advances all of them whatever a
// single changeset lists. What an incomplete one loses is the CHANGELOG: a
// package left out of the frontmatter gets a version bump with no entry
// explaining it, and the note that should have appeared under it is filed only
// under the packages that were named. The release is correct; the record of it
// is not.
//
// Generating the frontmatter from `.changeset/config.json` is not by itself
// enough, because the group grows: a list generated before a package joined it,
// or before the branch merged the commit that added it, is complete against the
// config it was read from and short against the current one. Only a check
// against the config as it stands at build time closes that.
//
// The GROUP is checked too, and against the workspace rather than against
// itself. A checker reading the config as the source of truth cannot see a
// package added under `packages/` and never added to `fixed`, which is the drift
// that makes every changeset written afterwards wrong while each of them passes.
//
// Scoped to the changesets a branch ADDS or EDITS, never the backlog. Several
// hundred are pending on `main`, most written before the group grew, and
// rewriting them to satisfy a rule they predate would put churn in front of
// every reader of the eventual changelog for no gain.
//
// One edit to the backlog is not authorship, and is not judged as it: the one
// Changesets demands when a package leaves the workspace. Given the commit the
// branch is compared with (`--base`), a changeset whose only change is that it
// no longer names a departed package keeps every other check, and is not asked
// to cover a group it predates (`onlyDropsDeparted`).

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import parseChangeset from "@changesets/parse";
import micromatch from "micromatch";

import { getWorkspacePackages } from "./lib.mjs";
import { otherUpgradeStepSpellings } from "./release-notes.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * The bump every changeset uses while the packages are in alpha.
 *
 * A `minor` or `major` here does not just mislabel one entry: the group versions
 * in lockstep, so the largest bump in the release decides the number every
 * package gets, and one mislabelled changeset moves the whole train.
 */
const ALPHA_BUMP = "patch";

/**
 * Whether `fixed` has the shape THIS repository requires, as a list of sentences.
 *
 * Changesets allows several disjoint groups; this repository has exactly one, and
 * the difference is not cosmetic. Flattening answers the same set for one group
 * and for two, so a config split into two groups reads as complete here while the
 * packages no longer version together — the next release can advance one group
 * and leave the other behind, which is precisely the outcome every check below
 * exists to prevent.
 *
 * The other refusals are shape: a flat `["a", "b"]` flattens identically to
 * `[["a", "b"]]` and is refused by the release tooling, and an entry that is not
 * a non-empty string names nothing.
 *
 * Checked here rather than by handing the file to `@changesets/config`, and NOT
 * because that would cost a dependency — the workspace its `parse` needs is
 * resolved a few lines above. Because it would answer a different question.
 * Changesets accepts any number of disjoint groups and objects only to a package
 * appearing in two of them; "exactly one group" is this repository's rule, which
 * upstream will never enforce on its behalf. Delegating the check would silently
 * drop the part that matters most here.
 */
export function fixedGroupShape(config) {
  const groups = config.fixed;
  if (groups === undefined) return [];
  if (!Array.isArray(groups)) {
    return ["`.changeset/config.json`: `fixed` must be an array of arrays."];
  }
  const flat = groups.filter(group => !Array.isArray(group));
  if (flat.length > 0) {
    return [
      ".changeset/config.json: `fixed` must be an array of ARRAYS — a group per " +
        `line, not a flat list of names. Found ${JSON.stringify(flat[0])} where a group was expected.`,
    ];
  }
  if (groups.length > 1) {
    return [
      `.changeset/config.json: \`fixed\` declares ${groups.length} groups. This ` +
        `repository versions every package as ONE group; split into two, a release ` +
        `can advance one and leave the other behind while every changeset still passes.`,
    ];
  }
  const problems = [];
  for (const group of groups) {
    for (const name of group) {
      if (typeof name !== "string" || name === "") {
        problems.push(
          `.changeset/config.json: \`fixed\` holds ${JSON.stringify(name)}, which is not a package name.`
        );
      }
    }
  }
  return problems;
}

/**
 * Every package that must appear in a changeset: the `fixed` group expanded
 * against the workspace.
 *
 * `fixed` accepts patterns as well as names, and the whole group goes to
 * `micromatch` in ONE call — `micromatch(packageNames, group)` — because that is
 * what `@changesets/config` does and the list is not a union of independent
 * patterns. A negated entry only means anything in company: `["**",
 * "!@nextlyhq/builder"]` excludes builder, while evaluating each pattern alone
 * and unioning the results lets `**` put it straight back.
 *
 * A non-negated entry matching nothing is kept as written, so a typo or a
 * departed package is reported by the string an author would search for.
 */
export function lockstepPackages(configText, workspaceNames) {
  const group = (JSON.parse(configText).fixed ?? [])
    .flat()
    .filter(entry => typeof entry === "string");
  if (group.length === 0) return [];
  const matched = micromatch(workspaceNames, group);
  const unmatched = group.filter(
    entry =>
      !entry.startsWith("!") &&
      !workspaceNames.some(name => micromatch.isMatch(name, entry))
  );
  return [...new Set([...matched, ...unmatched])];
}

/**
 * What is wrong with the GROUP itself, as a list of sentences, empty when nothing is.
 *
 * The config is what every changeset is generated from, so a checker that treats
 * it as the source of truth cannot see the one drift that matters most: a pull
 * request adding a package under `packages/` and not adding it to `fixed`. Every
 * changeset in that PR names the old members, passes, and the new package is left
 * behind on the next train — discovered after a version PR has already merged.
 *
 * Compared against `packages/` rather than against the publishable subset,
 * because Changesets versions private workspace packages too unless told
 * otherwise, and four of this group's members are `private: true` build-time
 * config packages. Measuring against "what we publish" would report those four as
 * errors on every run.
 *
 * Checked in BOTH directions, and the second direction has two causes that are
 * NOT the same fault. A name no workspace package answers to is a rename or a
 * deletion the config still believes in, and Changesets refuses the release
 * outright. A name that DOES resolve but sits outside `packages/` is the
 * opposite: the release proceeds, quietly widened. It matters because the group
 * moves every member to the highest version any of them carries, so one package
 * versioned on its own line — an app, a harness — decides the number the whole
 * train takes. Reporting both under one sentence would tell an author the release
 * will fail when it is instead going to succeed at the wrong version.
 */
export function groupMatchesWorkspace(packages, workspace) {
  const problems = [];
  const absent = workspace.underPackagesDir.filter(
    name => !packages.includes(name)
  );
  if (absent.length > 0) {
    problems.push(
      `.changeset/config.json: the \`fixed\` group is missing ${absent.join(", ")}. ` +
        `Every package under packages/ versions with the group; one left out is ` +
        `stranded at an older version by the next release.`
    );
  }
  const outside = packages.filter(
    name =>
      !workspace.underPackagesDir.includes(name) && workspace.all.includes(name)
  );
  if (outside.length > 0) {
    problems.push(
      `.changeset/config.json: the \`fixed\` group reaches ${outside.join(", ")}, ` +
        `which is in the workspace but not under packages/. The group takes the ` +
        `highest version any member carries, so a package versioned on its own ` +
        `line decides the version of the entire release train.`
    );
  }
  const unknown = packages.filter(name => !workspace.all.includes(name));
  if (unknown.length > 0) {
    problems.push(
      `.changeset/config.json: the \`fixed\` group names ${unknown.join(", ")}, ` +
        `which no package in the workspace answers to. Changesets refuses a release ` +
        `on an unknown package in \`fixed\`.`
    );
  }
  return problems;
}

/**
 * The `package: bump` pairs a changeset declares, or `undefined` when Changesets
 * itself would refuse the file.
 *
 * Handed to `@changesets/parse` rather than read here, so that anything this
 * accepts the release accepts, by construction rather than by agreement. A
 * frontmatter grammar has two ways to be wrong and both matter: reading it more
 * STRICTLY than Changesets blocks a compliant pull request over a spelling the
 * release tooling takes (single quotes, quoted bumps, comments), and reading it
 * more LOOSELY lets malformed metadata merge and fail the CI-only release
 * afterwards (`---junk` as a closing delimiter, duplicate keys, inconsistent
 * indentation). Neither margin exists when the same parser decides both.
 *
 * `@changesets/parse` was already in the tree as a transitive dependency of
 * `@changesets/cli`; declaring it changes what resolves, not what is installed.
 *
 * A file it refuses is reported as unreadable rather than as declaring nothing:
 * "no releases" and "every release" are opposite answers, and a missing-package
 * check would score them the same way. That distinction is why the empty case is
 * still called out separately below — `parse` returns an empty release list for a
 * frontmatter that is well-formed and says nothing.
 */
export function declaredReleases(fileText) {
  let parsed;
  try {
    parsed = parseChangeset(fileText);
  } catch {
    return undefined;
  }
  const releases = new Map();
  for (const release of parsed.releases)
    releases.set(release.name, release.type);
  return releases;
}

/**
 * What is wrong with one changeset, as a list of sentences, empty when nothing is.
 *
 * Returns every problem rather than the first, so one push answers all of them.
 * A guard that reports one missing package at a time turns a stale frontmatter
 * into as many build attempts as it has gaps.
 */
export function problemsWith(
  path,
  fileText,
  packages,
  { coverage = true, spelling = true } = {}
) {
  const releases = declaredReleases(fileText);
  if (releases === undefined) {
    return [
      `${path}: the frontmatter is missing or has a line this cannot read. ` +
        `A changeset opens with \`---\`, one \`"package": bump\` per line, and closes with \`---\`.`,
    ];
  }
  if (releases.size === 0) {
    // Well-formed and saying nothing. Reported on its own rather than as "missing
    // all of them", because the cause is different — an empty frontmatter is a
    // changeset someone forgot to fill in, not one generated against an older
    // group — and the fix a reader needs is not the same.
    return [
      `${path}: declares no packages at all. A changeset that releases nothing ` +
        `still consumes a file name and produces no changelog entry.`,
    ];
  }
  const problems = [];
  // `coverage: false` only for a departure edit (`onlyDropsDeparted`), whose
  // packages are the ones it was written with, less one that has left.
  const missing = coverage ? packages.filter(name => !releases.has(name)) : [];
  if (missing.length > 0) {
    problems.push(
      `${path}: missing ${missing.length} of ${packages.length} lockstep packages — ` +
        `${missing.join(", ")}. They version together, so a package left out is bumped ` +
        `with no changelog entry. Generate the list from .changeset/config.json.`
    );
  }
  const unknown = [...releases.keys()].filter(name => !packages.includes(name));
  if (unknown.length > 0) {
    problems.push(
      `${path}: names ${unknown.join(", ")}, which the lockstep group does not contain. ` +
        `A package that has left the group, or a typo, releases nothing.`
    );
  }
  const wrongBump = [...releases.entries()]
    .filter(([, bump]) => bump !== ALPHA_BUMP)
    .map(([name, bump]) => `${name}: ${bump}`);
  if (wrongBump.length > 0) {
    problems.push(
      `${path}: uses a bump other than \`${ALPHA_BUMP}\` (${wrongBump.join(", ")}). ` +
        `The group takes the largest bump in the release, so one of these moves every package.`
    );
  }
  // `spelling: false` for the same files as `coverage: false`: history a
  // prerelease has used and departure edits keep the words they were written
  // with, and holding them to a marker they predate would rewrite the backlog.
  const leads = spelling ? otherUpgradeStepSpellings(fileText) : [];
  if (leads.length > 0) {
    problems.push(
      `${path}: marks an upgrade step as ${leads.map(lead => `"${lead}"`).join(", ")}. ` +
        `Write it as a paragraph starting \`**Compatibility:**\`: the release notes read ` +
        `only that spelling, and put the step first, under "Before you upgrade", where ` +
        `the notes' length limit never cuts it.`
    );
  }
  return problems;
}

/**
 * Whether the edit from `baseText` to `headText` only takes out packages that
 * have left the workspace, and changes nothing else.
 *
 * When a package leaves, Changesets refuses every `.changeset/*.md` still
 * naming it, consumed ones included: `@changesets/assemble-release-plan` checks
 * each file's packages against the workspace BEFORE it sets aside the ones a
 * prerelease already consumed. So the pull request that removes a package has
 * to edit every changeset on disk, most of them written before the group grew
 * to its present size. That edit is one Changesets requires, not a changeset
 * being written, and holding those files to the present group would mean
 * rewriting the backlog to a rule it predates, which this check never asks.
 *
 * Narrow on purpose: the summary is what it was, every package still named
 * keeps its bump, and every name taken out is one no workspace package answers
 * to. An edit that does anything else is judged in full. The summary is
 * compared with each run of whitespace read as one space, because the commit
 * hook runs Prettier over every staged Markdown file, so a departure edit can
 * arrive with a blank line added or taken out and no word changed.
 */
export function onlyDropsDeparted(baseText, headText, workspaceNames) {
  let base;
  let head;
  try {
    base = parseChangeset(baseText);
    head = parseChangeset(headText);
  } catch {
    return false;
  }
  const words = summary => summary.replace(/\s+/g, " ").trim();
  if (words(base.summary) !== words(head.summary)) return false;
  const before = new Map(
    base.releases.map(release => [release.name, release.type])
  );
  if (
    head.releases.some(release => before.get(release.name) !== release.type)
  ) {
    return false;
  }
  const kept = new Set(head.releases.map(release => release.name));
  const dropped = [...before.keys()].filter(name => !kept.has(name));
  return (
    dropped.length > 0 && dropped.every(name => !workspaceNames.includes(name))
  );
}

/**
 * The paths among `paths` whose edit is a departure edit ({@link onlyDropsDeparted}),
 * read against `readBase`, which answers a path's text at the base commit, or
 * `undefined` where the file did not exist there: an added changeset is
 * authorship, whatever it says.
 */
export function departureEdits(paths, readFile, readBase, workspaceNames) {
  return new Set(
    paths.filter(path => {
      const base = readBase(path);
      return (
        base !== undefined &&
        onlyDropsDeparted(base, readFile(path), workspaceNames)
      );
    })
  );
}

/**
 * Every problem: the group's own integrity first, then each changeset against it.
 *
 * The group is checked even when the pull request touches no changeset at all,
 * because the PR that adds a package is often exactly that one — and a stale
 * group makes every later changeset wrong while each of them passes.
 *
 * `notHeldToCoverage` are paths that keep every check but coverage and the
 * upgrade step's spelling: those whose edit only took out a departed package
 * ({@link departureEdits}), and those a prerelease has already used
 * ({@link releasedIn}).
 */
export function checkChangesets(
  paths,
  readFile,
  configText,
  workspace,
  notHeldToCoverage = new Set()
) {
  // Expanded against the WHOLE workspace, which is what Changesets expands
  // against. Narrowing it here to the packages the group is supposed to contain
  // would make a pattern reaching outside `packages/` look like exact coverage.
  const packages = lockstepPackages(configText, workspace.all);
  if (packages.length === 0) {
    // A config with no fixed group would make every check below vacuous, and a
    // guard that passes because it found nothing to check is worse than none.
    return [
      ".changeset/config.json declares no `fixed` group, so nothing here can be checked.",
    ];
  }
  const shape = fixedGroupShape(JSON.parse(configText));
  // Returned alone. Every check below reads the flattened group, and a group
  // whose shape is wrong flattens to something that looks right — so reporting
  // the downstream answers beside it would be reporting answers derived from a
  // reading the release tooling does not share.
  if (shape.length > 0) return shape;
  return [
    ...groupMatchesWorkspace(packages, workspace),
    ...paths.flatMap(path =>
      problemsWith(path, readFile(path), packages, {
        coverage: !notHeldToCoverage.has(path),
        spelling: !notHeldToCoverage.has(path),
      })
    ),
  ];
}

/**
 * Each path's text at the commit `ref`, with no entry for a path that did not
 * exist there. One `git cat-file --batch` answers every path, since a pull
 * request removing a package edits thousands of changesets.
 *
 * A `ref` that does not resolve throws rather than reading as "every file is
 * new": that would judge every departure edit in full, and the failure would
 * read as the changesets' fault rather than the base's.
 *
 * Paths may be absolute, as lint-staged passes them; git names a file at a
 * commit by its path from the top of the repository, with `/` on every
 * platform, so each is asked for in that form and answered under the path it
 * was given.
 */
export function readAtRef(ref, paths, cwd = REPO_ROOT) {
  const resolved = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    { cwd, stdio: "ignore" }
  );
  if (resolved.status !== 0) {
    throw new Error(`--base ${ref} names no commit in this checkout.`);
  }
  if (paths.length === 0) return new Map();
  const fromTop = path =>
    (isAbsolute(path) ? relative(cwd, path) : path).split(sep).join("/");
  const output = execFileSync("git", ["cat-file", "--batch"], {
    cwd,
    input: paths.map(path => `${ref}:${fromTop(path)}\n`).join(""),
    maxBuffer: 1024 * 1024 * 1024,
  });
  return parseCatFileBatch(output, paths);
}

/**
 * `git cat-file --batch` output, one answer per requested path in order: a
 * header `<oid> <type> <size>`, then the object's bytes and a newline, or
 * `<request> missing` when the path did not exist at the ref. Sizes are bytes,
 * so the output is read as a Buffer and only the contents are decoded. Anything
 * that is not a blob is no changeset text, and is left out.
 */
export function parseCatFileBatch(output, paths) {
  const texts = new Map();
  let at = 0;
  for (const path of paths) {
    const end = output.indexOf(0x0a, at);
    if (end === -1) throw new Error(`git cat-file stopped before ${path}.`);
    const header = output.subarray(at, end).toString("utf8");
    at = end + 1;
    const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (match === null) continue;
    const size = Number(match[2]);
    if (match[1] === "blob") {
      texts.set(path, output.subarray(at, at + size).toString("utf8"));
    }
    at += size + 1;
  }
  return texts;
}

/**
 * `--base <ref>` taken out of the arguments: the commit the branch is compared
 * with, which departure edits are read against. Without it every changeset
 * given is judged in full, the strict reading for a hand-run.
 */
export function baseOption(argv) {
  const at = argv.indexOf("--base");
  if (at === -1) return { base: undefined, rest: argv };
  const base = argv[at + 1];
  if (base === undefined || base === "") {
    throw new Error("--base needs the commit the branch is compared with.");
  }
  return { base, rest: [...argv.slice(0, at), ...argv.slice(at + 2)] };
}

/**
 * The changeset files to check: arguments when given, otherwise a newline-separated
 * list on stdin.
 *
 * Passed in rather than discovered, because "which changesets does this branch
 * add" is a question about git that the caller already has to ask, and asking it
 * here would mean this script could only run one way.
 *
 * Stdin is what the workflow uses, and it is the reason the empty case is not a
 * special one: a pipe that produced nothing arrives as an empty string, whereas
 * an empty argument list has to survive shell expansion under `set -u` to get
 * here at all.
 */
/**
 * Whether a path names a file Changesets would READ as a changeset.
 *
 * Copied from `@changesets/read`, whose filter is
 * `!file.startsWith(".") && file.endsWith(".md") && !/^README\.md$/i.test(file)`.
 * Anything else in `.changeset/` is documentation or a helper — a template, a
 * README in any casing — and passing one of those to a frontmatter check rejects
 * ordinary docs as malformed.
 *
 * Applied HERE rather than in the workflow's `grep`, so a hand-run and the build
 * agree about what a changeset is. A shell filter is one caller's answer.
 */
function isChangesetFile(path) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    !name.startsWith(".") && name.endsWith(".md") && !/^README\.md$/i.test(name)
  );
}

export function pathsToCheck(argv, stdinText) {
  const fromArgv = argv.filter(isChangesetFile);
  if (fromArgv.length > 0) return fromArgv;
  return stdinText
    .split("\n")
    .map(line => line.trim())
    .filter(isChangesetFile);
}

/**
 * The paths among `paths` naming a changeset a prerelease has already used,
 * given `.changeset/pre.json`'s text, or null where there is none.
 *
 * In pre mode `changeset version` keeps each changeset it applies and lists its
 * id in `pre.json`; the next prerelease reads only those not listed, so a
 * listed one's bumps decide nothing any more and its changelog entries are
 * already written. Such a file is still READ by every release, though:
 * Changesets checks each file's packages against the workspace before it sets
 * the used ones aside. So a used changeset keeps every check but one, coverage
 * (`checkChangesets`): a branch that merges the default branch after the
 * backlog was edited stages hundreds of them, and the group has often grown
 * since they were written.
 *
 * The same set `@changesets/assemble-release-plan` sets aside when it picks the
 * changesets a release reads: the ids `pre.json` lists, except while leaving
 * pre mode (`exit`), when the stable release is built from every changeset,
 * listed or not, so there each one is held to coverage as before.
 */
export function releasedIn(paths, preText) {
  if (preText === null) return new Set();
  const pre = JSON.parse(preText);
  if (pre.mode === "exit" || !Array.isArray(pre.changesets)) return new Set();
  const used = new Set(pre.changesets);
  return new Set(
    paths.filter(path => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      return used.has(name.slice(0, -".md".length));
    })
  );
}

/** `.changeset/pre.json`'s text, or null outside pre mode, where it is absent. */
function readPreState() {
  const file = resolve(REPO_ROOT, ".changeset", "pre.json");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/**
 * Everything piped in, as text.
 *
 * Streamed rather than read with `readFileSync(0)`. A pipe can be open and
 * momentarily empty, and the synchronous read answers that with `EAGAIN` instead
 * of waiting — which fails whenever the process on the other side is a shade
 * slower than this one, and passes when it is not. A guard that depends on
 * scheduling is worse than no guard.
 *
 * A terminal is not read at all: a hand-run with no arguments would otherwise
 * wait forever for input nobody is going to type.
 */
async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv) {
  const { base, rest } = baseOption(argv);
  // Stdin is read only when no argument names a file. A caller passing files
  // (the commit hook does) may leave stdin open and never write to it, as a
  // background shell does, and waiting for its end there never returns.
  const paths =
    rest.length > 0
      ? pathsToCheck(rest, "")
      : pathsToCheck([], await readStdin());
  const readFile = path => readFileSync(resolve(REPO_ROOT, path), "utf8");
  const workspace = getWorkspacePackages();
  // Read at the base only when one is given: without it every changeset is
  // judged in full, coverage included.
  const atBase = base === undefined ? new Map() : readAtRef(base, paths);
  const departures = departureEdits(
    paths,
    readFile,
    path => atBase.get(path),
    workspace.all
  );
  const released = releasedIn(paths, readPreState());
  // No early return on an empty list. The group's own integrity still has to be
  // checked, and the pull request that adds a package is often the one that
  // touches no changeset at all.
  const problems = checkChangesets(
    paths,
    readFile,
    readFileSync(resolve(REPO_ROOT, ".changeset", "config.json"), "utf8"),
    workspace,
    new Set([...departures, ...released])
  );
  if (problems.length === 0) {
    // Departure edits and released changesets counted apart, so a clean run
    // says how many files were held to coverage and how many were not.
    const covered = paths.filter(
      path => !departures.has(path) && !released.has(path)
    ).length;
    const apart = [
      ...(departures.size > 0
        ? [
            `${departures.size} only stopped naming a package that left the workspace`,
          ]
        : []),
      ...(released.size > 0
        ? [`${released.size} a prerelease already used`]
        : []),
    ];
    console.log(
      paths.length === 0
        ? "No changesets added or edited; the lockstep group matches the workspace."
        : apart.length === 0
          ? `Checked ${paths.length} changeset(s): all cover the group.`
          : `Checked ${paths.length} changeset(s): ${covered} cover the group, and ${apart.join(", and ")}.`
    );
    return 0;
  }
  for (const problem of problems) console.error(`✖ ${problem}`);
  return 1;
}

// Only when run directly, so the exported helpers stay importable from a test.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
