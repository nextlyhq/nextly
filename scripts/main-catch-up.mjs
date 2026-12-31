#!/usr/bin/env node

/**
 * Starts a run of CI and of Integration on a branch's newest commit when no
 * run has tested it: `main`, and `dev`, the branch pull requests merge into,
 * each looked at on its own (one run of this script per branch).
 *
 * On a busy day every push to a branch supersedes the one before: each run sees
 * a newer one, skips its jobs, and its gate refuses rather than passes
 * (`scripts/ci-gate.mjs`). The newest commit's own run is the one meant to test
 * everything, but it too is superseded the moment another push lands, so
 * while merges keep coming nothing may test the branch at all. This runs on a
 * schedule (`.github/workflows/main-catch-up.yml`) and closes that gap: for
 * each workflow, if the newest commit has no run that tested it and none that
 * still can, it dispatches one. A dispatched run tests everything, so it
 * covers every change since the last commit that was tested.
 *
 * A run tested the commit when every job its verdict stands on, named below,
 * reached a verdict (`success` or `failure`): for CI, every job `CI gate`
 * needs; for Integration, every job that runs a suite. A run still queued or running may yet
 * test it, so it is left to finish; if a newer push supersedes it, the next
 * scheduled look dispatches. A commit gets one catch-up run, never a second:
 * when that run ends without testing it (a job cancelled or timed out), the
 * red or cancelled result stands for someone to read, and dispatching again
 * every two hours would only repeat it.
 *
 * Except when runners are starved. Then the newest commit's push run is always
 * still queued when this looks, and is superseded by the time it starts, so
 * waiting for it waits for ever while merges keep coming. Once the branch's last
 * verdict for a workflow is older than `MAX_VERDICT_AGE_MS`, a queued run no
 * longer counts and a run is dispatched on it; a dispatched run is never
 * skipped as superseded. One catch-up run at a time: while one is still on its
 * way, nothing more is started, so a slow queue never piles them up.
 *
 * It also says how long a branch has gone without its real-database tests. A
 * push run skipped as superseded concludes with every shard `skipped` and its
 * run reads green, so the branch can look tested while nothing ran. When the
 * newest commit Integration actually tested is more than `MAX_UNTESTED_GAP_MS`
 * older than the branch's head, a warning names both commits and the gap.
 *
 * Usage, in a workflow step: node scripts/main-catch-up.mjs [main|dev]
 * (main when no branch is named). Reads GITHUB_REPOSITORY, GH_TOKEN and, for
 * the warning's job summary, GITHUB_STEP_SUMMARY.
 */
import { appendFileSync } from "node:fs";

import { isCliEntry } from "./cli-entry.mjs";
import { githubJson, githubRequest } from "./github-api.mjs";
import { commandText } from "./workflow-context.mjs";

/**
 * The workflows to keep tested on each branch, with the jobs each verdict stands
 * on: for CI, every job `CI gate` needs; for Integration, every job that runs
 * a suite (each shard of every leg, since all three are sharded). A name
 * ending in " (" stands for a matrix job's every instance, whose names add the
 * matrix value. A test holds each list to the workflow file.
 */
export const WORKFLOWS = {
  "ci.yml": [
    "Decide what this commit can affect",
    "Comment convention (describes code, not process)",
    "Lint / Typecheck / Test / Build",
    "Unit tests (nextly)",
    "Unit tests (admin)",
    "Published admin build",
    "CLI entry guard (",
    "Browser tests (PostgreSQL)",
    "Browser tests (MySQL)",
    // Not in CI gate (it does not block a merge), but a commit whose browser
    // suite never reached a verdict is not tested. Every part of it, by the
    // prefix its parts' names share.
    "Browser tests part (",
    // Not in CI gate either, and the only check of a production build after a
    // merge. A push run rarely reaches it, since newer pushes cancel or
    // supersede it, so a commit is tested only once it has a verdict here too.
    "Production browser tests",
  ],
  "integration.yml": [
    "Integration (postgres) shard (1)",
    "Integration (postgres) shard (2)",
    "Integration (postgres) shard (3)",
    "Integration (postgres) shard (4)",
    "Integration (postgres) shard (5)",
    "Integration (postgres) shard (6)",
    "Integration (postgres) shard (7)",
    "Integration (postgres) shard (8)",
    "Integration (postgres) shard (9)",
    "Integration (mysql) shard (1)",
    "Integration (mysql) shard (2)",
    "Integration (mysql) shard (3)",
    "Integration (mysql) shard (4)",
    "Integration (mysql) shard (5)",
    "Integration (mysql) shard (6)",
    "Integration (mysql) shard (7)",
    "Integration (mysql) shard (8)",
    "Integration (mysql) shard (9)",
    "Integration (mysql) shard (10)",
    "Integration (mysql) shard (11)",
    "Integration (mysql) shard (12)",
    "Integration (mysql) shard (13)",
    "Integration (mysql) shard (14)",
    "Integration (sqlite) shard (1)",
    "Integration (sqlite) shard (2)",
    "Integration (sqlite) shard (3)",
    "Integration (sqlite) shard (4)",
  ],
};

