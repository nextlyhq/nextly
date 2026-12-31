/**
 * Every step of CI's blocking jobs, and whether the pre-push runs it.
 *
 * CI's blocking jobs are the ones its `gate` job needs: a pull request merges
 * only when each of them passed. Every step of theirs that runs a command is
 * named here, under its job and by its name, as one of two things:
 *
 * - run BEFORE A PUSH, by the hook itself (a gate `.husky/pre-push` runs as a
 *   `pnpm` line) or by `scripts/prepush-checks.mjs`, which runs the command
 *   written here at the phase written here;
 * - LEFT TO CI, with its reason: it needs a database, a browser or the
 *   network; it does not fit the pre-push's time budget, with its measured
 *   time; it already runs locally under another name; it reads what only CI's
 *   run has; or it prepares the job and checks nothing.
 *
 * One list, so the two sides cannot drift without a decision:
 * `prepush-ci-checks.test.mjs` fails when CI gains a step this does not name,
 * when this names a step CI no longer has, and when this says the hook runs a
 * check that it does not. The runner reads its checks from here, so what it
 * runs and what this says it runs are one answer.
 *
 * The measured times are wall seconds of one run on a 16 GB Mac with other
 * work running (load average about 22), so they are upper bounds. The budget
 * the added checks share is 15 seconds, and 30 when the doc-sample check runs.
 *
 * @module prepush-ci-checks
 */
import { gatesIn } from "./hook-gates.mjs";
import { jobNeeds, jobSteps } from "./workflow-run-blocks.mjs";

/** The workflow whose blocking jobs this lists. */
export const WORKFLOW = ".github/workflows/ci.yml";

/** The job whose `needs` are the blocking jobs. */
export const GATE_JOB = "gate";

/**
 * When the runner runs a check: before the build, after it, or after it only
 * when a push changes what the doc-sample check reads.
 */
export const PHASES = ["quick", "built", "docs"];

/** Why a step is left to CI. */
export const REASONS = {
  database: "needs a database",
  browser: "needs a browser",
  network: "needs the network",
  budget: "does not fit the pre-push's time budget",
  local: "already runs locally under another name",
  ciRun: "reads what only CI's run has",
  setup: "prepares the job and checks nothing",
};

/** The hook runs it itself, as the gate `hook-gates.mjs` names `gate`. */
const hook = gate => ({ before: "hook", gate });

/** The runner runs `command`, CI's own command, at `phase`. */
const runner = (phase, command) => ({ before: "runner", phase, command });

/** Left to CI for `reason`, one of {@link REASONS}, with what makes it so. */
const ci = (reason, why) => ({ before: null, reason, why });

const SETUP_INSTALL = ci("setup", "installs the dependencies");
const UNIT_TESTS_LOCALLY = ci(
  "local",
  "the hook's selected unit tests (`scripts/test-changed.mjs`) run the suites a push can affect"
);
const SHADOW_PLAN = ci(
  "ciRun",
  "plans CI's unit selection from the test records CI stores between runs"
);
const SHADOW_REPORT = ci(
  "ciRun",
  "compares CI's selection with what CI's full run found"
);
const STAMP_RECORDS = ci(
  "ciRun",
  "stamps the test records CI stores for its next run"
);
const DECIDE_UNITS = ci(
  "setup",
  "records when this run started, for CI's unit selection"
);
const SCRIPTS_TESTS_LOCALLY = ci(
  "local",
  "the hook's root scripts tests, which `scripts/test-changed.mjs` runs first whenever a push changes a root file"
);

/**
 * The list: job id, then step name, then how the step is handled.
 *
 * The runner starts its checks in this order, so the `ci` job, whose drizzle
 * gate is the slowest check it runs, is listed before `comments`.
 *
 * @type {Record<string, Record<string, ReturnType<typeof hook> | ReturnType<typeof runner> | ReturnType<typeof ci>>>}
 */
