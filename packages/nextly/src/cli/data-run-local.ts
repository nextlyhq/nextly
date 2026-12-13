/**
 * Run a long data run in the CLI's own process, on the person's machine,
 * with its progress on the terminal.
 *
 * The run is recorded like any other (`runs_in` is `local`), so `nextly jobs`
 * and the run page read it the same way, and the same step runner takes its
 * steps: from its stored position, each step committing its writes with its
 * new position. There is no pass deadline here, since nothing cuts the
 * process off; each step still keeps to its step budget.
 *
 * Stopping: aborting `signal` (the command wires Ctrl+C to it) asks the run
 * to stop, and it stops at the end of the step in flight, keeping what was
 * done. A stop asked for before the first step is recorded before any step
 * is taken. A cancel requested from elsewhere is honoured the same way.
 *
 * Picking up again: a local run whose process ended part-way (a crash, a
 * closed terminal) is taken up again from its stored position by
 * `continueDataRunLocally`, once its hold has lapsed (`run-hold`), as a
 * failed or paused one is at once.
 *
 * @module cli/data-run-local
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  DataRuns,
  type DataRunView,
  type StartDataRun,
} from "../domains/data/runs/data-runs";
import {
  NO_HELD_EFFECTS,
  type RunHeldEffects,
} from "../domains/data/runs/run-held-effects";
import {
  countsByName,
  type RunCounts,
  type RunKindRegistry,
} from "../domains/data/runs/run-kinds";
import { runSteps, type RunRunner } from "../domains/data/runs/run-steps";
import {
  RunsRepository,
  type DataRunRow,
} from "../domains/data/runs/runs-repository";
import { NextlyError } from "../errors";

export interface LocalRunDeps {
  db: DrizzleAdapter;
  kinds: RunKindRegistry;
  /** Where each line of progress goes; the terminal in the CLI. */
  write: (line: string) => void;
  /** Aborted to stop the run at the end of its current step. */
  signal?: AbortSignal;
  heldEffects?: RunHeldEffects;
  now?: () => Date;
  /** Override for tests; see `run-steps`. */
  stepBudgetMs?: number;
}

/** Start a run in this process and take its steps until it ends. */
export async function runDataRunLocally(
  deps: LocalRunDeps,
  request: Omit<StartDataRun, "runsIn">
): Promise<DataRunView> {
  const runs = dataRuns(deps);
  const run = await runs.start({ ...request, runsIn: "local" });
  deps.write(`Started ${run.kind} run ${run.id}.`);
  return takeSteps(deps, runs, run);
}

/**
 * Take up a local run again from where it stopped, in this process, and take
 * its steps until it ends: one that failed or was paused, or one whose
 * process ended part-way. Refused for a run of the site's jobs runner, and
 * for one another process still holds.
 */
export async function continueDataRunLocally(
  deps: LocalRunDeps,
  runId: string
): Promise<DataRunView> {
  const runs = dataRuns(deps);
  // A run that does not exist is refused by the resume below, as every read
  // of a missing run is.
  const found = await runs.get(runId);
  if (found !== null && found.runsIn !== "local") {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This data run is taken by the site's jobs runner, not by this command.",
      logContext: { runId },
    });
  }
  // One already queued (its process ended before taking it up) is taken up
  // as it stands; the claim the steps make fences any other process.
  const run =
    found !== null && found.state === "queued"
      ? found
      : await runs.resume(runId);
  deps.write(`Picking up ${run.kind} run ${run.id} at step ${run.step}.`);
  return takeSteps(deps, runs, run);
}

function dataRuns(deps: LocalRunDeps): DataRuns {
  return new DataRuns({
    adapter: deps.db,
    kinds: deps.kinds,
    heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
}

/**
 * This process as a run's holder: unique to it, and taking over from no one.
 * A run another process held is taken up again only through a resume, once
 * that process's hold has lapsed.
 */
function localRunner(): RunRunner {
  return { id: `local:${crypto.randomUUID()}`, mayTakeOver: () => false };
}

/** Take a local run's steps until it ends, showing its progress. */
async function takeSteps(
  deps: LocalRunDeps,
  runs: DataRuns,
  run: DataRunView
): Promise<DataRunView> {
  deps.write(progressLine(run));
  const stopping = "Stopping after the current step. What is done is kept.";
  // The stop asked during a step, while it is being written: the loop awaits
  // it before reading the run for the next step, so no step starts after it.
  let asked: Promise<void> | null = null;
  const stop = () => {
    deps.write(stopping);
    // Said rather than thrown: this runs from the abort event, where a
    // rejection would end the process mid-step instead of at a step's end.
    asked = runs.cancel(run.id).then(
      () => {},
      (error: unknown) => {
        deps.write(
          `Could not ask the run to stop: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    );
  };
  if (deps.signal?.aborted) {
    // Asked before any step: recorded, and the run stopped, before the steps
    // below read it, so none of them starts.
    deps.write(stopping);
    await runs.cancel(run.id);
  } else {
    deps.signal?.addEventListener("abort", stop, { once: true });
  }

  try {
    await runSteps(
      {
        store: new RunsRepository(deps.db),
        kinds: deps.kinds,
        heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
        ...(deps.now === undefined ? {} : { now: deps.now }),
      },
      {
        runId: run.id,
        runner: localRunner(),
        deadline: null,
        ...(deps.stepBudgetMs === undefined
          ? {}
          : { stepBudgetMs: deps.stepBudgetMs }),
        onStep: current => deps.write(progressLine(current)),
        beforeNextStep: async () => {
          await asked;
        },
      }
    );
  } finally {
    deps.signal?.removeEventListener("abort", stop);
  }

  const ended = (await runs.get(run.id)) ?? run;
  deps.write(endLine(ended));
  return ended;
}

/** One line of progress: the stage, then each count as done of total. */
export function progressLine(
  run: Pick<DataRunRow, "stage" | "state" | "counts">
): string {
  const counts = formatCounts(run.counts);
  return counts === ""
    ? (run.stage ?? run.state)
    : `${run.stage ?? run.state}: ${counts}`;
}

function formatCounts(counts: RunCounts | null): string {
  if (counts === null) return "";
  const number = (n: number) => n.toLocaleString("en-US");
  // In name order: the stored order differs between dialects.
  return countsByName(counts)
    .map(([name, { done, total }]) =>
      total === null
        ? `${name} ${number(done)}`
        : `${name} ${number(done)} of ${number(total)}`
    )
    .join(", ");
}

/** The last line: how the run ended, and what the person can do next. */
function endLine(run: DataRunRow): string {
  switch (run.state) {
    case "done":
      return `Done. Run ${run.id}.`;
    case "cancelled":
      return `Cancelled. What it had done is kept. Run ${run.id}.`;
    case "failed":
      return `Failed: ${run.error ?? "unknown error"}. Run ${run.id} can be resumed from where it stopped.`;
    default:
      return `Stopped while ${run.state.replaceAll("_", " ")}. Run ${run.id}.`;
  }
}
