/**
 * The per-page baseline the gate ratchets against.
 *
 * Reading it with its totals derived, the identity a finding is held by, the
 * comparison of an audit to the baseline, and the report of that comparison.
 * Part of `scripts/check-doc-samples.mjs`, which re-exports it.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { pageOf } from "./diagnostics.mjs";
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
 * A sample's source as its key reads it: line endings made `\n`, and blank
 * lines at the very start and end dropped. Nothing else is touched.
 *
 * Those two differ between a checkout on Windows and one elsewhere, and around
 * a fence's delimiters, without the code changing. Spaces at the end of a line
 * are KEPT: inside a multiline string or template literal they are part of its
 * value, so a sample whose only change is one of them is a different sample.
 * Indentation is kept for the same reason, and because a sample a reader
 * copies is the code as written.
 */
export function normalisedSource(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blank = line => /^[ \t]*$/.test(line);
  let start = 0;
  let end = lines.length;
  while (start < end && blank(lines[start])) start += 1;
  while (end > start && blank(lines[end - 1])) end -= 1;
  return lines.slice(start, end).join("\n");
}

/**
 * The key a sample's findings are held by: `@` and the first 12 hex digits of
 * the SHA-256 of its normalised source.
 *
 * Twelve digits, because the key only has to tell apart the samples of one
 * page, which number in the tens.
 */
export function contentKeyOf(source) {
  const digest = createHash("sha256")
    .update(normalisedSource(source))
    .digest("hex");
  return `@${digest.slice(0, 12)}`;
}

/**
 * Each extracted sample's content key, by the `page#fence` a finding names it
 * with. Read from the sample's source as written, before the extractor trims
 * it, so a change to the first line's indentation still changes the key.
 */
export function sampleKeys(samples) {
  return new Map(
    samples.map(sample => [
      `${sample.file}#${String(sample.index)}`,
      contentKeyOf(sample.source ?? sample.code),
    ])
  );
}

/**
 * Where each content key sits on its page now, as fence ordinals, for the
 * report. A page can hold the same sample twice, so a key can sit at more than
 * one place.
 */
export function positionsByKey(samples) {
  const keys = sampleKeys(samples);
  const positions = new Map();
  for (const sample of samples) {
    const key = keys.get(`${sample.file}#${String(sample.index)}`);
    const page = positions.get(sample.file) ?? new Map();
    page.set(key, [...(page.get(key) ?? []), sample.index]);
    positions.set(sample.file, page);
  }
  return positions;
}

/**
 * What a finding IS, for the baseline to hold: the content of the sample it
 * landed on and the message, with neither a position nor any absolute path.
 * The page is the key the baseline files it under.
 *
 * Not the line number, and not the fence's ordinal either. Both move when
 * anything above them on the page changes, so two pull requests that each
 * edit one page broke the shared branch when both landed: each rewrote the
 * baseline for its own numbering, and the merge of the two held neither. A
 * sample's content moves only when that sample is edited, which is exactly
 * when its findings deserve another look. The message alone is one step short
 * of an identity: two samples on one page can carry the same message, so
 * fixing it in one while breaking the other would leave that page's count for
 * the message unchanged.
 *
 * A finding located in a fence takes the content key `keys` holds for that
 * fence, and throws when it holds none: such a finding would otherwise be held
 * by something other than its sample, which is the drift this exists to
 * prevent. A diagnostic the compiler could not attribute to a fence carries an
 * absolute path or `?` instead, and is held by its message alone.
 *
 * Absolute paths are stripped because they differ between a laptop and CI.
 */
export function identityOf(line, keys, root = ROOT) {
  const cut = line.indexOf("  ");
  const where = cut === -1 ? "" : line.slice(0, cut);
  const message = (cut === -1 ? line : line.slice(cut + 2))
    .split(root)
    .join("<root>/")
    .replace(/\s+/g, " ")
    .trim();
  const hash = where.indexOf("#");
  if (hash === -1) return message;
  const colon = where.indexOf(":", hash);
  const origin = colon === -1 ? where : where.slice(0, colon);
  const key = keys.get(origin);
  if (key === undefined) {
    throw new Error(
      `doc samples: a finding names ${origin}, which is not a sample the audit extracted, so it has no identity to be held by`
    );
  }
  return `${key} ${message}`;
}

/**
 * What each page is failing ON, not just how many times, from an audit: each
 * finding's identity with how often it occurs, per page.
 *
 * A count is a weak invariant: a change that removes one finding and
 * introduces a different one leaves it equal, so neither the worse nor the
 * better branch fires and a newly broken sample is accepted. Identities close
 * that, and they are held by each sample's content, so samples added or moved
 * elsewhere on a page leave every other sample's findings matched.
 *
 * Everything the audit set aside ratchets alongside the findings, each marked
 * with why. They are NOT findings: they do not raise a page's count and no
 * page is charged for them. What they now cannot do is change without anybody
 * noticing, which is what let three separate buckets absorb a newly broken
 * sample while every number the gate reads stood still.
 */
export function fingerprintOf({ byFile, setAside, samples }) {
  const keys = sampleKeys(samples);
  const fingerprint = {};
  const count = (file, key) => {
    fingerprint[file] = fingerprint[file] ?? {};
    fingerprint[file][key] = (fingerprint[file][key] ?? 0) + 1;
  };
  for (const [file, lines] of byFile) {
    fingerprint[file] = fingerprint[file] ?? {};
    for (const line of lines) count(file, identityOf(line, keys));
  }
  for (const d of setAside) {
    count(pageOf(d.text), `${d.mark} ${identityOf(d.text, keys)}`);
  }
  return fingerprint;
}

/** The content key inside an identity, or null for one held by message alone. */
const KEY_IN_IDENTITY = /@[0-9a-f]{12}(?= )/;

/**
 * A held identity as a person reads it: the page, where its sample sits on the
 * page now, and the message. The content key is for matching only and is not
 * shown. A key no sample on the page carries any more says so, since a sample
 * that was edited or removed has no position to give.
 */
export function located(file, identity, positions) {
  const key = identity.match(KEY_IN_IDENTITY)?.[0];
  if (key === undefined) return `${file}: ${identity}`;
  const text = identity.replace(`${key} `, "");
  const at = positions.get(file)?.get(key) ?? [];
  if (at.length === 0) {
    return `${file} (no sample on the page has this content now): ${text}`;
  }
  return `${at.map(index => `${file}#${String(index)}`).join(", ")}: ${text}`;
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
 *
 * `locate` turns a page and a held identity into the line the report shows, so
 * a person reads where the sample is now rather than its content key
 * ({@link located}). The default shows the identity as held.
 */
export function compareToBaseline({
  baseline,
  coverage,
  counted,
  fingerprint,
  only = null,
  locate = (file, identity) => `${file}: ${identity}`,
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
      if (n > was) appeared.push(locate(file, message));
    }
  }
  for (const [file, counts] of Object.entries(held)) {
    if (!mine(file)) continue;
    for (const [message, was] of Object.entries(counts)) {
      const now = (fingerprint[file] ?? {})[message] ?? 0;
      if (now < was) gone.push(locate(file, message));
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