/** The branches this keeps tested. */
export const BRANCHES = ["main", "dev"];

/** How old a branch's last verdict may grow before a queued run stops counting as on its way. */
export const MAX_VERDICT_AGE_MS = 3 * 3_600_000;

/** How far, by commit time, the newest commit a workflow tested may trail the branch's head before a warning. */
export const MAX_UNTESTED_GAP_MS = 6 * 3_600_000;

/** The workflows whose untested gap is reported: the real-database suites, which nothing else on a branch runs. */
const GAP_WORKFLOWS = ["integration.yml"];

/** The events whose runs on a branch test a commit of it. */
const MAIN_EVENTS = new Set(["push", "workflow_dispatch"]);

const VERDICTS = new Set(["success", "failure"]);

/**
 * What to do for one workflow at a branch's newest commit: nothing when a run
 * tested it or still might, dispatch when none did.
 *
 * @returns {Promise<{ action: "none" | "dispatch", reason: string }>}
 */
export async function decision(workflow, sha, { repository, context, now = Date.now(), branch = "main" }) {
  const { workflow_runs: listed } = await githubJson(`repos/${repository}/actions/workflows/${workflow}/runs?branch=${branch}&head_sha=${sha}&per_page=20`, context);
  const runs = listed.filter(run => MAIN_EVENTS.has(run.event));
  // A commit gets one catch-up: one dispatched for it, finished or not, stands.
  const caughtUp = runs.find(run => run.event === "workflow_dispatch");
  if (caughtUp) return { action: "none", reason: `catch-up run ${caughtUp.id} of ${sha.slice(0, 9)} is ${caughtUp.status}; its result stands` };
  // One catch-up at a time across the branch, whatever this commit's own runs did.
  const pending = await pendingCatchUp(workflow, { repository, context, branch });
  if (pending) return { action: "none", reason: `catch-up run ${pending.id} is ${pending.status}; one at a time` };
  // A run that has started is testing the commit, or will finish superseded
  // within seconds; only one still waiting for a runner may wait for ever.
  const started = runs.find(run => run.status === "in_progress");
  if (started) return { action: "none", reason: `run ${started.id} of ${sha.slice(0, 9)} is in progress and may still test it` };
  const waiting = runs.find(run => run.status !== "completed");
  if (waiting) {
    const verdict = await lastVerdict(workflow, await recentRuns(workflow, { repository, context, branch }), { repository, context });
    const age = verdict ? now - Date.parse(verdict.updated_at) : Infinity;
    if (age <= MAX_VERDICT_AGE_MS) {
      return { action: "none", reason: `run ${waiting.id} of ${sha.slice(0, 9)} is ${waiting.status} and may still test it` };
    }
    const since = verdict ? `${(age / 3_600_000).toFixed(1)} h ago (run ${verdict.id})` : `not in ${branch}'s recent runs`;
    return { action: "dispatch", reason: `run ${waiting.id} of ${sha.slice(0, 9)} is ${waiting.status}, but ${branch}'s last verdict was ${since}` };
  }
  for (const run of runs) {
    const { jobs } = await githubJson(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`, context);
    if (tested(jobs, WORKFLOWS[workflow])) return { action: "none", reason: `run ${run.id} tested ${sha.slice(0, 9)}` };
  }
  return { action: "dispatch", reason: `no run tested ${sha.slice(0, 9)}` };
}

/**
 * A catch-up run of the workflow on the branch still on its way, or none. Asked for
 * by its event rather than found among the branch's recent runs: under starvation a
 * queued catch-up can sit behind more push runs than one page holds. Catch-ups
 * run one at a time, so the newest few hold any still going.
 */
async function pendingCatchUp(workflow, { repository, context, branch }) {
  const { workflow_runs: listed } = await githubJson(
    `repos/${repository}/actions/workflows/${workflow}/runs?branch=${branch}&event=workflow_dispatch&per_page=20`,
    context
  );
  return listed.find(run => run.status !== "completed");
}

/** The branch's recent runs of a workflow that can test a commit of it, newest first. */
async function recentRuns(workflow, { repository, context, branch }) {
  const { workflow_runs: listed } = await githubJson(`repos/${repository}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=50`, context);
  return listed.filter(run => MAIN_EVENTS.has(run.event));
}

/**
 * The newest of `runs` that tested its commit, or none. Only the newest
 * `VERDICT_SCAN` finished runs are read, a request each: under starvation most
 * of them were skipped as superseded, and that many without a verdict already
 * means the branch has gone untested too long.
 */
const VERDICT_SCAN = 20;
async function lastVerdict(workflow, runs, { repository, context }) {
  for (const run of runs.filter(entry => entry.status === "completed").slice(0, VERDICT_SCAN)) {
    const { jobs } = await githubJson(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`, context);
    if (tested(jobs, WORKFLOWS[workflow])) return run;
  }
  return null;
}