export const CI_CHECKS = {
  changes: {
    Decide: ci("setup", "decides which jobs this run needs"),
    "Decide whether a pull request needs the Windows and macOS legs": ci(
      "setup",
      "decides which jobs this run needs"
    ),
  },
  ci: {
    "Install dependencies": SETUP_INSTALL,
    "Decide how this run tests its units": DECIDE_UNITS,
    "Check drizzle-kit pin": runner("quick", "pnpm check:drizzle-kit-pin"),
    "Drizzle v1 legacy gate": runner("quick", "pnpm check:drizzle-v1-legacy"),
    "Storage-spelling gate (field-group storage format)": ci(
      "budget",
      "39.0 s measured"
    ),
    "Dev concurrency gate (persistent task count)": runner(
      "quick",
      "pnpm check:dev-concurrency"
    ),
    "Drizzle v1 safety suites (unit)": ci(
      "budget",
      "builds the three adapters and the blocks engine, then runs nextly's drizzle suites"
    ),
    "Script tests": SCRIPTS_TESTS_LOCALLY,
    "Changeset covers the lockstep group": ci(
      "ciRun",
      "compares with the pull request's merge commit or the merge queue's base"
    ),
    "Design tokens lint": hook("lint:design"),
    "Workspace consistency": hook("lint:workspace"),
    "Release versions in lockstep": runner(
      "quick",
      "node scripts/release/check-lockstep.mjs"
    ),
    "Plugin catalogue matches its packages": runner(
      "quick",
      "node scripts/build-plugin-catalogue.mjs check"
    ),
    "Scripts lint": hook("lint:scripts"),
    Build: hook("build"),
    "Doc samples compile": runner("docs", "pnpm check:doc-samples"),
    Lint: hook("lint"),
    Typecheck: hook("turbo check-types"),
    "Component map agrees with the config": ci(
      "database",
      "reads the playground database CI's build step provisions"
    ),
    "Plan the unit selection (shadow)": SHADOW_PLAN,
    Test: UNIT_TESTS_LOCALLY,
    "Test the selected units": UNIT_TESTS_LOCALLY,
    "Report what the selection would have missed (shadow)": SHADOW_REPORT,
    "Playground tests": ci(
      "database",
      "reads the playground database CI's build step provisions"
    ),
    publint: ci(
      "budget",
      "packs and lints every published package after the build"
    ),
    arethetypeswrong: ci(
      "budget",
      "packs every published package and resolves its types under each module setting"
    ),
    "nextly root loads without Next.js": runner(
      "built",
      "node scripts/check-root-without-next.mjs"
    ),
    "Stamp unit test records": STAMP_RECORDS,
  },
  comments: {
    Install: SETUP_INSTALL,
    "Comment convention": ci("budget", "9.1 s measured"),
    "Formatting of the files this change adds or edits": ci(
      "local",
      "the commit hook's lint-staged formats each file a commit adds or edits with Prettier, as this step checks them; CI compares with the pull request's base, which only its run has"
    ),
    "Docs and README claims": ci("budget", "24.2 s measured"),
    "Telemetry page matches the usage catalog": runner(
      "quick",
      "pnpm check:telemetry-docs"
    ),
    "Archive format schemas match the code": runner(
      "quick",
      "pnpm check:archive-schemas"
    ),
    "Agent instructions resolve": ci("budget", "5.9 s measured"),
    "Agent instructions fit what Codex reads": runner(
      "quick",
      "pnpm check:instruction-size"
    ),
    "Skills survive a checkout without symbolic links": ci(
      "budget",
      "clones the repository, then runs the agent-contract check (5.9 s measured) on the clone"
    ),
    "Local gates declare their resource bound": runner(
      "quick",
      "pnpm check:local-gate-bounds"
    ),
    "Docs pages compile": runner("quick", "pnpm check:docs-compile"),
    "Every test task is run by a lane": ci("budget", "6.6 s measured"),
    "A suite that boots an instance is in the integration lane": ci(
      "budget",
      "10.0 s measured"
    ),
    "Repository metadata": ci(
      "network",
      "reads the repository's About line and topics from GitHub's API"
    ),
  },
  "unit-tests-nextly": {
    "Install dependencies": SETUP_INSTALL,
    "Decide how this run tests its units": DECIDE_UNITS,
    "Plan the unit selection (shadow)": SHADOW_PLAN,
    Test: UNIT_TESTS_LOCALLY,
    "Test the selected units": UNIT_TESTS_LOCALLY,
    "Report what the selection would have missed (shadow)": SHADOW_REPORT,
    "Stamp unit test records": STAMP_RECORDS,
  },
  "unit-tests-admin": {
    "Install dependencies": SETUP_INSTALL,
    "Decide how this run tests its units": DECIDE_UNITS,
    "Plan the unit selection (shadow)": SHADOW_PLAN,
    Test: UNIT_TESTS_LOCALLY,
    "Test the selected units": UNIT_TESTS_LOCALLY,
    "Report what the selection would have missed (shadow)": SHADOW_REPORT,
    "Stamp unit test records": STAMP_RECORDS,
  },
  "admin-published-build": {
    "Install dependencies": SETUP_INSTALL,
    "Build the admin as a release does": ci(
      "budget",
      "a second, production build of the admin and what it depends on"
    ),
    "Check the shipped bundle against the spec's budgets": ci(
      "budget",
      "reads the admin's production build, which the pre-push does not make"
    ),
    "Check what nextly ships of the packages it bundles": ci(
      "budget",
      "packs nextly after the admin's production build, which the pre-push does not make"
    ),
    "Check what the packed admin gives a production application": ci(
      "budget",
      "packs the admin's production build and builds an application with it"
    ),
    "Check an application's production build of the packed admin": ci(
      "budget",
      "builds an application from the packed admin"
    ),
    "Check each heavy dependency loads only where a view asks for it": ci(
      "budget",
      "reads the admin's production build, which the pre-push does not make"
    ),
    "The check refuses a build made in development mode": ci(
      "budget",
      "makes a development build of the admin to show the check refuses it"
    ),
    "The consumer check refuses Lexical's development build": ci(
      "budget",
      "builds an application with Lexical's development build to show the check refuses it"
    ),
  },
  "entry-guard-smoke": {
    "Install dependencies": SETUP_INSTALL,
    "Entry guard suite (the guard's answers)": SCRIPTS_TESTS_LOCALLY,
    "Entry guard suite (real commands)": SCRIPTS_TESTS_LOCALLY,
    "Install zsh and fish for the completion script suite": ci(
      "setup",
      "installs the shells the completion suite parses with"
    ),
    "Completion script suite (each script parses in its shell)":
      UNIT_TESTS_LOCALLY,
  },
  "e2e-postgres": {
    "Install dependencies": SETUP_INSTALL,
    "Build packages": ci("local", "the hook's build"),
    "Run the locking browser tests on PostgreSQL": ci(
      "browser",
      "drives a browser against the playground on PostgreSQL"
    ),
  },
  "e2e-mysql": {
    "Install dependencies": SETUP_INSTALL,
    "Build packages": ci("local", "the hook's build"),
    "Run the locking browser tests on MySQL": ci(
      "browser",
      "drives a browser against the playground on MySQL"
    ),
  },
};

