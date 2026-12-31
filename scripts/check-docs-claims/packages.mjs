/**
 * The published packages and their READMEs.
 *
 * Reading every published package's manifest, reporting one that does not
 * parse, the keywords npm derives from a manifest, and the four sections every
 * published README carries. Part of `scripts/check-docs-claims.mjs`, which
 * re-exports it.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

import { renderedProse } from "./prose.mjs";

/**
 * The keywords npm derives from a manifest, which is not always the keywords it was given.
 *
 * npm accepts a bare string where `keywords` expects an array, and both forms reach the
 * registry. Reading the string form as one value, or spreading it into characters, both
 * answer a different question from the one the npm page shows.
 *
 * The split mirrors `fixKeywordsField` in npm's own `normalize-package-data` (verified
 * against 8.0.0), including its quirk: the separator is a comma followed by whitespace, so
 * `"cms, framework"` is two keywords and `"cms,framework"` stays one. Matching the quirk is
 * the point — the guard has to evaluate what the registry publishes, not a tidier reading of
 * it. Empty and non-string entries are dropped there too.
 */
const NPM_KEYWORD_SEPARATOR = /,\s+/;

export function packageKeywords(manifest) {
  const keywords = manifest?.keywords;
  const list = typeof keywords === "string" ? keywords.split(NPM_KEYWORD_SEPARATOR) : keywords;
  if (!Array.isArray(list)) return [];
  return list.filter(value => typeof value === "string" && value !== "");
}

/**
 * A manifest that will not parse is reported rather than skipped. Skipping drops the package
 * from every other check here, so a syntax error would quietly buy an exemption from all of
 * them — the check would go green precisely because something was broken.
 */
export function publishedPackages(repoRoot, findings) {
  const pkgDir = join(repoRoot, "packages");
  if (!existsSync(pkgDir)) return [];
  const out = [];
  for (const name of readdirSync(pkgDir)) {
    const manifest = join(pkgDir, name, "package.json");
    if (!existsSync(manifest)) continue;
    let json;
    try {
      json = JSON.parse(readFileSync(manifest, "utf-8"));
    } catch (error) {
      findings.push({
        check: "unreadable-manifest",
        file: relative(repoRoot, manifest),
        line: null,
        message: `cannot be parsed, so this package is invisible to every other check: ${error.message}`,
      });
      continue;
    }
    if (json.private) continue;
    out.push({ name: json.name, dir: join(pkgDir, name), json });
  }
  return out;
}

/**
 * Every published README carries the same four load-bearing sections.
 *
 * These are long-form by decision, which means the same facts are restated in twenty files —
 * and a restated fact is one that can go stale in nineteen of them. The four checked here are
 * the ones whose absence is visible on npm and whose presence cannot be inferred: what state
 * the package is in, how to install it, what it relates to, and its licence. Depth below them
 * stays a human judgement and is not checked.
 *
 * Headings are matched loosely because the house style is not uniform — `Install`,
 * `Installation`, `Quickstart` and `Usage` all answer the same question, and `See also` is
 * `Related packages` under another name. Enforcing one spelling would be a rename, not a check.
 */
const README_SECTIONS = [
  {
    key: "status",
    label: "an alpha or stability note, or a Status/Stability section",
    // Either a note in prose OR a section carrying one. Matching only the phrase
    // "in alpha" rejected `## Stability` / "Alpha." — a correct statement several
    // packages already used — and would go on to reject an accurate "Beta" or
    // "Stable" note later, which turns the check into a demand for boilerplate.
    // The section alternative requires a NON-EMPTY body: an empty `## Status` answers
    // nothing, and accepting the heading alone would let the check be satisfied by a
    // section that exists rather than by a state that is stated.
    test: /in alpha|@?experimental|^##[ \t]+(status|stability)[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*(?!#)\S/im,
  },
  {
    key: "install",
    label: "an Install, Installation, Quickstart or Usage section",
    test: /^##\s+(install|installation|quick\s*start|usage)/im,
  },
  {
    key: "related",
    label: "a Related packages or See also section",
    test: /^##\s+(related packages|see also)/im,
  },
  { key: "license", label: "a License section", test: /^##\s+licen[sc]e/im },
];

export function readmeSkeleton(repoRoot, packages, findings) {
  for (const pkg of packages) {
    const readme = join(pkg.dir, "README.md");
    if (!existsSync(readme)) continue; // readme-present already reports this
    let text;
    try {
      text = readFileSync(readme, "utf-8");
    } catch {
      continue;
    }
    const prose = renderedProse(text);
    for (const section of README_SECTIONS) {
      if (!section.test.test(prose)) {
        findings.push({
          check: "readme-skeleton",
          file: relative(repoRoot, readme),
          line: null,
          message: `${pkg.name} is published but its README has no ${section.label}`,
        });
      }
    }
  }
}
