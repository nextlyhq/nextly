/**
 * When the catch-up starts a run on main's newest commit, against a stand-in
 * for the GitHub API that answers only the routes a case gives it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { load } from "js-yaml";
import { describe, expect, it, vi } from "vitest";

import { BRANCHES, MAX_VERDICT_AGE_MS, WORKFLOWS, main } from "./main-catch-up.mjs";

const REPO = "nextlyhq/nextly";
const SHA = "c".repeat(40);
const env = { GITHUB_REPOSITORY: REPO };
/** The clock every case reads, and times relative to it. */
const NOW = Date.parse("2026-10-27T12:00:00Z");
const hoursAgo = hours => new Date(NOW - hours * 3_600_000).toISOString();

const runsOf = (workflow, branch = "main") => `GET repos/${REPO}/actions/workflows/${workflow}/runs?branch=${branch}&head_sha=${SHA}&per_page=20`;
const recentOf = (workflow, branch = "main") => `GET repos/${REPO}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=50`;
const catchUpsOf = (workflow, branch = "main") =>
  `GET repos/${REPO}/actions/workflows/${workflow}/runs?branch=${branch}&event=workflow_dispatch&per_page=20`;
const jobsOf = id => `GET repos/${REPO}/actions/runs/${id}/jobs?per_page=100`;
const dispatchOf = workflow => `POST repos/${REPO}/actions/workflows/${workflow}/dispatches`;

/** A fetch answering each route given, 204 to a dispatch, and 404 to anything else, recording every call and body. */
function api(routes) {
  const calls = [];
  const fetchImpl = async (url, { method = "GET", body } = {}) => {
    const key = `${method} ${url.replace("https://api.github.com/", "")}`;
    calls.push({ key, body });
    if (method === "POST") return { ok: true, status: 204 };
    const answer = routes[key];
    return answer === undefined ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => answer };
  };
  return { fetchImpl, calls, dispatched: () => calls.filter(call => call.key.startsWith("POST")).map(call => call.key) };
}

const headOf = (branch = "main") => ({ [`GET repos/${REPO}/commits/${branch}`]: { sha: SHA } });
/** A job by its listed name; a matrix name (ending " (") gets an instance's value. */
const job = (name, conclusion) => ({ name: name.endsWith(" (") ? `${name}ubuntu-latest)` : name, conclusion });
const testedJobs = workflow => ({ jobs: WORKFLOWS[workflow].map(name => job(name, "success")) });
const skippedJobs = workflow => ({ jobs: WORKFLOWS[workflow].map(name => job(name, "skipped")) });

/**
 * Every workflow with the given runs on the newest commit, and those runs'
 * jobs. Main's recent runs are those plus an earlier commit's run that tested
 * it `lastVerdict` hours ago (one hour, unless a case says otherwise), and any
 * `extra` runs a case adds. All on `branch`, main unless a case names another.
 */
function routesWith(runFor, jobsFor, { lastVerdict = 1, extra = () => [], branch = "main" } = {}) {
  const routes = { ...headOf(branch) };
  for (const [at, workflow] of Object.keys(WORKFLOWS).entries()) {
    // A case may give the newest commit one run or several.
    const onHead = [].concat(runFor(workflow, at + 1) ?? []);
    routes[runsOf(workflow, branch)] = { workflow_runs: onHead };
    for (const run of onHead) routes[jobsOf(run.id)] = jobsFor(workflow);
    const earlier = { id: 100 + at, event: "push", status: "completed", updated_at: hoursAgo(lastVerdict) };
    routes[jobsOf(earlier.id)] = testedJobs(workflow);
    routes[recentOf(workflow, branch)] = { workflow_runs: [...extra(workflow, at), ...onHead, earlier] };
    routes[catchUpsOf(workflow, branch)] = { workflow_runs: [...extra(workflow, at), ...onHead].filter(run => run.event === "workflow_dispatch") };
  }
  return routes;
}

