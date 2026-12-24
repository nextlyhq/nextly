#!/usr/bin/env node
/**
 * Compile every TypeScript sample this site publishes against the `nextly` it
 * actually depends on.
 *
 * Published code is a claim like any other, and it was the least true thing on
 * the site: every sample used `result.docs`, which the Direct API has never
 * had; every one called `getNextly()` with no config, which cannot populate the
 * registry that `find` needs; and the homepage's demo destructured `data` from
 * a result that has neither. Prose that is wrong is embarrassing. A tutorial
 * that is wrong wastes a reader's afternoon and then loses them.
 *
 * Nothing else can catch this. `check-types` compiles the site's own source,
 * and these samples are string literals to it. So they are extracted and
 * compiled as real files, against the installed package rather than a copy of
 * its API written down somewhere.
 *
 * Samples are not expected to run: they reference `./collections/Posts` and
 * other files a reader would have. Module resolution failures for relative
 * imports are therefore ignored, and nothing else is.
 *
 * Only samples that IMPORT something are compiled. The rest are fragments that
 * illustrate a shape rather than a file a reader can paste, and a bare object
 * literal is not a program: it parses as a block with labels, so compiling one
 * reports syntax errors that say nothing about whether the API is real. The
 * count of skipped fragments is printed, so the gap is visible rather than
 * quietly assumed to be zero.
 */

import { writeFileSync } from "node:fs";

import { auditDocs, auditBasis } from "./check-doc-samples/audit.mjs";
import {
  identityOf,
  located,
  positionsByKey,
  readBaseline,
  compareToBaseline,
  BASELINE,
  reportComparison,
  sampleKeys,
} from "./check-doc-samples/baseline.mjs";
import { requireBuiltPackages } from "./check-doc-samples/compile.mjs";
import { pageOf } from "./check-doc-samples/diagnostics.mjs";
import { workspaceSetProblems } from "./check-doc-samples/reader-owned.mjs";

export {
  unterminatedFences,
  extractFrom,
  extensionFor,
  collectDocSamples,
} from "./check-doc-samples/samples.mjs";

export {
  READER_OWNED_FILE,
  IMPLICIT_ANY_PARAMETER,
  SUPPLIED_BY_THE_READER,
  UNRESOLVED_IMPORT,
  MISSING_NAME,
  MISSING_SHORTHAND,
  CONCATENATION_ARTEFACT,
  clashingName,
  originOf,
  nameIn,
  pageOf,
} from "./check-doc-samples/diagnostics.mjs";

export {
  isModule,
  declaresName,
  parseSample,
  declaredNamesIn,
  declaredValuesIn,
  usedOnlyAsValue,
  constructedInBlock,
} from "./check-doc-samples/parse.mjs";

export {
  compile,
  deprecationsIn,
  suppressedByTheReaderRule,
} from "./check-doc-samples/compile.mjs";

export {
  packageOf,
  subpathOf,
  patternAnswers,
  targetReachesAnImport,
  exportsMapAnswers,
  workspaceValueExports,
} from "./check-doc-samples/workspace.mjs";

export {
  mentionIsReaderOwned,
  readerOwnedName,
  workspaceSetProblems,
  misspelledExport,
  readerOwnedMention,
} from "./check-doc-samples/reader-owned.mjs";

export {
  declaredEarlier,
  inheritedNames,
  withEarlierContext,
  classifyDocDiagnostics,
  rebaseContextDiagnostics,
  contextOnlyWorthRecording,
  namesToRebuild,
  unaccountedFor,
} from "./check-doc-samples/classify.mjs";

export { auditBasis } from "./check-doc-samples/audit.mjs";

export {
  withDerivedCoverage,
  identityOf,
  compareToBaseline,
  contentKeyOf,
  located,
  normalisedSource,
  positionsByKey,
  sampleKeys,
} from "./check-doc-samples/baseline.mjs";

