/**
 * Run a long data run from the CLI's own process, on the person's machine,
 * with its progress on the terminal.
 *
 * The run is recorded like every other, for the site's jobs runner
 * (`runs_in` is `jobs`), so `nextly jobs` and the run page read it the same
 * way. While the person waits, this process runs the run's passes itself,
 * one after another, through the jobs runner's own way to run one job now
 * (`operations/long/drive`): each pass takes steps from the run's stored
 * position, each step committing its writes with its new position, so a
 * laptop that runs no jobs finishes the run all the same.
 *
 * Stopping: aborting `signal` (the command wires Ctrl+C to it) stops the
 * wait, never the run. The two commands that check and cancel it are
 * printed, and the run is left as its record holds it: the next runner (the
 * site's scheduled work, or `continueDataRunLocally` here) takes it over
 * from its last saved step once the stopped pass's lease lapses. Cancelling
 * is its own command; a cancel asked for from elsewhere is honoured at the
 * end of the step in flight.
 *
 * Picking up again: `continueDataRunLocally` resumes a paused or failed run,
 * or one whose runner stopped part-way, and drives a run still waiting on a
 * pass, from where it stopped, as `nextly jobs resume` does on this machine.
 *
 * @module cli/data-run-local
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { createDataRunJob } from "../domains/data/runs/data-run-job";
import {
  DataRuns,
  type DataRunView,
  type StartDataRun,
} from "../domains/data/runs/data-runs";
import {
  NO_HELD_EFFECTS,
  type RunHeldEffects,
} from "../domains/data/runs/run-held-effects";
import type { RunKindRegistry } from "../domains/data/runs/run-kinds";
import type { DataRunRow } from "../domains/data/runs/runs-repository";
import { JobRegistry } from "../domains/jobs/job-registry";
import { withoutQueryValues } from "../errors/failure-text";
import {
  driveRun,
  passesRunHere,
  type DriveEnd,
} from "../operations/long/drive";
import { resumeRun } from "../operations/long/resume";

import { detachedLines, progressLine } from "./render/wait";

// The progress line has one home, beside the rest of what a wait prints; it is kept importable
// from here for the run kinds' own tests.
export { progressLine };

export interface LocalRunDeps {
  db: DrizzleAdapter;
  kinds: RunKindRegistry;
  /** Where each line of progress goes; the terminal in the CLI. */
  write: (line: string) => void;
  /** Aborted when the person stops waiting: the run goes on, uncancelled. */
  signal?: AbortSignal;
  heldEffects?: RunHeldEffects;
  /**
   * The clock the run's passes and steps are timed on, and the jobs runner's
   * leases read: a test gives both one test clock.
   */
  now?: () => Date;
  /** Overrides for tests: see `run-steps` and the jobs runner. */
  stepBudgetMs?: number;
  marginMs?: number;
  /** The most one pass may take before it hands the run to the next. */
  passMs?: number;
  /** How long to wait between reads of the run while it is driven. */
  pollMs?: number;
}

/** Start a run, and drive its passes from this process until it ends or the person stops waiting. */
export async function runDataRunLocally(
  deps: LocalRunDeps,
  request: Omit<StartDataRun, "runsIn">
): Promise<DataRunView> {
  const runs = dataRuns(deps);
  const run = await runs.start({ ...request, runsIn: "jobs" });
  deps.write(`Started ${run.kind} run ${run.id}.`);
  return drive(deps, runs, run.id);
}

/**
 * Take up a run again from where it stopped, and drive it from this process
 * until it ends or the person stops waiting: one that failed or was paused,
 * one whose runner stopped part-way, or one still waiting on a pass that no
 * runner here took.
 */
export async function continueDataRunLocally(
  deps: LocalRunDeps,
  runId: string
): Promise<DataRunView> {
  const runs = dataRuns(deps);
  const run = await resumeRun(runs, runId, "local");
  deps.write(`Picking up ${run.kind} run ${run.id} at step ${run.step}.`);
  return drive(deps, runs, run.id);
}

function dataRuns(deps: LocalRunDeps): DataRuns {
  return new DataRuns({
    adapter: deps.db,
    kinds: deps.kinds,
    heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
}

/** Drive the run's passes from this process, showing its progress, and say how the wait ended. */
async function drive(
  deps: LocalRunDeps,
  runs: DataRuns,
  runId: string
): Promise<DataRunView> {
  // The run's passes, as the site's jobs runner would run them: the one
  // data run job, on the same run kinds and held side effects.
  const registry = new JobRegistry();
  registry.register(
    createDataRunJob({
      db: () => deps.db,
      kinds: deps.kinds,
      heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
      ...(deps.now === undefined ? {} : { now: deps.now }),
      ...(deps.stepBudgetMs === undefined
        ? {}
        : { stepBudgetMs: deps.stepBudgetMs }),
      ...(deps.marginMs === undefined ? {} : { marginMs: deps.marginMs }),
    })
  );
  const end = await driveRun(
    {
      record: runs,
      runPass: passesRunHere(deps.db, registry, {
        ...(deps.now === undefined ? {} : { now: deps.now }),
        ...(deps.passMs === undefined ? {} : { maxDurationMs: deps.passMs }),
      }),
      ...(deps.pollMs === undefined ? {} : { pollMs: deps.pollMs }),
    },
    runId,
    {
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
      onRun: run => deps.write(progressLine(run)),
    }
  );
  for (const line of endLines(end)) deps.write(line);
  return end.run;
}

/** The last lines: how the run ended, or that it goes on, and what the person can do next. */
function endLines(end: DriveEnd): string[] {
  const run: DataRunRow = end.run;
  if (end.kind === "detached") return detachedLines(run.id);
  switch (run.state) {
    case "done":
      return [`Done. Run ${run.id}.`];
    case "cancelled":
      return [`Cancelled. What it had done is kept. Run ${run.id}.`];
    case "failed":
      return [
        `Failed: ${withoutQueryValues(run.error ?? "unknown error")}. Run ${run.id} can be resumed from where it stopped.`,
      ];
    default:
      return [
        `Stopped while ${run.state.replaceAll("_", " ")}. Run ${run.id}.`,
      ];
  }
}