describe("the catch-up on main's newest commit", () => {
  it("starts nothing when a run already tested it", async () => {
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), testedJobs));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("counts a failed test job as tested: it judged the commit, and main shows it red", async () => {
    const failed = workflow => ({ jobs: WORKFLOWS[workflow].map(name => job(name, "failure")) });
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), failed));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("starts nothing while a run is still on its way, which may yet test it", async () => {
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "queued" }), skippedJobs));
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  /*
   * Under runner starvation the newest commit's push run is always still
   * queued when the catch-up looks, and is superseded by the time it starts:
   * waiting for it would wait forever while merges keep coming. Past the
   * verdict's age limit, a dispatched run tests main whatever is queued, and
   * a dispatched run is never skipped as superseded.
   */
  it("starts a run when one is still queued but main's last verdict is four hours old", async () => {
    expect(MAX_VERDICT_AGE_MS).toBe(3 * 3_600_000);
    const { fetchImpl, dispatched } = api(
      routesWith((_, id) => ({ id, event: "push", status: "queued" }), skippedJobs, { lastVerdict: 4 })
    );
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual(Object.keys(WORKFLOWS).map(dispatchOf));
  });

  it("starts nothing while a catch-up run is still on its way, however old the last verdict", async () => {
    const pending = (_, at) => [{ id: 200 + at, event: "workflow_dispatch", status: "queued" }];
    const { fetchImpl, dispatched } = api(
      routesWith((_, id) => ({ id, event: "push", status: "queued" }), skippedJobs, { lastVerdict: 10, extra: pending })
    );
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("starts nothing for a commit whose catch-up already ran, though its push run is still queued and the verdict old", async () => {
    const both = (_, id) => [
      { id, event: "push", status: "queued" },
      { id: 300 + id, event: "workflow_dispatch", status: "completed" },
    ];
    const { fetchImpl, dispatched } = api(routesWith(both, skippedJobs, { lastVerdict: 10 }));
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("starts nothing while a catch-up on an older commit is on its way, whatever the newest commit's runs did", async () => {
    // The newest commit's push run finished superseded, so it tested nothing;
    // one catch-up at a time still holds.
    const pending = (_, at) => [{ id: 200 + at, event: "workflow_dispatch", status: "in_progress" }];
    const { fetchImpl, dispatched } = api(
      routesWith((_, id) => ({ id, event: "push", status: "completed" }), skippedJobs, { extra: pending })
    );
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("starts nothing while a catch-up is on its way, though fifty newer push runs push it off main's recent runs", async () => {
    // Under starvation a queued catch-up can sit behind more push runs than
    // one page of main's recent runs holds; it still counts.
    const pending = (_, at) => [{ id: 200 + at, event: "workflow_dispatch", status: "queued" }];
    const routes = routesWith((_, id) => ({ id, event: "push", status: "queued" }), skippedJobs, { lastVerdict: 10, extra: pending });
    for (const workflow of Object.keys(WORKFLOWS)) {
      routes[recentOf(workflow)].workflow_runs = routes[recentOf(workflow)].workflow_runs.filter(run => run.event === "push");
    }
    const { fetchImpl, dispatched } = api(routes);
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("leaves a push run that has started to finish, however old the last verdict", async () => {
    // Only a run still waiting for a runner can be superseded before it
    // starts; one in progress is already testing the commit.
    const { fetchImpl, dispatched } = api(
      routesWith((_, id) => ({ id, event: "push", status: "in_progress" }), skippedJobs, { lastVerdict: 10 })
    );
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("counts a CI run with one part of its Browser tests cancelled as not tested", async () => {
    // The other parts passing does not make up for it: the cancelled part's
    // specs never reached a verdict.
    const browserCancelled = workflow => ({
      jobs: WORKFLOWS[workflow].flatMap(name =>
        name === "Browser tests part ("
          ? [job(`${name}suite 1 of 3)`, "success"), job(`${name}page builder 2 of 3)`, "cancelled")]
          : [job(name, "success")]
      ),
    });
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), browserCancelled));
    expect(await main(env, { fetchImpl, now: NOW })).toBe(0);
    expect(dispatched()).toEqual([dispatchOf("ci.yml")]);
  });

  it("counts a CI run whose production browser tests reached no verdict as not tested, and starts one", async () => {
    // Every other job judged the commit. The production tests are the only
    // check of a production build after a merge, and a push run rarely reaches
    // them, so a commit is not tested until they have a verdict too.
    for (const conclusion of ["skipped", "cancelled"]) {
      const productionMissing = workflow => ({
        jobs: WORKFLOWS[workflow].map(name => job(name, name === "Production browser tests" ? conclusion : "success")),
      });
      const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), productionMissing));
      expect(await main(env, { fetchImpl, now: NOW }), conclusion).toBe(0);
      expect(dispatched(), conclusion).toEqual([dispatchOf("ci.yml")]);
    }
  });

  it("starts nothing once the production browser tests reached a verdict, a failure included", async () => {
    for (const conclusion of ["success", "failure"]) {
      const productionJudged = workflow => ({
        jobs: WORKFLOWS[workflow].map(name => job(name, name === "Production browser tests" ? conclusion : "success")),
      });
      const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), productionJudged));
      expect(await main(env, { fetchImpl, now: NOW }), conclusion).toBe(0);
      expect(dispatched(), conclusion).toEqual([]);
    }
  });

  it("starts a run of each workflow on main when the newest commit's runs were superseded", async () => {
    const { fetchImpl, calls, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), skippedJobs));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toEqual(Object.keys(WORKFLOWS).map(dispatchOf));
    for (const call of calls.filter(entry => entry.key.startsWith("POST"))) expect(JSON.parse(call.body)).toEqual({ ref: "main" });
  });

  it("starts one when the commit has no run at all, and ignores runs of other events", async () => {
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "schedule", status: "completed" }), testedJobs));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toEqual(Object.keys(WORKFLOWS).map(dispatchOf));
  });

  it("does not count a run missing one of its substantive jobs as tested", async () => {
    const partial = workflow => ({ jobs: WORKFLOWS[workflow].slice(0, -1).map(name => job(name, "success")) });
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), partial));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toContain(dispatchOf("integration.yml"));
  });

  it("does not count a run as tested when a job the gate needs was cancelled, though the build passed", async () => {
    const oneCancelled = workflow => ({ jobs: WORKFLOWS[workflow].map(name => job(name, name === "Unit tests (nextly)" ? "cancelled" : "success")) });
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), oneCancelled));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toEqual([dispatchOf("ci.yml")]);
  });

  it("needs every instance of a matrix job to reach a verdict", async () => {
    const instanceTimedOut = workflow => ({
      jobs: [...WORKFLOWS[workflow].map(name => job(name, "success")), ...(workflow === "ci.yml" ? [{ name: "CLI entry guard (windows-latest)", conclusion: "timed_out" }] : [])],
    });
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), instanceTimedOut));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toEqual([dispatchOf("ci.yml")]);
  });

  it("starts a commit's catch-up once: a finished catch-up run that tested nothing is left to stand", async () => {
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "workflow_dispatch", status: "completed" }), skippedJobs));
    expect(await main(env, { fetchImpl })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("fails, starting nothing, when main's runs cannot be read", async () => {
    const { fetchImpl, dispatched } = api({});
    expect(await main(env, { fetchImpl })).toBe(1);
    expect(dispatched()).toEqual([]);
  });
});

