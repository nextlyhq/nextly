#!/usr/bin/env node
/**
 * Runs CI's quick offline checks before a push, so a push CI would refuse for
 * one of them is refused here first, with the check's own message.
 *
 *   node scripts/prepush-checks.mjs quick   before the build
 *   node scripts/prepush-checks.mjs built    after it, with the doc-sample
 *                                            check when the push changes what
 *                                            that check reads
 *
 * Which checks run, and at which phase, is `prepush-ci-checks.mjs`'s list,
 * not a second list kept here: each runs the command CI's step runs. They run
 * side by side, one per core, started in the list's order, and each one's
 * output is held and printed whole, in that order, so two checks' lines never
 * interleave. Each one's time is printed beside it. Cores rather than memory
 * bound them: each is one process, the largest under half a gigabyte (the
 * drizzle gate, which holds the source it reads), and they run before the
 * build, so nothing heavy runs beside them. `NEXTLY_LOCAL_CONCURRENCY`
 * overrides the count, as it does for the hook's other gates.
 *
 * A check that finds something refuses the push, naming CI's step and its
 * command, under the check's own output. A check that cannot run at all (a
 * missing command, a crash that ends it by a signal or an exit status other
 * than a finding's) refuses it too, and says it could not run: a check that
 * never ran is not one that passed.
 *
 * @module prepush-checks
 */
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { availableParallelism, constants } from "node:os";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { BASELINE } from "./check-doc-samples/baseline.mjs";
import { README_ROOTS } from "./check-doc-samples/samples.mjs";
import { parseOverride } from "./local-limits.mjs";
import { runnerChecks } from "./prepush-ci-checks.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The exit status every check here gives for a finding. */
const FINDING_STATUS = 1;

/** A git object name of zeros: the remote side of a new branch, or a deletion. */
const ZEROS = /^0+$/;

/**
 * What a `pnpm <script>` command runs: the root manifest's script, with the
 * workspace's binaries on the path, as pnpm runs it. Read here rather than
 * handed to pnpm because pnpm's own start costs most of a second per check,
 * and a dozen of them are most of the budget. Any other command runs as
 * written.
 */
export function commandToRun(command, scripts) {
  const named = /^pnpm\s+(?:run\s+)?([\w:.-]+)$/.exec(command.trim());
  if (named === null || scripts[named[1]] === undefined) return command;
  return scripts[named[1]];
}

/**
 * The signal a shell reports its command was ended by, as a status of 128 and the signal's
 * number: a shell that waits for the command ends normally itself, so the process has none.
 */
function signalOf(status) {
  const ended = Object.entries(constants.signals).find(
    ([, number]) => status === 128 + number
  );
  return ended?.[0];
}

/**
 * How a check ended, in the words the refusal uses: `passed`, `found` (a
 * finding, the check's own verdict) or `could not run`, with the detail.
 */
export function outcomeOf({ status, signal, error }) {
  if (error !== undefined)
    return { verdict: "could not run", detail: error.message };
  const endedBy = signal ?? signalOf(status);
  if (endedBy !== undefined) {
    return { verdict: "could not run", detail: `it was ended by ${endedBy}` };
  }
  if (status === 0) return { verdict: "passed", detail: "" };
  if (status === FINDING_STATUS) return { verdict: "found", detail: "" };
  return {
    verdict: "could not run",
    detail: `it exited with status ${String(status)}`,
  };
}

/** Run one check, holding its output, and answer how it ended and how long it took. */
function runOne(check, scripts, env) {
  return new Promise(resolve => {
    const started = performance.now();
    let output = "";
    let settled = false;
    const finish = ended => {
      if (settled) return;
      settled = true;
      resolve({
        ...check,
        output,
        seconds: (performance.now() - started) / 1000,
        ...outcomeOf(ended),
      });
    };
    let child;
    try {
      child = spawn(commandToRun(check.command, scripts), {
        cwd: ROOT,
        env,
        shell: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish({ error });
      return;
    }
    child.stdout.on("data", chunk => (output += chunk));
    child.stderr.on("data", chunk => (output += chunk));
    child.on("error", error => finish({ error }));
    child.on("close", (status, signal) => finish({ status, signal }));
  });
}

/**
 * Run `checks` at most `concurrency` at a time, and answer each one's result
 * in the order given.
 *
 * @param {{job: string, step: string, command: string}[]} checks
 * @param {{concurrency?: number, scripts?: Record<string, string>, env?: NodeJS.ProcessEnv}} [options]
 */
export async function runChecks(
  checks,
  { concurrency = 1, scripts = {}, env = process.env } = {}
) {
  const pathWithBins = [
    join(ROOT, "node_modules", ".bin"),
    env.PATH ?? "",
  ].join(delimiter);
  const childEnv = { ...env, PATH: pathWithBins };
  const results = new Array(checks.length);
  let next = 0;
  const lane = async () => {
    while (next < checks.length) {
      const index = next;
      next += 1;
      results[index] = await runOne(checks[index], scripts, childEnv);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(concurrency, checks.length)) },
      lane
    )
  );
  return results;
}

/**
 * Whether a path is one the doc-sample check reads: a docs page, a package's
 * or template's README, or the check's own baseline or script.
 */