/** Whether every job the verdict stands on is present and reached one; a matrix name stands for all its instances, and at least one. */
function tested(jobs, gated) {
  return gated.every(name => {
    const matching = name.endsWith(" (") ? jobs.filter(job => job.name.startsWith(name)) : jobs.filter(job => job.name === name);
    return matching.length > 0 && matching.every(job => VERDICTS.has(job.conclusion));
  });
}

/**
 * The warning for a workflow whose newest tested commit trails the branch's
 * head by more than `MAX_UNTESTED_GAP_MS` of commit time, or none. Commit
 * times rather than run times: a commit tested late is still that commit.
 * When either time cannot be read, nothing is claimed either way.
 */
export async function untestedGap(workflow, head, { repository, context, branch }) {
  const headTime = Date.parse(head.commit?.committer?.date ?? "");
  if (Number.isNaN(headTime)) return null;
  const verdict = await lastVerdict(workflow, await recentRuns(workflow, { repository, context, branch }), { repository, context });
  if (!verdict) return `no run of ${workflow} on ${branch} tested a commit in its last ${VERDICT_SCAN} finished runs; its head ${head.sha.slice(0, 9)} is untested`;
  const testedTime = Date.parse(verdict.head_commit?.timestamp ?? "");
  if (Number.isNaN(testedTime)) return null;
  const gap = headTime - testedTime;
  if (gap <= MAX_UNTESTED_GAP_MS) return null;
  return `the newest commit ${workflow} tested on ${branch} is ${verdict.head_sha.slice(0, 9)} (run ${verdict.id}), ${(gap / 3_600_000).toFixed(1)} h of commits behind its head ${head.sha.slice(0, 9)}`;
}

/**
 * Looks at the branch's newest commit for each workflow, dispatches where none
 * tested it, and returns the exit code. A branch this does not keep tested is
 * refused rather than looked at: a dispatch names the ref it runs on.
 */
export async function main(env = process.env, { fetchImpl = fetch, now = Date.now(), branch = "main" } = {}) {
  if (!BRANCHES.includes(branch)) {
    console.log(`::error title=Main catch-up::${commandText(`${branch} is not a branch this keeps tested (${BRANCHES.join(", ")})`)}`);
    return 2;
  }
  const repository = env.GITHUB_REPOSITORY;
  const context = { token: env.GH_TOKEN, fetchImpl };
  try {
    const head = await githubJson(`repos/${repository}/commits/${branch}`, context);
    const { sha } = head;
    for (const workflow of Object.keys(WORKFLOWS)) {
      const { action, reason } = await decision(workflow, sha, { repository, context, now, branch });
      console.log(`main-catch-up: ${branch}: ${workflow}: ${action} (${reason})`);
      if (action === "dispatch") await dispatch(workflow, branch, repository, context);
    }
    for (const workflow of GAP_WORKFLOWS) {
      const warning = await untestedGap(workflow, head, { repository, context, branch });
      if (!warning) continue;
      console.log(`::warning title=Untested on ${branch}::${commandText(warning)}`);
      // The job summary is where a reader of the run looks first; the annotation alone is easy to miss.
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### Untested on ${branch}\n\n${warning}\n\n`);
    }
    return 0;
  } catch (error) {
    console.log(`::error title=Main catch-up::${commandText(`could not check or start ${branch}'s runs (${error.message})`)}`);
    return 1;
  }
}

/** Starts one run of the workflow on the branch; GitHub answers 204 when it is accepted. */
async function dispatch(workflow, branch, repository, context) {
  const response = await githubRequest(`repos/${repository}/actions/workflows/${workflow}/dispatches`, context, "POST", { ref: branch });
  if (!response.ok) throw new Error(`dispatching ${workflow}: HTTP ${response.status}`);
}

if (isCliEntry(import.meta.url)) process.exit(await main(process.env, { branch: process.argv[2] ?? "main" }));