describe("the catch-up on dev's newest commit", () => {
  it("reads dev's runs and starts each workflow on dev, never on main", async () => {
    const { fetchImpl, calls, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), skippedJobs, { branch: "dev" }));
    expect(await main(env, { fetchImpl, branch: "dev" })).toBe(0);
    expect(dispatched()).toEqual(Object.keys(WORKFLOWS).map(dispatchOf));
    for (const call of calls.filter(entry => entry.key.startsWith("POST"))) expect(JSON.parse(call.body)).toEqual({ ref: "dev" });
    expect(calls.filter(call => call.key.includes("branch=main") || call.key.endsWith("commits/main"))).toEqual([]);
  });

  it("starts nothing on dev when a run already tested its newest commit", async () => {
    const { fetchImpl, dispatched } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), testedJobs, { branch: "dev" }));
    expect(await main(env, { fetchImpl, branch: "dev" })).toBe(0);
    expect(dispatched()).toEqual([]);
  });

  it("refuses a branch it does not keep tested, reading and starting nothing", async () => {
    const { fetchImpl, calls } = api(routesWith((_, id) => ({ id, event: "push", status: "completed" }), skippedJobs, { branch: "feature" }));
    expect(await main(env, { fetchImpl, branch: "feature" })).toBe(2);
    expect(calls).toEqual([]);
  });

  it("is run for every branch it keeps tested, by the workflow", () => {
    const workflow = load(readFileSync(new URL("../.github/workflows/main-catch-up.yml", import.meta.url), "utf8"));
    const commands = workflow.jobs["catch-up"].steps.map(step => step.run).filter(Boolean);
    expect(commands).toEqual(BRANCHES.map(branch => `node scripts/main-catch-up.mjs ${branch}`));
    expect((workflow.on ?? workflow[true]).push.branches).toEqual(BRANCHES);
  });
});

