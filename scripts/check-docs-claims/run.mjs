/**
 * Running every check, and writing the repairs a run recorded.
 *
 * The tracked files every check reads, the per-line digest the allowlist keys
 * an exemption by, `runChecks`, which reads the repository once and runs each
 * check against it, and `applyRepairs`, which writes the repairs back to
 * front and refuses a mismatch. Part of `scripts/check-docs-claims.mjs`,
 * which re-exports it.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { RETIRED_CATEGORY } from "../retired-category.mjs";

import {
  CATEGORY_SURFACES,
  CONTEXT7_CONFIG,
  CORE_PACKAGE,
  context7Findings,
  readContext7Config,
  retiredKeywords,
} from "./category.mjs";
import { documentedKeyPrefix } from "./key-prefix.mjs";
import {
  HEX_REF,
  REPO_LINK,
  internalLinks,
  listRemoteRefs,
  makeCommitProbe,
  metaReachability,
  pluginRouteMount,
  splitRefAndPath,
} from "./links.mjs";
import { publishedPackages, readmeSkeleton } from "./packages.mjs";
import {
  BARE_VISUAL_BUILDER,
  FORBIDDEN_PHRASES,
  refusedClaims,
} from "./phrases.mjs";
import { proseFiles, proseParagraphs } from "./prose.mjs";

/**
 * Files come from git's index, not from a directory walk.
 *
 * A walk reads whatever is on disk, and what is on disk differs per machine: `.internal-docs/`
 * is gitignored and present in some checkouts, so the same commit reported 0 findings in a fresh
 * worktree and 33 in a working clone. Extending an ignore list cannot close that — the next
 * ignored directory reopens it. Tracked-ness is the property that actually distinguishes
 * authored content from whatever a build or a local habit left behind, and it is the same
 * choice `check-comment-convention.mjs` makes for the same reason.
 */
function trackedFiles(repoRoot) {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], {
      cwd: repoRoot,
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
    });
    return out.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

/** Matches `digestOffences` in check-comment-convention.mjs so the two allowlists read alike. */
export function digestLine(line) {
  return createHash("sha256")
    .update(line.trim().replace(/\s+/g, " "))
    .digest("hex")
    .slice(0, 16);
}

