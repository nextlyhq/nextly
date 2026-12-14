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
 * done. A cancel requested from elsewhere is honoured the same way.
 *
 * Picking up again: a local run that failed, was paused, or whose process
 * was killed (once its hold lapsed) is taken up again from where it stopped
 * by {@link resumeDataRunLocally}.
 *
 * @module cli/data-run-local
 */

import { DataRuns, type StartDataRun } from "../domains/data/runs/data-runs";
import {
  NO_HELD_EFFECTS,
  type RunHeldEffects,
} from "../domains/data/runs/run-held-effects";
import {
  countsByName,
  type RunCounts,
  type RunKindRegistry,
} from "../domains/data/runs/run-kinds";
import { runSteps } from "../domains/data/runs/run-steps";
import {
  RunsRepository,
  type DataRunRow,
  type RunsDatabase,
} from "../domains/data/runs/runs-repository";
import { NextlyError } from "../errors";

export interface LocalRunDeps {
  db: RunsDatabase;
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
): Promise<DataRunRow> {
  const { repo, runs } = localServices(deps);
  const run = await runs.start({ ...request, runsIn: "local" });
  deps.write(`Started ${run.kind} run ${run.id}.`);
  deps.write(progressLine(run));
  return takeLocalSteps(deps, { repo, runs }, run);
}

/**
 * Pick a local run up again in this process, from where it stopped: one that
 * failed or was paused, or one whose process was killed, once its hold has
 * lapsed (see the runs repository).
 */
export async function resumeDataRunLocally(
  deps: LocalRunDeps,
  runId: string
): Promise<DataRunRow> {
  const { repo, runs } = localServices(deps);
  const stored = await runs.get(runId);
  if (stored === null) {
    throw NextlyError.notFound({ logContext: { runId } });
  }
  if (stored.runsIn !== "local") {
    throw NextlyError.invalidInput({
      message: `Run ${runId} is taken by the site's jobs runner, not this process.`,
    });
  }
  const run = await runs.resume(runId);
  deps.write(`Resumed ${run.kind} run ${run.id} at step ${run.step}.`);
  deps.write(progressLine(run));
  return takeLocalSteps(deps, { repo, runs }, run);
}

function localServices(deps: LocalRunDeps) {
  const repo = new RunsRepository(deps.db);
  const runs = new DataRuns({
    db: deps.db,
    repo,
    kinds: deps.kinds,
    heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  return { repo, runs };
}

/** Take a queued local run's steps in this process until it ends. */
async function takeLocalSteps(
  deps: LocalRunDeps,
  services: { repo: RunsRepository; runs: DataRuns },
  run: DataRunRow
): Promise<DataRunRow> {
  const { repo, runs } = services;
  const stop = async () => {
    deps.write("Stopping after the current step. What is done is kept.");
    // Said rather than thrown: this runs from the abort event, where a
    // rejection would end the process mid-step instead of at a step's end.
    try {
      await runs.cancel(run.id);
    } catch (error) {
      deps.write(
        `Could not ask the run to stop: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
  const onAbort = () => {
    void stop();
  };
  // A stop asked for before the first step is recorded, awaited, before any
  // step can start: the run is then cancelled with nothing done.
  if (deps.signal?.aborted) await stop();
  else deps.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await runSteps(
      {
        store: repo,
        kinds: deps.kinds,
        heldEffects: deps.heldEffects ?? NO_HELD_EFFECTS,
        ...(deps.now === undefined ? {} : { now: deps.now }),
      },
      {
        runId: run.id,
        // This process holds the run while it takes its steps.
        holder: { runnerId: `local:${crypto.randomUUID()}`, attempt: 0 },
        deadline: null,
        ...(deps.stepBudgetMs === undefined
          ? {}
          : { stepBudgetMs: deps.stepBudgetMs }),
        onStep: current => deps.write(progressLine(current)),
      }
    );
  } finally {
    deps.signal?.removeEventListener("abort", onAbort);
  }

  const ended = (await repo.get(run.id)) ?? run;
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