describe("the jobs it reads as testing a commit", () => {
  /*
   * A commit is tested when every job its workflow's verdict stands on reached
   * one. For CI that is every job `CI gate` needs; reading a narrower list
   * would call a commit tested while one of the gate's jobs never ran.
   */
  const workflowFile = name => load(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"));
  const listedName = job => String(job.name).replace(/\$\{\{[^}]*\}\}\)$/, "");

  it("ci.yml: every job CI gate needs, a matrix job by its name before the matrix value, Browser tests and Production browser tests", () => {
    // Neither browser suite is in the gate (they do not block a merge), but a
    // commit whose browser suites never reached a verdict is not tested: a red
    // browser run on main is how a broken admin first shows, and the production
    // suite is the only check of a production build after a merge.
    const ci = workflowFile("ci.yml");
    expect(WORKFLOWS["ci.yml"]).toEqual([
      ...ci.jobs.gate.needs.map(id => listedName(ci.jobs[id])),
      listedName(ci.jobs.e2e),
      listedName(ci.jobs["e2e-production"]),
    ]);
  });

  it("integration.yml: every job that runs a suite, the same jobs its superseded check reads", () => {
    // A sharded leg's own job only reports its shards' verdict; the shards
    // are what run the suite, so they are what a tested commit needs.
    const integration = workflowFile("integration.yml");
    const ask = integration.jobs.changes.steps.find(step => String(step.uses).includes("superseded-on-main"));
    expect(String(ask.with["substantive-job"]).split("\n").map(name => name.trim()).filter(Boolean)).toEqual(WORKFLOWS["integration.yml"]);
    const sharded = Object.values(integration.jobs).filter(entry => entry.strategy?.matrix?.shard);
    for (const leg of sharded) {
      for (const shard of leg.strategy.matrix.shard) expect(WORKFLOWS["integration.yml"]).toContain(`${leg.name} (${shard})`);
    }
  });

  for (const name of Object.keys(WORKFLOWS)) {
    it(`${name} accepts a dispatched run`, () => {
      const parsed = workflowFile(name);
      expect(Object.keys(parsed.on ?? parsed[true])).toContain("workflow_dispatch");
    });
  }
});

describe("how long the branch has gone without its real-database tests", () => {
  /**
   * Main's head committed at `headHours` ago, every workflow's newest commit already tested (so nothing
   * is dispatched), and Integration's last tested run on a commit made `testedHours` ago.
   */
  function gapRoutes({ headHours, testedHours }) {
    const routes = routesWith((_, id) => ({ id, event: "push", status: "completed" }), testedJobs);
    routes[`GET repos/${REPO}/commits/main`] = { sha: SHA, commit: { committer: { date: hoursAgo(headHours) } } };
    const recent = routes[recentOf("integration.yml")].workflow_runs;
    // The head's own run tested nothing, so the newest verdict is the earlier commit's.
    routes[jobsOf(recent[0].id)] = skippedJobs("integration.yml");
    for (const run of recent.slice(1)) Object.assign(run, { head_sha: "a".repeat(40), head_commit: { timestamp: hoursAgo(testedHours) } });
    return routes;
  }

  /** Runs the catch-up, returning what it printed and wrote to its job summary. */
  async function look(routes) {
    const dir = mkdtempSync(join(tmpdir(), "catch-up-"));
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const lines = [];
    const log = vi.spyOn(console, "log").mockImplementation(line => lines.push(line));
    try {
      const code = await main({ ...env, GITHUB_STEP_SUMMARY: summary }, { fetchImpl: api(routes).fetchImpl, now: NOW });
      return { code, lines, summary: readFileSync(summary, "utf8") };
    } finally {
      log.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("warns, naming both commits and the gap, when the newest tested commit trails the head by more than six hours", async () => {
    const { code, lines, summary } = await look(gapRoutes({ headHours: 1, testedHours: 8 }));
    expect(code).toBe(0);
    const warning = lines.find(line => line.startsWith("::warning title=Untested on main::"));
    expect(warning).toContain("aaaaaaaaa");
    expect(warning).toContain(SHA.slice(0, 9));
    expect(warning).toContain("7.0 h");
    expect(summary).toContain("Untested on main");
  });

  it("says nothing within six hours", async () => {
    const { lines, summary } = await look(gapRoutes({ headHours: 1, testedHours: 6.5 }));
    expect(lines.some(line => line.startsWith("::warning"))).toBe(false);
    expect(summary).toBe("");
  });

  it("warns when no recent run tested any commit at all", async () => {
    const routes = gapRoutes({ headHours: 1, testedHours: 2 });
    for (const run of routes[recentOf("integration.yml")].workflow_runs) routes[jobsOf(run.id)] = skippedJobs("integration.yml");
    const { lines } = await look(routes);
    expect(lines.find(line => line.startsWith("::warning title=Untested on main::"))).toContain("is untested");
  });

  it("claims nothing when the head's commit time cannot be read", async () => {
    const routes = gapRoutes({ headHours: 1, testedHours: 8 });
    routes[`GET repos/${REPO}/commits/main`] = { sha: SHA };
    const { lines } = await look(routes);
    expect(lines.some(line => line.startsWith("::warning"))).toBe(false);
  });
});