export async function runChecks({
  repoRoot,
  allowlist = {},
  remoteRefs,
  hasLocalCommit,
  files,
  // Present only when a caller intends to repair. Absent, every check behaves
  // exactly as it did, so reporting is never changed by the ability to fix.
  repairs,
}) {
  const findings = [];
  const unverifiable = [];
  const tracked = files ?? trackedFiles(repoRoot);
  if (tracked === null) {
    throw new Error(
      `cannot list tracked files in ${repoRoot}; this check reads git's index, not the filesystem`
    );
  }
  const refs = remoteRefs === undefined ? listRemoteRefs(repoRoot) : remoteRefs;
  const commitPresent = hasLocalCommit ?? makeCommitProbe(repoRoot);

  /**
   * An exemption covers ONE claim, not one file.
   *
   * Keying only by path would silence every line in an exempt file, so an accurate "coming soon"
   * on one line would also let an inaccurate one elsewhere in the same file through — a
   * file-wide bypass wearing the shape of a single exception. Digests are per-line and match
   * `comment-convention-allowlist.json`.
   */
  /**
   * An exemption is spent, not held. `count` says how many occurrences in a file an entry
   * excuses, and it was carried in the allowlist and read by nobody: one entry excused every
   * duplicate of its line, so a second copy of an allowlisted claim could be added anywhere in
   * the same file and inherit permission granted to the first. The declared number is now the
   * budget, and going over it reports the surplus rather than absorbing it.
   *
   * Absent, it falls back to the number of digests, which is what a one-line-per-digest entry
   * means and what every entry written so far says.
   */
  const exemption = check => {
    const forCheck = allowlist[check] ?? {};
    const byPath = new Map();
    // Both sides in POSIX form. The allowlist is written with "/" and git hands
    // callers the same, but a caller deriving a path with `relative()` gets a
    // backslash on Windows, and a key that does not match reads as "not exempt"
    // rather than as an error.
    const posix = value => value.split(sep).join("/");
    for (const [path, entry] of Object.entries(forCheck)) {
      const digests = entry.digests ?? [];
      byPath.set(posix(path), {
        digests: new Set(digests),
        budget: entry.count ?? digests.length,
        spent: 0,
        reported: false,
      });
    }
    return (relPath, line) => {
      const entry = byPath.get(posix(relPath));
      if (!entry || !entry.digests.has(digestLine(line))) return false;
      entry.spent += 1;
      if (entry.spent <= entry.budget) return true;
      // Said once per file. The surplus occurrences are each reported by the check that found
      // them, and repeating this beside every one of them would bury that.
      if (!entry.reported) {
        entry.reported = true;
        findings.push({
          check: "allowlist-count-exceeded",
          file: posix(relPath),
          line: null,
          message: `the "${check}" entry allows ${String(entry.budget)} occurrence(s) and the file has more; raise the count with a reason, or fix the extra one`,
        });
      }
      return false;
    };
  };

  // --- readme-present + root-readme-lists-package ---
  const packages = publishedPackages(repoRoot, findings);
  const rootReadmePath = join(repoRoot, "README.md");
  const rootReadme = existsSync(rootReadmePath)
    ? readFileSync(rootReadmePath, "utf-8")
    : null;

  if (rootReadme === null && packages.length > 0) {
    // Treating the root README as optional let the whole root-readme check disappear the moment
    // the file did. This job is the guard for exactly that file.
    findings.push({
      check: "root-readme-present",
      file: "README.md",
      line: null,
      message: `absent, but ${packages.length} package(s) are published and must be listed in it`,
    });
  }

  for (const pkg of packages) {
    if (!existsSync(join(pkg.dir, "README.md"))) {
      findings.push({
        check: "readme-present",
        file: relative(repoRoot, join(pkg.dir, "README.md")),
        line: null,
        message: `${pkg.name} is published but has no README, so its npm page is blank`,
      });
    }
    if (rootReadme !== null && !rootReadme.includes(pkg.name)) {
      findings.push({
        check: "root-readme-lists-package",
        file: "README.md",
        line: null,
        message: `${pkg.name} is published but is not named in the root README`,
      });
    }
  }

  // --- the category these files state ---
  //
  // Read through `renderedProse`, the same view the README skeleton check uses,
  // so a fenced example or a commented-out block is not mistaken for the
  // project describing itself. No line number: these are whole documents making
  // a claim, and the file is the useful thing to name, which is how the other
  // document-level checks here report.
  //
  // Four Markdown forms are knowingly not handled, each counted across these
  // six files and found zero times: a fence inside a quotation, code indented
  // by four spaces, a code span closing on a shorter backtick run, and a
  // shortcut reference link resolved against a `[label]:` definition. The first
  // three would be a false report and the allowlist answers those; the last is
  // a missed one. Resolving any of them means reading Markdown properly rather
  // than reading what it renders, which is the depth this check exists without.
  const categoryExempt = exemption("retired-category");
  const trackedSet = new Set(tracked);
  for (const rel of CATEGORY_SURFACES) {
    if (!trackedSet.has(rel)) continue;
    let text;
    try {
      text = readFileSync(join(repoRoot, rel), "utf-8");
    } catch {
      continue;
    }
    for (const paragraph of proseParagraphs(text, { mdx: rel.endsWith(".mdx") })) {
      if (!RETIRED_CATEGORY.test(paragraph) || categoryExempt(rel, paragraph)) continue;
      findings.push({
        check: "retired-category",
        file: rel,
        line: null,
        message: `"app framework" — the category is "open-source Next.js CMS"; say what this is for`,
      });
      break;
    }
  }

  // A published description is read on npm rather than here and says the same
  // thing about the same product, so it is a category surface too.
  //
  // Keywords are deliberately not read here. `retired-category-keyword` owns
  // them, and one field answered by two checks reports the same manifest twice
  // under two names while letting the two patterns drift apart.
  //
  // Taken from the list `publishedPackages` already parsed. Enumerating the
  // manifests again here would be a second answer to "which packages ship",
  // free to disagree with the first.
  for (const pkg of packages) {
    const rel = relative(repoRoot, join(pkg.dir, "package.json")).split(sep).join("/");
    const { description } = pkg.json;
    if (typeof description !== "string") continue;
    if (!RETIRED_CATEGORY.test(description) || categoryExempt(rel, description)) continue;
    findings.push({
      check: "retired-category",
      file: rel,
      line: null,
      message: `"app framework" — the category is "open-source Next.js CMS"; say what this is for`,
    });
  }

  // `context7.json` tells an indexer what the project is, in one sentence an
  // agent reads before any page. It is a category surface like the npm
  // description, and it is held to the SAME sentence as the core package's
  // rather than checked on its own: two sentences saying what Nextly is, in
  // two files nobody reads together, is how the second one was still calling
  // this an app framework months after the first stopped.
  //
  // Held whether or not the file is there: a configuration that is deleted or
  // never tracked is an indexer left to guess, and a check that skipped it
  // would report that as clean.
  {
    const core = packages.find(pkg => pkg.json.name === CORE_PACKAGE);
    const finding = context7Findings(
      trackedSet.has(CONTEXT7_CONFIG)
        ? readContext7Config(join(repoRoot, CONTEXT7_CONFIG))
        : undefined,
      core?.json.description
    );
    if (finding) findings.push(finding);
  }

  // --- per-line prose checks ---
  const phraseExempt = exemption("forbidden-status-phrase");
  const namingExempt = exemption("naming-rule");
  const linkExempt = exemption("dead-branch-link");

  for (const rel of proseFiles(tracked)) {
    let text;
    try {
      text = readFileSync(join(repoRoot, rel), "utf-8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    const isProse = rel.endsWith(".md") || rel.endsWith(".mdx");
    const isChangeset = rel.startsWith(".changeset/");

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lower = line.toLowerCase();

      // Prose only, and never a changeset. A "Coming soon" badge in admin UI or an API
      // placeholder string is a fact about the running product, not a claim about what the
      // project ships; and a changeset routinely QUOTES the false claim a change removed,
      // which reads identically to making one. The naming rule still applies to changesets,
      // because they become CHANGELOG entries and the product's name has one spelling.
      if (isProse && !isChangeset && !phraseExempt(rel, line)) {
        for (const phrase of FORBIDDEN_PHRASES) {
          if (lower.includes(phrase)) {
            findings.push({
              check: "forbidden-status-phrase",
              file: rel,
              line: i + 1,
              message: `"${phrase}" — say what ships today, or allowlist this line if it is accurate`,
            });
            break;
          }
        }
      }

      if (!namingExempt(rel, line)) {
        BARE_VISUAL_BUILDER.lastIndex = 0;
        if (BARE_VISUAL_BUILDER.test(line)) {
          findings.push({
            check: "naming-rule",
            file: rel,
            line: i + 1,
            message: `bare "Visual Builder" — write "Visual Schema Builder" or "Visual Page Builder"`,
          });
        }
      }

      if (!linkExempt(rel, line)) {
        REPO_LINK.lastIndex = 0;
        let match;
        while ((match = REPO_LINK.exec(line)) !== null) {
          if (refs === null) {
            unverifiable.push({
              check: "dead-branch-link",
              file: rel,
              line: i + 1,
              ref: match[1],
            });
            continue;
          }
          const split = splitRefAndPath(match[1], refs);
          if (split === null || split.resolved) continue;

          if (HEX_REF.test(split.ref)) {
            // A pinned commit. `ls-remote` cannot be asked about an arbitrary sha, and a shallow
            // clone may not hold the object, so a miss is unverifiable rather than dead.
            if (!commitPresent(split.ref)) {
              unverifiable.push({
                check: "dead-branch-link",
                file: rel,
                line: i + 1,
                ref: split.ref,
              });
            }
            continue;
          }

          findings.push({
            check: "dead-branch-link",
            file: rel,
            line: i + 1,
            message: `links to ref "${split.ref}", which does not resolve on origin`,
          });
        }
      }
    }
  }

  readmeSkeleton(repoRoot, packages, findings);
  retiredKeywords(repoRoot, packages, findings);
  documentedKeyPrefix(
    repoRoot,
    tracked,
    packages,
    findings,
    exemption("documented-key-prefix"),
    repairs
  );
  await internalLinks(repoRoot, tracked, findings);
  pluginRouteMount(repoRoot, tracked, findings, exemption("plugin-route-mount"));
  metaReachability(repoRoot, tracked, findings);
  refusedClaims(repoRoot, tracked, packages, findings, exemption("refused-claim"));

  return { findings, unverifiable };
}

/**
 * Write the repairs a check recorded, and say what was rewritten.
 *
 * Applied back to front within each file, because a repair is addressed by the
 * offset the check read it at and rewriting an earlier one first would move
 * every later offset in that file by the difference in prefix lengths.
 *
 * Each write is checked against the text it claims to replace before it lands.
 * The offsets come from the reading the checks scan, which pads comments rather
 * than deleting them so that a match's offset still names its real position; if
 * that ever stopped holding, this would silently corrupt a page. Refusing on a
 * mismatch turns that into a stop rather than a rewrite of the wrong bytes.
 *
 * @param {string} repoRoot
 * @param {{file: string, start: number, from: string, to: string}[]} repairs
 * @returns {Map<string, number>} how many examples were rewritten per file
 */
export function applyRepairs(repoRoot, repairs) {
  const byFile = new Map();
  for (const repair of repairs) {
    if (!byFile.has(repair.file)) byFile.set(repair.file, []);
    byFile.get(repair.file).push(repair);
  }

  const counts = new Map();
  for (const [rel, edits] of byFile) {
    const absolute = join(repoRoot, rel);
    let text = readFileSync(absolute, "utf-8");
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
      const found = text.slice(edit.start, edit.start + edit.from.length);
      if (found !== edit.from) {
        throw new Error(
          `${rel}: expected "${edit.from}" at ${String(edit.start)} and found "${found}"; refusing to rewrite`
        );
      }
      text =
        text.slice(0, edit.start) +
        edit.to +
        text.slice(edit.start + edit.from.length);
    }
    writeFileSync(absolute, text);
    counts.set(rel, edits.length);
  }
  return counts;
}
