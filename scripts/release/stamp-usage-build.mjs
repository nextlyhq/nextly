// The usage-data build stamp: the publish step that writes it, and the checks
// that read it back.
//
// The usage-data sender (`@nextlyhq/telemetry`, bundled into every package that
// sends) sends to Nextly's production PostHog project only from code carrying
// a release's stamp, and to the test project from every other build
// (`packages/telemetry/src/usage/build-stamp.ts`). Every build carries the
// placeholder. `stamp` rewrites it in a package's built files, run as that
// package's `prepublishOnly`: pnpm runs that for `pnpm publish`, which
// `changeset publish` calls, before it packs, and never for `pnpm pack`, so
// only the tarball that reaches npm is stamped. `unstamp`, the package's
// `postpublish`, puts the placeholder back in the files on disk once the
// tarball has gone, so a dry run (`pnpm release:dry-run`, which runs both)
// leaves a checkout's build unreleased.
//
// The release checks read the same marks. Preflight refuses a sending package
// whose publish does not stamp, `check` refuses a build in which a sending
// package carries no placeholder to stamp, before anything is published, and
// verification refuses a published tarball still carrying the placeholder, or
// a sending package's carrying no stamp.
//
//   node ../../scripts/release/stamp-usage-build.mjs stamp     # in a package
//   node ../../scripts/release/stamp-usage-build.mjs unstamp   # in a package
//   node scripts/release/stamp-usage-build.mjs check           # at the root
//
// Exit codes: 0 = done, 1 = refused.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isCliEntry } from "../cli-entry.mjs";

/** What every build carries. */
export const UNRELEASED_STAMP = "nextly-usage-build=unreleased";

/** What a release's publish step writes in its place. */
export const RELEASE_STAMP = "nextly-usage-build=release";

/** The package whose code sends usage data, bundled into each package that sends. */
export const SENDER_PACKAGE = "@nextlyhq/telemetry";

/** The publish scripts every sending package carries. */
export const STAMP_SCRIPTS = {
  prepublishOnly: "node ../../scripts/release/stamp-usage-build.mjs stamp",
  postpublish: "node ../../scripts/release/stamp-usage-build.mjs unstamp",
};

/** Either stamp, as a whole word: the text after `=` ends where a word would. */
const STAMP_PATTERN = /nextly-usage-build=(unreleased|release)(?![\w-])/g;

/** How many of each stamp `text` carries. */
export function countStamps(text) {
  const counts = { unreleased: 0, release: 0 };
  for (const match of text.matchAll(STAMP_PATTERN)) counts[match[1]] += 1;
  return counts;
}

/** The stamps across several files' text, added up. */
function totalStamps(texts) {
  return texts.map(countStamps).reduce(
    (sum, next) => ({
      unreleased: sum.unreleased + next.unreleased,
      release: sum.release + next.release,
    }),
    { unreleased: 0, release: 0 }
  );
}

/** Built JavaScript, the only files the sender's code can be in. */
export function isCodeFile(path) {
  return /\.[cm]?js$/.test(path);
}

/** Every built JavaScript file under `dir`, recursively. */
function codeFilesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && isCodeFile(entry.name))
    .map(entry => join(entry.parentPath, entry.name));
}

/** `text` with every `from` stamp rewritten as `to`, and how many it rewrote. */
export function rewriteStamps(text, from, to) {
  const parts = text.split(from);
  return { text: parts.join(to), count: parts.length - 1 };
}

/**
 * Rewrites one stamp into the other in every built file of the package at
 * `packageDir` (its `dist`), and returns how many it rewrote and the stamps it
 * found before rewriting.
 */
function rewritePackage(packageDir, from, to) {
  const files = codeFilesUnder(join(packageDir, "dist")).map(file => ({
    file,
    text: readFileSync(file, "utf8"),
  }));
  let rewritten = 0;
  for (const { file, text } of files) {
    const result = rewriteStamps(text, from, to);
    if (result.count === 0) continue;
    rewritten += result.count;
    writeFileSync(file, result.text);
  }
  return { rewritten, found: totalStamps(files.map(({ text }) => text)) };
}

/**
 * Stamps the package at `packageDir` as a release. Throws when its build holds
 * neither stamp, since the package would then publish a sender that sends
 * nothing to production, or no sender at all where one is expected. A package
 * already stamped, by an earlier attempt at the same publish, stays stamped.
 */