export function isDocSampleInput(path) {
  if (path.startsWith("docs/")) return true;
  const parts = path.split("/");
  if (
    parts.length === 3 &&
    README_ROOTS.includes(parts[0]) &&
    parts[2] === "README.md"
  ) {
    return true;
  }
  return (
    path === relative(ROOT, BASELINE).split("\\").join("/") ||
    path === "scripts/check-doc-samples.mjs" ||
    path.startsWith("scripts/check-doc-samples/")
  );
}

/** Why one pushed ref needs the doc-sample check, or null when it does not. */
function refNeedsDocSamples(line, git) {
  const [, local, remoteRef, remote] = line.split(/\s+/);
  if (local === undefined || remote === undefined) {
    return `git gave a ref line this cannot read: ${line}`;
  }
  if (ZEROS.test(local)) return null;
  if (ZEROS.test(remote)) {
    return `${remoteRef} is a new branch, so the pushed range is not known`;
  }
  let changed;
  try {
    git(["cat-file", "-e", `${remote}^{commit}`]);
    changed = git(["diff", "--name-only", remote, local]);
  } catch {
    return `${remoteRef}'s remote commit is not in this clone`;
  }
  const input = changed
    .split("\n")
    .find(path => path !== "" && isDocSampleInput(path));
  return input === undefined ? null : `the push changes ${input}`;
}

/** Why this clone cannot answer which commits were pushed, or null when it can. */
function cloneCannotAnswer(git) {
  try {
    return git(["rev-parse", "--is-shallow-repository"]).trim() === "true"
      ? "this is a shallow clone, so the pushed range is not known"
      : null;
  } catch {
    return "git could not say whether this clone is shallow";
  }
}

/**
 * Whether this push needs the doc-sample check, and why.
 *
 * `refs` is what git gave the hook on its standard input, a line per ref:
 * `<local ref> <local sha> <remote ref> <remote sha>`. The check runs when any
 * pushed commit changes a path {@link isDocSampleInput} names, and whenever
 * the pushed range cannot be worked out: no refs (the hook run by hand), a new
 * branch, a remote commit this clone does not hold, or a shallow clone. Not
 * knowing is never read as "nothing changed".
 *
 * @param {string|undefined} refs
 * @param {(args: string[]) => string} git runs git and answers its output, or throws
 * @returns {{run: boolean, why: string}}
 */
export function docSamplesNeeded(refs, git) {
  const lines = (refs ?? "")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return {
      run: true,
      why: "the pushed range is not known (no refs were given)",
    };
  }
  const unanswerable = cloneCannotAnswer(git);
  if (unanswerable !== null) return { run: true, why: unanswerable };
  for (const line of lines) {
    const why = refNeedsDocSamples(line, git);
    if (why !== null) return { run: true, why };
  }
  return {
    run: false,
    why: "the push changes no docs page, README or doc-sample input",
  };
}

/** Print each result, and answer whether every check passed. */
function report(results) {
  for (const result of results) {
    const time = `${result.seconds.toFixed(1)} s`;
    if (result.verdict === "passed") {
      console.log(
        `pre-push: ✓ ${result.step} (\`${result.command}\`, ${time})`
      );
      continue;
    }
    process.stderr.write(result.output);
    if (!result.output.endsWith("\n") && result.output !== "")
      process.stderr.write("\n");
    console.error(
      result.verdict === "found"
        ? `pre-push: ✗ CI's "${result.step}" step (\`${result.command}\`) found problems, shown above (${time}).`
        : `pre-push: ✗ CI's "${result.step}" step (\`${result.command}\`) could not run: ${result.detail} (${time}).`
    );
  }
  return results.every(result => result.verdict === "passed");
}

async function main() {
  const phase = process.argv[2];
  if (phase !== "quick" && phase !== "built") {
    console.error("usage: node scripts/prepush-checks.mjs quick|built");
    process.exit(2);
  }
  const checks = runnerChecks(phase);
  if (phase === "built") {
    const git = args =>
      execFileSync("git", args, {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    const decision = docSamplesNeeded(process.env.NEXTLY_PREPUSH_REFS, git);
    console.log(
      `pre-push: the doc-sample check ${decision.run ? "runs" : "is skipped"}: ${decision.why}.`
    );
    if (decision.run) checks.push(...runnerChecks("docs"));
  }
  if (checks.length === 0) return;
  const { scripts } = JSON.parse(
    readFileSync(join(ROOT, "package.json"), "utf8")
  );
  const concurrency =
    parseOverride(process.env.NEXTLY_LOCAL_CONCURRENCY) ??
    availableParallelism();
  const started = performance.now();
  const results = await runChecks(checks, { concurrency, scripts });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (!report(results)) {
    console.error(
      "pre-push: refusing the push. CI would refuse it for the same reason."
    );
    process.exit(1);
  }
  console.log(
    `pre-push: CI's ${phase === "quick" ? "quick" : "built-tree"} checks passed in ${seconds} s.`
  );
}

/** Whether this module was invoked rather than imported, compared as real paths. */
function invokedDirectly() {
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) ===
      realpathSync(process.argv[1] ?? "")
    );
  } catch {
    return false;
  }
}

if (invokedDirectly()) await main();
