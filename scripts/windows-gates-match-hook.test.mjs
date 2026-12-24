/**
 * The Windows jobs in `ci.yml` run the gates `.husky/pre-push` runs, no more
 * and no fewer.
 *
 * The hook skips itself in CI, so the jobs list the hook's gates on their own.
 * A gate added to one and not the other would leave a Windows-only failure in
 * it unreported, or report one the hook never meets.
 *
 * The unit suites are split across the jobs, so the split is checked too: the
 * jobs together run each workspace's suite once. turbo is asked which suites
 * each job's filters select, as `check-test-lanes.mjs` asks it for the Linux
 * lanes, so a filter is never read here for what it means.
 *
 * A gate is read as `hook-gates.mjs` reads one: a line that runs `pnpm`,
 * named by what it runs, its options not compared. A gate written another way,
 * such as `node scripts/…`, is not read, so give a new gate a `pnpm` script.
 *
 * The one exception is deliberate: the checks the hook runs through
 * `scripts/prepush-checks.mjs` are CI's own quick offline checks, which run in
 * CI's Linux `ci` and `comments` jobs, not in these. Which of those the hook
 * runs is held by `prepush-ci-checks.test.mjs`, against the same list the
 * runner reads, so they are not compared with the Windows jobs here.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

import { packagesInPlan } from "./check-test-lanes.mjs";
import { gatesIn } from "./hook-gates.mjs";
import { parseTurboPlan } from "./turbo-plan.mjs";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** Each plan is a turbo start, which takes seconds, and Vitest allows a case five. */
const PLAN_TIMEOUT_MS = 180_000;

const TURBO_TEST_LINE = /^\s*pnpm\s+turbo\s+test\b(.*)$/m;

const FILTER = /--filter=(?:'([^']*)'|(\S+))/g;

/** The `--filter` values on a script's `turbo test` line, or null when it has no such line. */
export function testFiltersIn(text) {
  const line = TURBO_TEST_LINE.exec(text);
  if (!line) return null;
  return [...line[1].matchAll(FILTER)].map(match => match[1] ?? match[2]);
}

/** The workspaces whose suites turbo runs when `turbo test` is given these filters. */
function suitesRun(filters) {
  const raw = execFileSync(
    "pnpm",
    [
      "exec",
      "turbo",
      "run",
      "test",
      "--dry=json",
      ...filters.map(filter => `--filter=${filter}`),
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
  return packagesInPlan(
    parseTurboPlan(raw, "turbo run test --dry=json"),
    "test"
  );
}

const hookGates = gatesIn(
  readFileSync(join(root, ".husky", "pre-push"), "utf8")
);
const jobs = load(
  readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8")
).jobs;
/** The script of each Windows job: the steps it runs, joined. */
const windowsJobs = Object.keys(jobs)
  .filter(key => key.startsWith("windows-gates"))
  .map(key => jobs[key].steps.map(step => step.run ?? "").join("\n"));
const jobGates = gatesIn(windowsJobs.join("\n"));

describe("the Windows jobs and the pre-push hook", () => {
  it("reads the gates the hook runs, so an empty match cannot pass", () => {
    for (const gate of [
      "lint:design",
      "build",
      "turbo check-types",
      "turbo test",
    ]) {
      expect(hookGates).toContain(gate);
    }
  });

  it("run the same gates", () => {
    expect([...jobGates].sort()).toEqual([...hookGates].sort());
  });

  it(
    "run each workspace's suite once between them",
    () => {
      const split = windowsJobs
        .map(script => testFiltersIn(script))
        .filter(filters => filters !== null);
      // More than one job, or this would compare an unfiltered run with itself.
      expect(split.length).toBeGreaterThan(1);
      const everySuite = suitesRun([]).sort();
      expect(everySuite.length).toBeGreaterThan(0);
      // `everySuite` names each workspace once, so equality rules out both a
      // suite no job runs and one two jobs run.
      expect(split.flatMap(filters => suitesRun(filters)).sort()).toEqual(
        everySuite
      );
    },
    PLAN_TIMEOUT_MS
  );

  it("reads a job's filters as turbo receives them", () => {
    expect(
      testFiltersIn(
        "pnpm turbo test --continue --filter='!nextly' --filter=@nextlyhq/admin -- --maxWorkers=2"
      )
    ).toEqual(["!nextly", "@nextlyhq/admin"]);
    expect(
      testFiltersIn("pnpm turbo test --continue -- --maxWorkers=2")
    ).toEqual([]);
    expect(
      testFiltersIn("pnpm turbo lint --continue --filter=./packages/*")
    ).toBeNull();
  });

  it("name a gate by what it runs, not by its options", () => {
    expect(
      gatesIn(
        [
          "pnpm lint:design",
          "pnpm run build",
          "pnpm turbo lint --continue \\",
          "  pnpm turbo test --continue $GATE_FILTERS -- --maxWorkers=2",
          "  if ! TURBO_SCM_BASE=origin/main pnpm turbo check-types --affected; then",
          "pnpm install --frozen-lockfile",
          "# pnpm lint:not-a-gate is a comment",
        ].join("\n")
      )
    ).toEqual(
      new Set([
        "lint:design",
        "build",
        "turbo lint",
        "turbo test",
        "turbo check-types",
      ])
    );
  });
});