/**
 * The checks the runner runs at `phase`, each with the step that names it.
 *
 * @param {string} phase one of {@link PHASES}
 * @returns {{job: string, step: string, command: string}[]}
 */
export function runnerChecks(phase) {
  return Object.entries(CI_CHECKS).flatMap(([job, steps]) =>
    Object.entries(steps)
      .filter(([, how]) => how.before === "runner" && how.phase === phase)
      .map(([step, how]) => ({ job, step, command: how.command }))
  );
}

/** The phase a runner phase is started by: the built run also starts the doc-sample check. */
const INVOKED_AS = { quick: "quick", built: "built", docs: "built" };

/** The runner phases `.husky/pre-push` starts, read from its lines that run it. */
export function runnerPhasesIn(hookText) {
  const phases = new Set();
  for (const line of hookText.split("\n")) {
    const run = /^\s*node\s+scripts\/prepush-checks\.mjs\s+(\S+)/.exec(line);
    if (run !== null) phases.add(run[1]);
  }
  return phases;
}

/** The steps of the blocking jobs that the list does not name, one sentence each. */
function unlistedSteps(blocking, stepsByJob, list) {
  const problems = [];
  for (const job of blocking) {
    for (const step of stepsByJob.get(job) ?? []) {
      if (step.name === null) {
        const first = step.block.trim().split("\n")[0];
        problems.push(
          `CI's ${job} job runs a step with no name (\`${first}\`); name it and add it to the list`
        );
      } else if (list[job]?.[step.name] === undefined) {
        problems.push(
          `CI's ${job} job runs "${step.name}", which the list does not name: say whether the pre-push runs it, or why it is left to CI`
        );
      }
    }
  }
  return problems;
}

