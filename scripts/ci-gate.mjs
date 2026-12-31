#!/usr/bin/env node

/**
 * One check that can block a merge, standing for all of them.
 *
 * 🔴 The problem this solves is not hypothetical. Measured on this repository:
 * the only required status check is `Decide what this commit can affect`, a job
 * that computes which paths a commit touches and then succeeds. Every job that
 * actually verifies anything — lint, typecheck, the unit suites, the browser
 * tests — is advisory, so a red one can sit beside a merge that goes through.
 * Adding 15,764 tests to a job made them RUN; it did not make them gate.
 *
 * Listing those jobs individually as required checks is the obvious fix and it
 * does not work here, for two reasons this repository has both of:
 *
 *   - a job that is SKIPPED never reports, and a required check that never
 *     reports blocks the branch for ever. Every job here carries
 *     `if: needs.changes.outputs.inert != 'true'`, so a commit touching only
 *     inert paths skips them all — and could then never be merged.
 *   - a matrix job's check is named from the expression it interpolates
 *     (`Scaffold smoke (ubuntu-latest)`), so the list has to restate names the
 *     workflow generates, which is the same drift the lane check exists to stop.
 *
 * So one job depends on all of them and reports their verdict, and IT is the
 * required check. Jobs can be added and removed without touching a repository
 * setting, and nothing has to restate a name.
 *
 * Usage (in the workflow):
 *   RESULTS='${{ toJSON(needs) }}' INERT='${{ needs.changes.outputs.inert }}' \
 *   SUPERSEDED='${{ needs.changes.outputs.superseded }}' \
 *   DRAFT='${{ github.event.pull_request.draft == true }}' \
 *   DEFERRED_ON_DRAFT='e2e-postgres e2e-mysql' \
 *     node scripts/ci-gate.mjs
 */

/**
 * Whether a skipped job is acceptable, and the answer is almost never.
 *
 * 🔴 Treating `skipped` as a pass is how a gate stops gating: a job switched
 * off by an `if:` that no longer matches reports nothing, and a check reading
 * that as success is a green light nobody chose to give. It is accepted for
 * every job for exactly ONE reason, which the workflow states rather than this
 * inferring: `changes` decided the commit cannot affect anything it would have
 * verified. The only other skip accepted is narrower, a named job on a draft
 * pull request, which `deferredUntilReady` decides.
 *
 * A run a newer push to `main` superseded also skips its jobs, and that is
 * NOT a pass: nothing tested this commit, and the newer run may itself be
 * superseded before it tests anything. `gateVerdict` refuses it with its own
 * reason, and the catch-up workflow (`main-catch-up.yml`) tests `main`'s
 * newest commit while `main` keeps moving.
 */
export function skipIsAcceptable(inert) {
  return inert === "true";
}

/**
 * Whether a skipped job waits for a draft to be marked ready.
 *
 * A draft pull request runs no browser test: the workflow skips those jobs by
 * their own `if:` and runs them again on `ready_for_review`, and a draft cannot
 * be merged in between. So on a draft, and only for the jobs the workflow names
 * in `DEFERRED_ON_DRAFT`, a skip is the expected result. Every other job a
 * draft runs as before, and is held to the same verdict.
 */
export function deferredUntilReady(name, draft, deferredOnDraft) {
  return draft === "true" && deferredOnDraft.includes(name);
}

/** The job ids a workflow's `DEFERRED_ON_DRAFT` names, split on whitespace. */
export function parseDeferred(text) {
  return String(text ?? "")
    .split(/\s+/)
    .filter(Boolean);
}

/** Why a superseded run's gate does not pass, for the gate's message. */
export const SUPERSEDED_REASON =
  "a newer push to main superseded this run before its tests ran, so nothing " +
  "tested this commit here. main-catch-up.yml runs CI on main's newest commit " +
  "when no run has tested it.";

/**
 * The verdict for a set of job results.
 *
 * `results` is GitHub's `needs` context: a name to `{ result }` map, where
 * `result` is `success`, `failure`, `cancelled` or `skipped`.
 *
 * Fails closed twice over. An EMPTY set is refused rather than passed — a gate
 * that depends on nothing agrees with everything, and that is the shape a
 * mistyped `needs:` produces. And a result this does not recognise is refused
 * rather than assumed benign, because the set of outcomes is GitHub's to change.
 */