async function main() {
  // The audit's own classification, not a second cruder pass: a fence that
  // continues an earlier one, or imports a package a reader would have and this
  // checkout does not, is not something a reader meets, and counting those
  // would fill the baseline with the harness's own artefacts.
  requireBuiltPackages();
  // The export sets every reader-ownership answer comes from, held to the
  // names whose answer is known; a wrong set would misfile every page.
  const setProblems = workspaceSetProblems();
  if (setProblems.length > 0) {
    console.error(
      "doc samples: the workspace's export sets answer wrongly, so no page was judged:"
    );
    for (const problem of setProblems) console.error(`  ${problem}`);
    process.exit(1);
  }
  // `auditDocs` returns nothing on the two paths it treats as graceful: a
  // partial tree, and no docs/ at all. Both print why and stop. Destructuring
  // the result unconditionally turned each of those into a TypeError one line
  // after the message explaining that nothing was audited.
  const audit = await auditDocs();
  if (!audit) return;
  const { byFile, coverage } = audit;
  const findings = [...byFile.values()].flat();
  // The build can finish or restart while this runs, so the post-condition is
  // asserted too: a workspace package reported as untyped means the tree moved
  // underneath the compile, not that a page is wrong.
  const untyped = findings.filter(line =>
    /error TS7016: Could not find a declaration file for module '(?:nextly|@nextlyhq\/)/.test(
      line
    )
  );
  if (untyped.length > 0) {
    console.error(
      `doc samples: ${String(untyped.length)} sample(s) report a workspace package as ` +
        "untyped, which means the build moved while this ran. Re-run against a " +
        "settled tree; none of these are findings about the docs."
    );
    process.exit(1);
  }
  const counted = Object.fromEntries(
    [...byFile].map(([file, lines]) => [file, lines.length])
  );

  // What each page is failing ON, not just how many times. A count is a weak
  // invariant: a change that removes one finding and introduces a different one
  // leaves it equal, so neither the worse nor the better branch fires and a
  // newly broken sample is accepted. Identities close that, and they are held
  // by each sample's content, so samples added or moved elsewhere on a page
  // leave every other sample's findings matched.
  const keys = sampleKeys(audit.samples);
  const positions = positionsByKey(audit.samples);
  const locate = (file, identity) => located(file, identity, positions);
  const fingerprint = Object.fromEntries(
    [...byFile].map(([file, lines]) => {
      const counts = {};
      for (const line of lines) {
        const key = identityOf(line, keys);
        counts[key] = (counts[key] ?? 0) + 1;
      }
      return [file, counts];
    })
  );
  // Everything the audit set aside ratchets alongside the findings, each marked
  // with why. They are NOT findings: they do not raise a page's count and no
  // page is charged for them. What they now cannot do is change without anybody
  // noticing, which is what let three separate buckets absorb a newly broken
  // sample while every number the gate reads stood still.
  for (const d of audit.setAside) {
    const file = pageOf(d.text);
    const key = `${d.mark} ${identityOf(d.text, keys)}`;
    fingerprint[file] = fingerprint[file] ?? {};
    fingerprint[file][key] = (fingerprint[file][key] ?? 0) + 1;
  }

  if (process.argv.includes("--write-baseline")) {
    // Refuses to record LESS coverage than the baseline already holds, unless
    // told to. Rewriting the baseline after a change is exactly how the
    // coverage ratchet gets defeated: an unclosed code fence dropped a sample
    // from extraction, the baseline was rewritten with the tree in that state,
    // and the loss became the new normal — the gate then passed while a page
    // rendered as one long code block. The escape hatch has to be harder to
    // reach than the honest path.
    const heldBaseline = readBaseline();
    const held = heldBaseline.coverage ?? {};
    // Per page as well as in aggregate. A loss on one page offset by a gain on
    // another leaves every total standing, so the aggregate guard waved the
    // write through and `samplesPerPage` was replaced with the diminished set —
    // the exact hole per-page tracking exists to close, left open in the one
    // path that overwrites it.
    const shrunkPages = Object.entries(
      heldBaseline.samplesPerPage ?? {}
    ).filter(([file, was]) => {
      const now = coverage.perPage[file] ?? { samples: 0, compiled: 0 };
      return (
        (now.samples ?? 0) < (was.samples ?? 0) ||
        (now.compiled ?? 0) < (was.compiled ?? 0)
      );
    });
    const shrunk = Object.entries(held).filter(
      ([what, was]) =>
        ({
          pages: coverage.files.length,
          samples: coverage.samples,
          compiled: coverage.compiled,
        })[what] < was
    );
    if (
      (shrunk.length > 0 || shrunkPages.length > 0) &&
      !process.argv.includes("--allow-coverage-loss")
    ) {
      console.error(
        "doc samples: this would record LESS coverage than the baseline holds, " +
          "which is what a lost fence looks like. Check that no fence was " +
          "broken or deleted; pass --allow-coverage-loss if the loss is real " +
          "and intended.\n"
      );
      for (const [what, was] of shrunk) {
        console.error(`  ${what}: baseline ${String(was)}`);
      }
      for (const [file, was] of shrunkPages) {
        console.error(
          `  ${file}: baseline ${String(was.samples)} sample(s), ${String(was.compiled)} compiled`
        );
      }
      process.exit(1);
    }

    // ...and refuses to record a diagnostic the baseline does not already hold,
    // for the same reason. The comparison path tells a contributor to fix a new
    // finding rather than record it; this path recorded it silently, so the two
    // disagreed about the same state and the quieter one won. Committing that
    // generated file then made every later run agree, which is a regression
    // blessed permanently by the tool built to catch it.
    const { appeared: newFindings } = compareToBaseline({
      baseline: heldBaseline,
      coverage,
      counted,
      fingerprint,
      locate,
    });
    if (
      newFindings.length > 0 &&
      !process.argv.includes("--allow-new-findings")
    ) {
      console.error(
        "doc samples: this would record diagnostics the baseline does not hold. " +
          "Fix the sample rather than recording it; pass --allow-new-findings " +
          "if recording it is deliberate.\n"
      );
      for (const line of newFindings) console.error(`  ${line}`);
      process.exit(1);
    }
    // The escape hatch says what it is blessing. A flag that silently widens
    // what the gate accepts is the same hole one argument further away.
    if (newFindings.length > 0) {
      console.warn(
        `doc samples: recording ${String(newFindings.length)} new diagnostic(s) ` +
          "because --allow-new-findings was passed:"
      );
      for (const line of newFindings) console.warn(`  ${line}`);
    }

    writeFileSync(
      BASELINE,
      `${JSON.stringify(
        {
          samplesPerPage: coverage.perPage,
          pages: counted,
          findings: fingerprint,
        },
        null,
        2
      )}\n`
    );
    console.log(
      `doc samples: baseline written for ${String(Object.keys(counted).length)} page(s), ` +
        `${String(findings.length)} finding(s), ${auditBasis()}.`
    );
    return;
  }

  // One page at a time, for a reader working through a single file: the
  // whole-repository verdict is not useful while other pages are mid-edit, and
  // a person checking their own work should not have to read past everyone
  // else's. The baseline is still the whole repository's; only the comparison
  // narrows.
  const onlyIndex = process.argv.indexOf("--only");
  const only = onlyIndex === -1 ? null : process.argv[onlyIndex + 1];
  if (only) {
    // A selector matching no page is a typo, not a clean page. Defaulting both
    // sides to zero reported "allowed 0, found 0" and exited successfully for
    // `--only docs/does-not-exist.mdx`, which is a check that cannot fail.
    if (!coverage.files.includes(only)) {
      console.error(
        `doc samples: --only ${only} matched no documentation page, so nothing ` +
          "was checked. Check the path against docs/."
      );
      process.exit(1);
    }
    const recordedForPage = readBaseline();
    const found = counted[only] ?? 0;
    const cap = (recordedForPage.pages ?? {})[only] ?? 0;
    const lines = byFile.get(only) ?? [];
    console.log(`\n${only}: allowed ${String(cap)}, found ${String(found)}`);
    for (const line of lines) console.log(`  ${line}`);
    // The same three comparisons CI runs, narrowed to this page rather than
    // reduced to its total. Exits 1 on an improvement too, as the whole-
    // repository path does: printing a suggestion and succeeding let a
    // contributor pass both before and after fixing something, so nothing ever
    // made them lower the ratchet.
    const verdict = compareToBaseline({
      baseline: recordedForPage,
      coverage,
      counted,
      fingerprint,
      only,
      locate,
    });
    if (reportComparison(verdict, lines)) process.exit(1);
    return;
  }

  // Coverage ratchets too. Findings alone cannot tell a page that was fixed
  // from a page the extractor stopped seeing: both report nothing.
  const recorded = readBaseline();
  const verdict = compareToBaseline({
    baseline: recorded,
    coverage,
    counted,
    fingerprint,
    locate,
  });
  if (reportComparison(verdict, findings)) process.exit(1);

  if (process.argv.includes("--list")) {
    for (const line of findings) console.log(`  ${line}`);
  }
}

if (process.argv[1]?.endsWith("check-doc-samples.mjs")) await main();