/** Where a step the runner runs disagrees with the hook or with CI's command. */
function runnerProblems(job, step, how, ciCommand, phases) {
  const problems = [];
  if (!PHASES.includes(how.phase)) {
    problems.push(
      `the list runs "${step}" (${job}) at a phase the runner does not have: ${String(how.phase)}`
    );
  } else if (!phases.has(INVOKED_AS[how.phase])) {
    problems.push(
      `the list says the pre-push runs "${step}" (${job}), and .husky/pre-push never starts \`node scripts/prepush-checks.mjs ${INVOKED_AS[how.phase]}\``
    );
  }
  if (ciCommand !== how.command) {
    problems.push(
      `the list runs \`${how.command}\` for "${step}" (${job}), and CI runs \`${ciCommand}\``
    );
  }
  return problems;
}

/** Where one entry of the list disagrees with the step CI runs and the hook. */
function entryProblems(job, step, how, inCi, hook) {
  if (inCi === undefined) {
    return [
      `the list names "${step}" in CI's ${job} job, which no longer runs it`,
    ];
  }
  if (how.before === "hook") {
    return hook.gates.has(how.gate)
      ? []
      : [
          `the list says the pre-push runs "${step}" (${job}) as \`pnpm ${how.gate}\`, and .husky/pre-push does not`,
        ];
  }
  if (how.before === "runner") {
    return runnerProblems(job, step, how, inCi.block.trim(), hook.phases);
  }
  return REASONS[how.reason] !== undefined && how.why
    ? []
    : [
        `the list leaves "${step}" (${job}) to CI without one of its reasons and what makes it so`,
      ];
}

/**
 * Where the list and the workflow or the hook disagree, one sentence each,
 * naming the check. Empty when they agree.
 *
 * - a step in one of the gate's jobs that the list does not name, or a step
 *   with no name the list could use;
 * - a job or step the list names that CI no longer has;
 * - a step the list says the hook runs, which the hook does not run: a gate
 *   it has no `pnpm` line for, or a runner phase it never starts;
 * - a step the runner runs with a command other than CI's;
 * - a step left to CI with no reason, or one not in {@link REASONS}.
 *
 * @param {{workflowText: string, hookText: string, list?: typeof CI_CHECKS}} input
 * @returns {string[]}
 */
export function listProblems({ workflowText, hookText, list = CI_CHECKS }) {
  const blocking = jobNeeds(workflowText, GATE_JOB);
  if (blocking.length === 0) {
    return [
      `${WORKFLOW}'s ${GATE_JOB} job needs no jobs, so there is nothing to compare the list with`,
    ];
  }
  const stepsByJob = jobSteps(workflowText, WORKFLOW);
  const hook = { gates: gatesIn(hookText), phases: runnerPhasesIn(hookText) };
  const problems = unlistedSteps(blocking, stepsByJob, list);
  for (const [job, named] of Object.entries(list)) {
    if (!blocking.includes(job)) {
      problems.push(
        `the list names the job ${job}, which CI's ${GATE_JOB} job does not need`
      );
      continue;
    }
    const steps = stepsByJob.get(job) ?? [];
    for (const [step, how] of Object.entries(named)) {
      const inCi = steps.find(candidate => candidate.name === step);
      problems.push(...entryProblems(job, step, how, inCi, hook));
    }
  }
  return problems;
}
