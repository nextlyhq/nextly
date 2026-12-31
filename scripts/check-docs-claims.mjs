#!/usr/bin/env node

/**
 * Documentation and README claims must match what the repository actually ships.
 *
 * The failure this guards against is not carelessness. It is that a fact about the product —
 * "plugins are not ready", "the builder is called X", "this file lives on branch Y" — gets
 * written down in more than one place, and only some of the copies get updated. Every defect
 * this checks for was found in the repository, not imagined: a published package whose README
 * told npm visitors not to use it, nine published packages missing from the root README, four
 * links to a branch that no longer exists, and one product name written three different ways.
 *
 * A SCRIPT rather than a test, matching `check-comment-convention.mjs`: the rule spans docs,
 * package manifests and READMEs, so a test rooted in any one package would read as repository
 * coverage while checking a fraction of it.
 *
 * Usage:
 *   node scripts/check-docs-claims.mjs
 */

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { runChecks, applyRepairs } from "./check-docs-claims/run.mjs";
import {
  RETIRED_CATEGORY,
  RETIRED_CATEGORY_TAG,
  namesRetiredCategory,
} from "./retired-category.mjs";

export { renderedProse } from "./check-docs-claims/prose.mjs";

export { packageKeywords } from "./check-docs-claims/packages.mjs";

export {
  CATEGORY_SURFACES,
  CONTEXT7_CONFIG,
  CORE_PACKAGE,
  readContext7Config,
  context7Findings,
} from "./check-docs-claims/category.mjs";

export { splitRefAndPath } from "./check-docs-claims/links.mjs";

export {
  digestLine,
  runChecks,
  applyRepairs,
} from "./check-docs-claims/run.mjs";

/**
 * The retired-category patterns and their classifier, defined in `retired-category.mjs`.
 *
 * Re-exported so an importer of this module keeps a path to them, while a job that cannot install
 * packages imports the dependency-free module directly instead of this one.
 */
export { RETIRED_CATEGORY, RETIRED_CATEGORY_TAG, namesRetiredCategory };

const invokedDirectly =
  process.argv[1] && process.argv[1].endsWith("check-docs-claims.mjs");

if (invokedDirectly) {
  const repoRoot = process.cwd();
  const allowlistPath = join(repoRoot, "scripts", "docs-claims-allowlist.json");
  const allowlist = existsSync(allowlistPath)
    ? JSON.parse(readFileSync(allowlistPath, "utf-8"))
    : {};

  // Repairs are always COLLECTED and only written when asked for. Collecting
  // costs an array the run already had the answers for, and it is what lets a
  // plain run say how many of its findings a rewrite would settle instead of
  // leaving the reader to guess.
  const fix = process.argv.includes("--fix");
  const repairs = [];
  let { findings, unverifiable } = await runChecks({
    repoRoot,
    allowlist,
    repairs,
  });

  if (fix && repairs.length > 0) {
    const counts = applyRepairs(repoRoot, repairs);
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    console.log(
      `docs claims: rewrote ${String(total)} key example(s) in ${String(counts.size)} file(s).`
    );
    for (const [rel, count] of counts) {
      console.log(`  ${rel} (${String(count)})`);
    }
    // Re-read from disk. What is reported now is the state a reviewer will see,
    // not the state that was found before the rewrite - and anything the repair
    // could not settle is still a finding.
    ({ findings, unverifiable } = await runChecks({ repoRoot, allowlist }));
  }

  if (unverifiable.length > 0) {
    console.warn(
      `${unverifiable.length} link ref(s) could not be resolved against origin (offline?). Not counted as failures.`
    );
  }

  if (findings.length === 0) {
    console.log("docs claims: no findings.");
    process.exit(0);
  }

  const byCheck = new Map();
  for (const f of findings) {
    if (!byCheck.has(f.check)) byCheck.set(f.check, []);
    byCheck.get(f.check).push(f);
  }
  for (const [check, items] of byCheck) {
    console.error(`\n${check} (${items.length}):`);
    for (const item of items) {
      console.error(`  ${item.file}${item.line ? `:${item.line}` : ""} — ${item.message}`);
    }
  }
  console.error(`\n${findings.length} finding(s).`);
  // Said where the failure is read, so it reaches a local run as well as CI.
  // Only the examples whose prefix is merely wrong can be rewritten; the rest
  // state no format and need someone to decide what they should say.
  if (!fix && repairs.length > 0) {
    console.error(
      `${String(repairs.length)} of these name${repairs.length === 1 ? "s" : ""} a prefix that \`pnpm docs:fix\` can rewrite.`
    );
  }
  process.exit(1);
}
