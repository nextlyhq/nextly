/**
 * The per-page baseline the gate ratchets against.
 *
 * Reading it with its totals derived, the identity a finding is held by, the
 * comparison of an audit to the baseline, and the report of that comparison.
 * Part of `scripts/check-doc-samples.mjs`, which re-exports it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "./samples.mjs";

/**
 * What each page is still allowed to get wrong.
 *
 * A hard gate would be red on every correct run today, because the pages
 * already carry findings, and a check that fails when nothing is wrong teaches
 * people to re-run reds instead of reading them. So the count ratchets: a page
 * may not get worse, and a page that gets better has to say so here, which is
 * how the number reaches zero and the entry disappears.
 *
 * The same shape as `bare-error-allowlist.json`, for the same reason.
 */
export const BASELINE = join(ROOT, "scripts", "doc-samples-baseline.json");

/**
 * The baseline with its totals computed from `samplesPerPage`.
 *
 * The totals are never stored beside the per-page map. Two branches that each
 * add samples to a different page merge without a conflict in that map, while
 * stored totals keep only one branch's numbers, so every pull request after
 * the merge failed on a gain nobody had made. A total derived on every read
 * cannot disagree with the pages it sums. A baseline with no per-page map is
 * returned as it is.
 */
export function withDerivedCoverage(baseline) {
  const perPage = baseline.samplesPerPage;
  if (perPage === undefined) return baseline;
  const pages = Object.values(perPage);
  return {
    ...baseline,
    coverage: {
      pages: pages.length,
      samples: pages.reduce((sum, page) => sum + (page.samples ?? 0), 0),
      compiled: pages.reduce((sum, page) => sum + (page.compiled ?? 0), 0),
    },
  };
}

export const readBaseline = () => {
  try {
    return withDerivedCoverage(JSON.parse(readFileSync(BASELINE, "utf-8")));
  } catch {
    return {};
  }
};

/**
 * What a finding IS, for the baseline to hold: the fence it landed on and the
 * message, with neither the line number nor any absolute path.
 *
 * The FENCE is kept and the line number dropped. A line moves whenever anything
 * above it on the page is edited, so keying on it makes the baseline churn on
 * every edit and stop being read. The message ALONE is one step short of an
 * identity, though: two fences on one page can carry the same message, so
 * fixing it in one while introducing it in the other leaves that page's count
 * for that message unchanged and the newly broken fence is accepted. A fence
 * ordinal moves only when a TypeScript fence is added, removed or reordered,
 * which is exactly when its diagnostics deserve another look.
 *
 * Absolute paths are stripped because they differ between a laptop and CI.
 */
export function identityOf(line, root = ROOT) {
  const cut = line.indexOf("  ");
  const where = cut === -1 ? "" : line.slice(0, cut);
  const message = (cut === -1 ? line : line.slice(cut + 2))
    .split(root)
    .join("<root>/")
    .replace(/\s+/g, " ")
    .trim();
  // `docs/x.mdx#3:12` becomes `#3`. A diagnostic the compiler could not
  // attribute to a fence carries an absolute path or `?` instead, and gets no
  // prefix rather than an invented one.
  const hash = where.indexOf("#");
  if (hash === -1) return message;
  const colon = where.indexOf(":", hash);
  const fence = colon === -1 ? where.slice(hash) : where.slice(hash, colon);
  return `${fence} ${message}`;
}

/**
 * The one comparison between a held baseline and a fresh audit, in three parts:
 * coverage that may not shrink, diagnostic identities that may not change, and
 * per-page counts.
 *
 * Every caller narrows THIS comparison rather than restating a cheaper one.
 * `--only` used to compare a page's total finding count and return, so the
 * local verification path this tool advertises accepted a page that had swapped
 * one diagnostic for another or lost a compiled fence — a weaker check than the
 * one CI runs, reached by the contributors most likely to trust it.
 *
 * `only` narrows every part to a single page. The repository-wide totals are
 * skipped in that mode because they are not one page's to answer for.
 */
