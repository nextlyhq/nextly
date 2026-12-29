/**
 * The retired-category and Context7 checks.
 *
 * The files that say what Nextly is, the Context7 configuration and the rules
 * it is held to (tracked, readable, its description the core package's, its
 * exclusions in the shapes their readers understand), and the published
 * keywords that name the retired category. Part of
 * `scripts/check-docs-claims.mjs`, which re-exports it.
 */

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  RETIRED_CATEGORY,
  namesRetiredCategory,
} from "../retired-category.mjs";

import { packageKeywords } from "./packages.mjs";

/**
 * The files that say what Nextly is.
 *
 * The naming rule above stops one word being overloaded. This stops a retired
 * category coming back, which had already happened in three of these six at
 * once, including the prompt this repository's own review agent is given.
 *
 * Every path here is asserted to exist by this script's own tests, so a rename
 * cannot quietly take a surface out of scope while the renamed file goes on
 * stating the category.
 *
 * Named rather than matched by glob, and six files rather than every document.
 * A category is stated in a handful of places and repeated nowhere else, so a
 * wider net would only add ways to be wrong: a tutorial quoting the old name,
 * or a code sample containing the words, are not the project calling itself
 * something. Adding a surface here is a deliberate act, which is the point.
 */
export const CATEGORY_SURFACES = [
  "README.md",
  "AGENTS.md",
  "ARCHITECTURE.md",
  ".github/review-prompt.md",
  "docs/index.mdx",
  "docs/getting-started/index.mdx",
];

/** The file Context7 reads to decide what to index, at the repository root. */
export const CONTEXT7_CONFIG = "context7.json";

/** The package whose description every other statement of the category follows. */
export const CORE_PACKAGE = "nextly";

/** The parsed configuration, or `null` for a file that is absent or not JSON. */
export function readContext7Config(path) {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

const context7Finding = (check, message) => ({
  check,
  file: CONTEXT7_CONFIG,
  line: null,
  message,
});

/**
 * What is wrong with a Context7 configuration, or nothing.
 *
 * The rules are in priority order, and the first that applies is the finding: a file that
 * is not tracked or does not parse says nothing an indexer can use; a description naming
 * the retired category is the claim this whole check exists to stop; a core package with
 * no description leaves nothing to follow; and a description that merely differs from the
 * core package's is the drift that lets the others happen unnoticed. `undefined` is the
 * untracked file, `null` the unreadable one.
 *
 * Last, the exclusions are held to the shapes their readers understand. Context7 matches
 * `excludeFiles` by filename, so an entry that is not one, a path or a pattern, excludes
 * nothing; and the index verifier, `check-context7-index`, reads `excludeFolders` as
 * plain paths, so a pattern there is a rule it could never witness. What is accepted is
 * named rather than what is refused: a list of the metacharacters a pattern may use has
 * no end, and the names in this repository are plain. A field that is present and not a
 * list of strings is refused first: normalised to an empty list it would read as "nothing
 * excluded" here while the operator meant the opposite.
 */
const LIST_FIELDS = ["folders", "excludeFolders", "excludeFiles"];

const isStringList = value =>
  Array.isArray(value) && value.every(entry => typeof entry === "string");

const malformedLists = config =>
  LIST_FIELDS.filter(name => name in config && !isStringList(config[name]));

const listOf = value => (isStringList(value) ? value : []);

/** A filename as Context7 matches one, and as git spells one segment of a path. */
const LITERAL_NAME = /^[A-Za-z0-9._-]+$/;

const isLiteralName = entry =>
  LITERAL_NAME.test(entry) && entry !== "." && entry !== "..";

/** A path as git supplies one: literal names joined by `/`. */
const isLiteralPath = entry => entry.split("/").every(isLiteralName);

const notFilenames = value => listOf(value).filter(entry => !isLiteralName(entry));

const notPaths = value => listOf(value).filter(entry => !isLiteralPath(entry));

const CONTEXT7_RULES = [
  [
    config => config === undefined,
    () =>
      context7Finding(
        "context7-missing",
        "is not tracked; without it an indexer reads the whole repository and guesses what the project is"
      ),
  ],
  [
    config => config === null || typeof config !== "object",
    () => context7Finding("context7-unreadable", "is not a JSON object"),
  ],
  [
    config => typeof config.description !== "string" || config.description.trim() === "",
    () =>
      context7Finding(
        "context7-description",
        "has no description; an indexer falls back to guessing what the project is"
      ),
  ],
  [
    config => RETIRED_CATEGORY.test(config.description),
    () =>
      context7Finding(
        "retired-category",
        `"app framework" — the category is "open-source Next.js CMS"; say what this is for`
      ),
  ],
  [
    (_config, core) => typeof core !== "string" || core.trim() === "",
    () =>
      context7Finding(
        "context7-description",
        `packages/${CORE_PACKAGE}/package.json has no description for this to follow; the sentence lives there`
      ),
  ],
  [
    (config, core) => config.description !== core,
    () =>
      context7Finding(
        "context7-description",
        `description differs from packages/${CORE_PACKAGE}/package.json; one sentence says what this is`
      ),
  ],
  [
    config => malformedLists(config).length > 0,
    config =>
      context7Finding(
        "context7-exclusion",
        `${malformedLists(config).join(", ")} must be a list of strings; read as empty, the field would exclude nothing`
      ),
  ],
  [
    config => notFilenames(config.excludeFiles).length > 0,
    config =>
      context7Finding(
        "context7-exclusion",
        `excludeFiles names ${notFilenames(config.excludeFiles).join(", ")}, which is not a filename; Context7 matches the field by filename, so a path or a pattern excludes nothing`
      ),
  ],
  [
    config => notPaths(config.excludeFolders).length > 0,
    config =>
      context7Finding(
        "context7-exclusion",
        `excludeFolders names ${notPaths(config.excludeFolders).join(", ")}, which is not a plain path; check-context7-index reads plain paths, docs/archive, and cannot witness a pattern`
      ),
  ],
];

export function context7Findings(config, coreDescription) {
  const rule = CONTEXT7_RULES.find(([applies]) => applies(config, coreDescription));
  return rule ? rule[1](config) : null;
}

export function retiredKeywords(repoRoot, packages, findings) {
  for (const pkg of packages) {
    for (const keyword of packageKeywords(pkg.json)) {
      if (!namesRetiredCategory(keyword)) continue;
      findings.push({
        check: "retired-category-keyword",
        file: relative(repoRoot, join(pkg.dir, "package.json")),
        line: null,
        message: `${pkg.name} publishes the keyword "${keyword}", which names the retired category`,
      });
    }
  }
}