export function stampPackage(packageDir) {
  const { rewritten, found } = rewritePackage(
    packageDir,
    UNRELEASED_STAMP,
    RELEASE_STAMP
  );
  if (rewritten === 0 && found.release === 0) {
    throw new Error(
      `no usage-data build stamp in ${join(packageDir, "dist")}: build the ` +
        `package first. If it no longer bundles ${SENDER_PACKAGE}, take ` +
        `the stamp scripts out of its package.json and its dependency on it.`
    );
  }
  return rewritten;
}

/** Puts the placeholder back in the package at `packageDir`. */
export function unstampPackage(packageDir) {
  return rewritePackage(packageDir, RELEASE_STAMP, UNRELEASED_STAMP).rewritten;
}

/**
 * The published packages that bundle the sender: those depending on it, in any
 * dependency field. Read from the manifests, so a package that starts bundling
 * the sender joins every check here by declaring it.
 */
export function usageSendingPackages(manifest) {
  return manifest.filter(entry =>
    ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some(
      field => entry.pkg[field]?.[SENDER_PACKAGE] !== undefined
    )
  );
}

/** Sending packages whose publish would not stamp, or not restore, their build. */
export function stampWiringProblems(manifest) {
  const problems = [];
  for (const entry of usageSendingPackages(manifest)) {
    for (const [script, command] of Object.entries(STAMP_SCRIPTS)) {
      const actual = entry.pkg.scripts?.[script];
      if (actual !== command) {
        problems.push({
          name: entry.name,
          reason: `scripts.${script} is ${actual === undefined ? "missing" : JSON.stringify(actual)}, expected ${JSON.stringify(command)}`,
        });
      }
    }
  }
  return problems;
}

/**
 * Sending packages whose build in the workspace has no placeholder to stamp:
 * their publish step would refuse them, after the packages before them in the
 * train were already live.
 */
export function unstampableBuilds(manifest) {
  const problems = [];
  for (const entry of usageSendingPackages(manifest)) {
    let stamps;
    try {
      const found = totalStamps(
        codeFilesUnder(join(entry.dir, "dist")).map(file =>
          readFileSync(file, "utf8")
        )
      );
      stamps = found.unreleased + found.release;
    } catch (error) {
      problems.push({
        name: entry.name,
        reason: `its build could not be read: ${error.message}`,
      });
      continue;
    }
    if (stamps === 0) {
      problems.push({
        name: entry.name,
        reason: "its build carries no usage-data build stamp",
      });
    }
  }
  return problems;
}

/**
 * What is wrong with the stamps in published packages. Each entry is a package's
 * name, whether it bundles the sender, and its tarball's built JavaScript. Any
 * tarball still carrying the placeholder sends its events to the test project;
 * a sending package's carrying no stamp at all sends nothing anywhere.
 */
export function publishedStampProblems(packages) {
  const problems = [];
  for (const { name, sends, files } of packages) {
    const counts = totalStamps(
      files.filter(file => isCodeFile(file.path)).map(file => file.text)
    );
    if (counts.unreleased > 0) {
      problems.push({
        name,
        reason: `published unstamped (${counts.unreleased} placeholder(s)), so its usage data goes to the test project`,
      });
    } else if (sends && counts.release === 0) {
      problems.push({
        name,
        reason: "bundles the usage-data sender but its tarball carries no release stamp",
      });
    }
  }
  return problems;
}

async function main() {
  const command = process.argv[2];
  if (command === "stamp") {
    const count = stampPackage(process.cwd());
    console.error(`stamp-usage-build: stamped ${count} usage-data build stamp(s) as a release`);
    return;
  }
  if (command === "unstamp") {
    const count = unstampPackage(process.cwd());
    console.error(`stamp-usage-build: restored ${count} usage-data build stamp(s) to unreleased`);
    return;
  }
  if (command === "check") {
    const { getReleaseManifest } = await import("./lib.mjs");
    const problems = unstampableBuilds(getReleaseManifest());
    if (problems.length > 0) {
      console.error("stamp-usage-build: these packages' publish step would refuse them:");
      for (const { name, reason } of problems) console.error(`  ${name}: ${reason}`);
      process.exit(1);
    }
    console.error("stamp-usage-build: every sending package's build can be stamped");
    return;
  }
  console.error("usage: stamp-usage-build.mjs stamp|unstamp|check");
  process.exit(64);
}

if (isCliEntry(import.meta.url)) {
  main().catch(error => {
    console.error(`stamp-usage-build: ${error.message}`);
    process.exit(1);
  });
}