export function compareToBaseline({
  baseline,
  coverage,
  counted,
  fingerprint,
  only = null,
}) {
  const mine = file => only === null || file === only;

  const lost = [];
  const gained = [];
  if (only === null) {
    const seen = {
      pages: coverage.files.length,
      samples: coverage.samples,
      compiled: coverage.compiled,
    };
    for (const [what, was] of Object.entries(baseline.coverage ?? {})) {
      if ((seen[what] ?? 0) < was) {
        lost.push(
          `${what}: was ${String(was)}, now ${String(seen[what] ?? 0)}`
        );
      }
      // A GAIN has to be recorded too, or it is not protected. Accepting one
      // silently meant a fence added today could be deleted tomorrow, returning
      // every count to what the baseline holds, and both changes passed: a
      // ratchet that only resists decreases from a number nobody updates
      // protects the corpus as it was and nothing since.
      if ((seen[what] ?? 0) > was) {
        gained.push(
          `${what}: was ${String(was)}, now ${String(seen[what] ?? 0)}`
        );
      }
    }
  }
  for (const [file, was] of Object.entries(baseline.samplesPerPage ?? {})) {
    if (!mine(file)) continue;
    const now = coverage.perPage[file] ?? { samples: 0, compiled: 0 };
    for (const what of ["samples", "compiled"]) {
      if ((now[what] ?? 0) < (was[what] ?? 0)) {
        lost.push(
          `${file}: ${what} was ${String(was[what])}, now ${String(now[what] ?? 0)}`
        );
      }
      if ((now[what] ?? 0) > (was[what] ?? 0)) {
        gained.push(
          `${file}: ${what} was ${String(was[what])}, now ${String(now[what] ?? 0)}`
        );
      }
    }
  }
  // A page the baseline has never seen is a gain as well.
  for (const file of coverage.files) {
    if (!mine(file)) continue;
    if (!(baseline.samplesPerPage ?? {})[file]) {
      gained.push(`${file}: not in the baseline`);
    }
  }

  const held = baseline.findings ?? {};
  const appeared = [];
  const gone = [];
  for (const [file, counts] of Object.entries(fingerprint)) {
    if (!mine(file)) continue;
    for (const [message, n] of Object.entries(counts)) {
      const was = (held[file] ?? {})[message] ?? 0;
      if (n > was) appeared.push(`${file}: ${message}`);
    }
  }
  for (const [file, counts] of Object.entries(held)) {
    if (!mine(file)) continue;
    for (const [message, was] of Object.entries(counts)) {
      const now = (fingerprint[file] ?? {})[message] ?? 0;
      if (now < was) gone.push(`${file}: ${message}`);
    }
  }

  const allowed = baseline.pages ?? {};
  const worse = [];
  const better = [];
  for (const [file, count] of Object.entries(counted)) {
    if (!mine(file)) continue;
    const cap = allowed[file] ?? 0;
    if (count > cap)
      worse.push(`${file}: allowed ${String(cap)}, found ${String(count)}`);
  }
  for (const [file, cap] of Object.entries(allowed)) {
    if (!mine(file)) continue;
    const count = counted[file] ?? 0;
    if (count < cap)
      better.push(`${file}: allowed ${String(cap)}, found ${String(count)}`);
  }

  return { lost, gained, appeared, gone, worse, better };
}

/**
 * Prints whichever part of a comparison failed, and answers whether any did.
 * Shared by the repository-wide and single-page paths so the two cannot drift
 * into telling a contributor different things about the same state.
 */
export function reportComparison(
  { lost, gained, appeared, gone, worse, better },
  findings
) {
  if (lost.length > 0) {
    console.error(
      "\ndoc samples: fewer samples are being checked than the baseline records. " +
        "A page or fence has left the set, which reads the same as a page that " +
        "was fixed. If the loss is intended, rewrite the baseline and say why.\n"
    );
    for (const line of lost) console.error(`  ${line}`);
    return true;
  }

  if ((gained ?? []).length > 0) {
    console.error(
      "\ndoc samples: more samples are being checked than the baseline records, " +
        "which is good news it has not been told. Rewrite it so the gate starts " +
        "protecting them; until then they can be deleted again for free.\n"
    );
    for (const line of gained) console.error(`  ${line}`);
    return true;
  }

  // Identity comparison runs before the counts, because it says WHAT changed
  // where a count only says how much.
  if (appeared.length > 0) {
    console.error(
      "\ndoc samples: these diagnostics are new. A sample a reader copies has " +
        "to run, so fix the finding rather than recording it.\n"
    );
    for (const line of appeared) console.error(`  ${line}`);
    return true;
  }
  if (gone.length > 0) {
    console.error(
      "\ndoc samples: these diagnostics are gone, which is good news the " +
        "baseline has not been told. Rewrite it so the gate starts protecting " +
        "what you fixed.\n"
    );
    for (const line of gone) console.error(`  ${line}`);
    return true;
  }

  if (worse.length > 0) {
    console.error(
      "\ndoc samples: these pages got worse. A sample a reader copies has to " +
        "run, so fix the finding rather than raising the number.\n"
    );
    for (const line of worse) console.error(`  ${line}`);
    for (const line of findings) {
      if (worse.some(w => line.startsWith(w.split(":")[0]))) {
        console.error(`    ${line}`);
      }
    }
    return true;
  }
  if (better.length > 0) {
    console.error(
      "\ndoc samples: these pages are better than the baseline says. Lower the " +
        "number in scripts/doc-samples-baseline.json, or remove the entry at " +
        "zero, so the gate starts protecting them.\n"
    );
    for (const line of better) console.error(`  ${line}`);
    return true;
  }
  return false;
}
