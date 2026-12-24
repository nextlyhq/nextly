/**
 * The list of CI's blocking checks agrees with CI and with the pre-push hook.
 *
 * Read from the real workflow and the real hook first: the list must name
 * every step of every job CI's gate needs, name none CI no longer runs, and
 * claim no check the hook does not run. Then each way it can drift is planted
 * into a copy of the real files, and the drift must be found, naming the
 * check: a step CI gains, a step CI drops, a hook gate removed, a runner phase
 * the hook stops starting, a command that differs from CI's, and a step left
 * to CI with no reason.
 *
 * @module prepush-ci-checks.test
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CI_CHECKS,
  GATE_JOB,
  listProblems,
  PHASES,
  REASONS,
  runnerChecks,
  runnerPhasesIn,
  WORKFLOW,
} from "./prepush-ci-checks.mjs";
import { jobNeeds, jobSteps } from "./workflow-run-blocks.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const workflowText = readFileSync(join(ROOT, WORKFLOW), "utf8");
const hookText = readFileSync(join(ROOT, ".husky", "pre-push"), "utf8");

/** The workflow with `find` replaced by `replace`, which must be there once. */
function withWorkflow(find, replace) {
  expect(workflowText.split(find)).toHaveLength(2);
  return workflowText.replace(find, replace);
}

/** The hook with the line `line` taken out, which must be there once. */
function hookWithout(line) {
  const lines = hookText.split("\n");
  expect(lines.filter(candidate => candidate === line)).toHaveLength(1);
  return lines.filter(candidate => candidate !== line).join("\n");
}

describe("the list of CI's blocking checks", () => {
  it("reads CI's blocking jobs and their steps, so an empty comparison cannot pass", () => {
    const blocking = jobNeeds(workflowText, GATE_JOB);
    expect(blocking).toEqual(expect.arrayContaining(["ci", "comments"]));
    const steps = jobSteps(workflowText, WORKFLOW);
    const named = blocking.flatMap(job => steps.get(job) ?? []);
    // 75 steps on the day the list was written; fewer than 60 means the
    // reader lost some, not that CI shed a fifth of its checks.
    expect(named.length).toBeGreaterThan(60);
  });

  it("agrees with CI's workflow and the pre-push hook", () => {
    expect(listProblems({ workflowText, hookText })).toEqual([]);
  });

  it("gives every step left to CI one of its reasons and what makes it so", () => {
    for (const steps of Object.values(CI_CHECKS)) {
      for (const how of Object.values(steps)) {
        if (how.before !== null) continue;
        expect(Object.keys(REASONS)).toContain(how.reason);
        expect(how.why.length).toBeGreaterThan(0);
      }
    }
  });

  it("runs the drizzle checks before the build, and the doc-sample check after it", () => {
    const source = runnerChecks("source").map(check => check.command);
    expect(source).toEqual(
      expect.arrayContaining([
        "pnpm check:drizzle-v1-legacy",
        "pnpm check:drizzle-kit-pin",
      ])
    );
    expect(runnerChecks("docs").map(check => check.command)).toEqual([
      "pnpm check:doc-samples",
    ]);
    for (const phase of PHASES)
      expect(runnerChecks(phase).length).toBeGreaterThanOrEqual(0);
  });

  it("reads which runner phases the hook starts", () => {
    expect(runnerPhasesIn(hookText)).toEqual(new Set(["source", "built"]));
    expect(
      runnerPhasesIn("# node scripts/prepush-checks.mjs source\n")
    ).toEqual(new Set());
  });
});

describe("the list's drift test finds each way it can drift", () => {
  it("a step CI adds to a blocking job, named by its job and step", () => {
    const problems = listProblems({
      workflowText: withWorkflow(
        "      - name: Check drizzle-kit pin\n",
        "      - name: A new offline check\n        run: pnpm check:something-new\n\n      - name: Check drizzle-kit pin\n"
      ),
      hookText,
    });
    expect(problems).toEqual([
      `CI's ci job runs "A new offline check", which the list does not name: say whether the pre-push runs it, or why it is left to CI`,
    ]);
  });

  it("a step CI adds with no name", () => {
    const problems = listProblems({
      workflowText: withWorkflow(
        "      - name: Check drizzle-kit pin\n",
        "      - run: pnpm check:something-new\n\n      - name: Check drizzle-kit pin\n"
      ),
      hookText,
    });
    expect(problems).toEqual([
      "CI's ci job runs a step with no name (`pnpm check:something-new`); name it and add it to the list",
    ]);
  });

  it("a step CI no longer runs", () => {
    const problems = listProblems({
      workflowText: withWorkflow(
        "      - name: Dev concurrency gate (persistent task count)\n",
        "      - name: Dev concurrency gate, renamed\n"
      ),
      hookText,
      list: CI_CHECKS,
    });
    expect(problems).toContain(
      `the list names "Dev concurrency gate (persistent task count)" in CI's ci job, which no longer runs it`
    );
  });

  it("a gate the list says the hook runs, taken out of the hook", () => {
    expect(
      listProblems({ workflowText, hookText: hookWithout("pnpm lint:design") })
    ).toEqual([
      'the list says the pre-push runs "Design tokens lint" (ci) as `pnpm lint:design`, and .husky/pre-push does not',
    ]);
  });

  it("a runner phase the hook stops starting, naming every check it held", () => {
    const problems = listProblems({
      workflowText,
      hookText: hookWithout("node scripts/prepush-checks.mjs source"),
    });
    expect(problems).toContain(
      'the list says the pre-push runs "Drizzle v1 legacy gate" (ci), and .husky/pre-push never starts `node scripts/prepush-checks.mjs source`'
    );
    expect(problems).toHaveLength(runnerChecks("source").length);
  });

  it("a runner command that is not CI's", () => {
    const problems = listProblems({
      workflowText: withWorkflow(
        "        run: pnpm check:drizzle-v1-legacy\n",
        "        run: pnpm check:drizzle-v1-legacy --strict\n"
      ),
      hookText,
    });
    expect(problems).toEqual([
      'the list runs `pnpm check:drizzle-v1-legacy` for "Drizzle v1 legacy gate" (ci), and CI runs `pnpm check:drizzle-v1-legacy --strict`',
    ]);
  });

  it("a step left to CI with no reason, and a job the gate does not need", () => {
    const list = {
      ...CI_CHECKS,
      ci: { ...CI_CHECKS.ci, Lint: { before: null, reason: "taste", why: "" } },
      "not-a-blocking-job": {},
    };
    expect(listProblems({ workflowText, hookText, list })).toEqual([
      `the list leaves "Lint" (ci) to CI without one of its reasons and what makes it so`,
      "the list names the job not-a-blocking-job, which CI's gate job does not need",
    ]);
  });

  it("a gate job that needs nothing, rather than an empty pass", () => {
    expect(
      listProblems({
        workflowText: "jobs:\n  gate:\n    steps: []\n",
        hookText,
      })
    ).toEqual([
      `${WORKFLOW}'s gate job needs no jobs, so there is nothing to compare the list with`,
    ]);
  });
});