export function gateVerdict(
  results,
  inert,
  superseded = "false",
  { draft = "false", deferredOnDraft = [] } = {}
) {
  const entries = Object.entries(results ?? {});
  if (entries.length === 0) {
    return {
      ok: false,
      reasons: [
        "this gate depends on no job, so it has nothing to report. A gate " +
          "that needs nothing agrees with everything.",
      ],
    };
  }

  // Checked before the jobs: a superseded run skipped every one of them, and
  // its reason is the run's, not any one job's.
  if (superseded === "true") return { ok: false, reasons: [SUPERSEDED_REASON] };

  const reasons = [
    ...driftedNames(results, deferredOnDraft),
    ...entries.flatMap(([name, value]) => {
      const reason = jobReason(
        name,
        value?.result,
        inert,
        draft,
        deferredOnDraft
      );
      return reason === null ? [] : [reason];
    }),
  ];
  return { ok: reasons.length === 0, reasons };
}

/**
 * A name `DEFERRED_ON_DRAFT` lists that this gate does not need is a list that
 * has drifted from `needs:`. It is refused on every run rather than only on a
 * draft's, so the drift fails on the first commit that has it.
 */
function driftedNames(results, deferredOnDraft) {
  return deferredOnDraft
    .filter(name => !Object.hasOwn(results, name))
    .map(
      name =>
        `DEFERRED_ON_DRAFT names ${name}, which this gate does not need. The ` +
        "list and `needs:` have drifted apart."
    );
}

/** Why one job's result fails the gate, or null when it passes. */
function jobReason(name, result, inert, draft, deferredOnDraft) {
  if (result === "success") return null;
  if (result === "skipped") {
    if (skipIsAcceptable(inert)) return null;
    if (deferredUntilReady(name, draft, deferredOnDraft)) return null;
    return (
      `${name} was skipped, and this commit is not inert. A job that did ` +
      "not run has verified nothing."
    );
  }
  if (result === "failure" || result === "cancelled") {
    return `${name} reported ${result}.`;
  }
  return (
    `${name} reported ${JSON.stringify(result)}, which this does not know ` +
    "how to read. Refused rather than assumed to be good news."
  );
}

const invokedDirectly =
  process.argv[1] && process.argv[1].endsWith("ci-gate.mjs");

if (invokedDirectly) {
  const raw = process.env.RESULTS;
  if (typeof raw !== "string" || raw.trim() === "") {
    console.error(
      "ci-gate: RESULTS was not set, so no job's outcome could be read. The " +
        "workflow passes `toJSON(needs)`."
    );
    process.exit(2);
  }

  let results;
  try {
    results = JSON.parse(raw);
  } catch (error) {
    console.error(
      `ci-gate: RESULTS was not JSON (${error.message}). It began: ` +
        JSON.stringify(raw.slice(0, 200))
    );
    process.exit(2);
  }

  const inert = process.env.INERT;
  const superseded = process.env.SUPERSEDED ?? "false";
  const draft = process.env.DRAFT ?? "false";
  const deferredOnDraft = parseDeferred(process.env.DEFERRED_ON_DRAFT);
  const { ok, reasons } = gateVerdict(results, inert, superseded, {
    draft,
    deferredOnDraft,
  });

  // The population before the verdict, on the way past: a reader taking a green
  // gate as proof should be able to see WHAT it stood for.
  const names = Object.keys(results);
  console.log(`ci-gate: ${names.length} job(s) reported — ${names.join(", ")}`);
  if (superseded === "true") {
    console.log(`  ${SUPERSEDED_REASON}`);
  } else if (inert === "true") {
    console.log("  this commit is inert, so a skipped job is expected.");
  } else if (draft === "true" && deferredOnDraft.length > 0) {
    console.log(
      `  a draft pull request: ${deferredOnDraft.join(", ")} run once it is ` +
        "marked ready for review."
    );
  }

  if (!ok) {
    console.error("\nci-gate: FAILED\n");
    for (const reason of reasons) console.error(`  - ${reason}`);
    process.exit(1);
  }
  console.log("ci-gate: ok — every job this depends on passed.");
}
