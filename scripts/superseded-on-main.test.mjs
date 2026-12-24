/**
 * `superseded-on-main` names the last commit a workflow tested: the newest run
 * on main in which EVERY job it is given reached a verdict. These cases run
 * the action's own `jq` filter, read from action.yml, over a run's jobs, so a
 * run where one leg was cancelled is shown not to count; and they hold the
 * scaffold build's list in ci.yml to every leg of scaffold-build.yml's matrix,
 * since one leg standing for the others would call such a run tested.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { load } from "js-yaml";
import { afterEach, describe, expect, it } from "vitest";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** The filter the action applies to one run's jobs, as action.yml writes it. */
function verdictFilter() {
  const action = load(read(".github/actions/superseded-on-main/action.yml"));
  const script = action.runs.steps.map(step => step.run ?? "").join("\n");
  const match = /jq -r --arg names "\$SUBSTANTIVE_JOB" '([\s\S]*?)'\)/.exec(script);
  if (!match) throw new Error("action.yml no longer has the verdict filter this reads");
  return match[1];
}

/** What the action makes of a run whose jobs are `jobs`, given `names`: "verdict" or "none". */
function judge(names, jobs) {
  const result = spawnSync("jq", ["-r", "--arg", "names", names.join("\n"), verdictFilter()], {
    input: JSON.stringify({ jobs }),
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`jq failed: ${result.stderr}`);
  return result.stdout.trim();
}

const ci = load(read(".github/workflows/ci.yml"));
const scaffoldBuild = load(read(".github/workflows/scaffold-build.yml"));

/**
 * One job's legs: its `include` entries when it lists them, else every
 * combination of its axes, each in the order the file gives.
 */
const legsOf = job => {
  const { include, ...axes } = job.strategy?.matrix ?? {};
  if (include) return include;
  return Object.entries(axes).reduce(
    (legs, [axis, values]) => legs.flatMap(leg => values.map(value => ({ ...leg, [axis]: value }))),
    [{}]
  );
};

/**
 * The scaffold legs as their runs on main name them: the caller's job, then
 * the leg, for every job in scaffold-build.yml.
 */
const scaffoldLegs = () =>
  Object.values(scaffoldBuild.jobs).flatMap(job =>
    legsOf(job).map(
      leg =>
        `${ci.jobs["scaffold-build"].name} / ${String(job.name).replace(/\$\{\{ matrix\.(\w+) \}\}/g, (_, key) => leg[key])}`
    )
  );

/** The names the scaffold scope job hands the action. */
const scopeNames = () => {
  const ask = ci.jobs["scaffold-build-scope"].steps.find(step => String(step.uses).includes("superseded-on-main"));
  return String(ask.with["substantive-job"]).split("\n").map(name => name.trim()).filter(Boolean);
};

describe("which run superseded-on-main reads as the last tested", () => {
  const legs = ["Scaffold build / Scaffold blank", "Scaffold build / Scaffold blog-code-first"];

  it("a run in which every named job passed or failed", () => {
    expect(judge(legs, [{ name: legs[0], conclusion: "success" }, { name: legs[1], conclusion: "failure" }])).toBe("verdict");
  });

  it("not a run in which one named leg was cancelled, though the others reached a verdict", () => {
    expect(judge(legs, [{ name: legs[0], conclusion: "cancelled" }, { name: legs[1], conclusion: "success" }])).toBe("none");
  });

  it("not a run missing one of the named jobs", () => {
    expect(judge(legs, [{ name: legs[1], conclusion: "success" }])).toBe("none");
  });
});

describe("the scaffold build's scope on main", () => {
  it("names every leg of scaffold-build.yml's matrix, so one cancelled leg leaves a commit untested", () => {
    expect(scopeNames()).toEqual(scaffoldLegs());
  });

  it("reads a run with every leg passed as tested, and one with any leg cancelled as not", () => {
    const names = scopeNames();
    const all = names.map(name => ({ name, conclusion: "success" }));
    expect(judge(names, all)).toBe("verdict");
    for (const cancelled of names) {
      const jobs = all.map(job => (job.name === cancelled ? { ...job, conclusion: "cancelled" } : job));
      expect(judge(names, jobs), cancelled).toBe("none");
    }
  });
});

/**
 * The action's `Ask` step run by bash for one event and ref, with `gh` a stub
 * that records its arguments and lists `runs` (none unless given, as the
 * step's own `--jq` would print them, one JSON object a line). Returns what
 * the step wrote to its outputs and job summary, and the `gh` calls it made.
 */
const scratch = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function ask({ event, ref, runs = [] }) {
  const dir = mkdtempSync(join(tmpdir(), "superseded-"));
  scratch.push(dir);
  const calls = join(dir, "calls");
  const listed = join(dir, "runs");
  writeFileSync(listed, runs.map(run => JSON.stringify(run)).join("\n"));
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\ncase "$*" in *"/runs?branch="*) cat '${listed}' ;; esac\n`
  );
  chmodSync(join(dir, "gh"), 0o755);
  const output = join(dir, "output");
  writeFileSync(output, "");
  const summary = join(dir, "summary");
  writeFileSync(summary, "");
  writeFileSync(calls, "");
  const action = load(read(".github/actions/superseded-on-main/action.yml"));
  const step = action.runs.steps.find(entry => entry.id === "ask");
  const result = spawnSync("bash", ["-c", step.run], {
    encoding: "utf8",
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_SERVER_URL: "https://github.com",
      EVENT: event,
      REF: ref,
      WORKFLOW: "ci.yml",
      SUBSTANTIVE_JOB: "Lint",
      REPO: "nextlyhq/nextly",
      THIS_RUN: "7",
      THIS_SHA: "a".repeat(40),
      GH_TOKEN: "t",
    },
  });
  if (result.status !== 0) throw new Error(`the step failed: ${result.stderr}`);
  return { outputs: readFileSync(output, "utf8"), calls: readFileSync(calls, "utf8"), stdout: result.stdout, summary: readFileSync(summary, "utf8") };
}

describe("which pushes superseded-on-main asks about", () => {
  it("a push to main reads main's runs, and a push to dev reads dev's", () => {
    for (const branch of ["main", "dev"]) {
      const { calls, stdout } = ask({ event: "push", ref: `refs/heads/${branch}` });
      expect(calls, branch).toContain(`runs?branch=${branch}&per_page=100`);
      expect(stdout, branch).toContain(`could not list runs of ci.yml on ${branch}`);
    }
  });

  it("asks nothing for a pull request, a dispatch or a push to any other branch", () => {
    for (const [event, ref] of [
      ["pull_request", "refs/pull/1/merge"],
      ["workflow_dispatch", "refs/heads/dev"],
      ["push", "refs/heads/feature"],
    ]) {
      const { calls, outputs } = ask({ event, ref });
      expect(calls, `${event} ${ref}`).toBe("");
      expect(outputs, `${event} ${ref}`).toBe("superseded=false\nlast_tested_sha=\n");
    }
  });
});

describe("what a superseded run says about itself", () => {
  const NEWER_SHA = "b".repeat(40);

  it("warns that nothing was tested, naming the covering run and its commit, in an annotation and the job summary", () => {
    const newer = { n: 8, sha: NEWER_SHA, id: 51231744563, status: "queued", conclusion: null };
    const { outputs, stdout, summary } = ask({ event: "push", ref: "refs/heads/dev", runs: [newer] });
    expect(outputs).toBe("superseded=true\nlast_tested_sha=\n");
    expect(stdout).toContain(`::warning title=Superseded; nothing tested here::superseded by run 51231744563 at ${NEWER_SHA}; nothing tested here`);
    expect(summary).toContain("Superseded: nothing tested here");
    expect(summary).toContain("https://github.com/nextlyhq/nextly/actions/runs/51231744563");
  });

  it("says nothing of the kind when the newer run was cancelled, since it covers nothing and this run tests", () => {
    const cancelled = { n: 8, sha: NEWER_SHA, id: 51231744563, status: "completed", conclusion: "cancelled" };
    const { outputs, stdout, summary } = ask({ event: "push", ref: "refs/heads/dev", runs: [cancelled] });
    expect(outputs).toContain("superseded=false");
    expect(stdout).not.toContain("::warning title=Superseded");
    expect(summary).toBe("");
  });
});
