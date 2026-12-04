/**
 * Take a data run's steps, from its stored position, until it is done, is
 * cancelled, fails, or the pass runs out of time.
 *
 * One loop serves both places a run's steps are taken: a pass of the site's
 * jobs runner (with the pass's deadline) and the CLI's own process (with
 * none). Each step:
 *
 * 1. stops the run first if a person asked it to, so a cancel takes effect
 *    at the end of the step in flight and never in the middle of one;
 * 2. is started only if it can end well inside the pass: the time left must
 *    hold the longest step seen so far in this pass, plus a margin, so the
 *    pass returns before the host's limit rather than being cut off;
 * 3. commits its writes and its new position together (`commitStep`). A step
 *    cut off before that committed nothing and is redone whole next time.
 *
 * The run's own record is read again after every step, so a cancel requested
 * from elsewhere (the admin, `nextly jobs cancel`) is seen at the next step.
 *
 * @module domains/data/runs/run-steps
 */

import { NextlyError } from "../../../errors";

import type { RunHeldEffects } from "./run-held-effects";
import type { AnyRunKind, RunKindRegistry } from "./run-kinds";
import type { DataRunRow, RunsRepository } from "./runs-repository";

/** How long a step may take when the caller does not say. */
const DEFAULT_STEP_BUDGET_MS = 5_000;
/** Time kept free at the end of a pass for the last write to commit. */
const DEFAULT_PASS_MARGIN_MS = 2_000;

/** The store surface the loop needs. `RunsRepository` satisfies it. */
export type RunsStore = Pick<
  RunsRepository,
  "get" | "markRunning" | "commitStep" | "markCancelled" | "markFailed"
>;

export interface RunStepsDeps {
  store: RunsStore;
  kinds: RunKindRegistry;
  heldEffects: RunHeldEffects;
  now?: () => Date;
}

export interface RunStepsInput {
  runId: string;
  /** When this pass must have returned; `null` for no limit (the CLI). */
  deadline: Date | null;
  /** The most a single step is given. */
  stepBudgetMs?: number;
  /** Time kept free before `deadline`. */
  marginMs?: number;
  /** Told after each saved step, with the run as it now stands. */
  onStep?: (run: DataRunRow) => void;
}

/**
 * Why the loop returned:
 * - `done`, `cancelled`, `failed`: the run reached that state here.
 * - `more`: the pass ran out of time with work left; the caller queues the
 *   next pass.
 * - `lost`: the run moved under this runner (another runner saved a step
 *   from the same position, or it was cancelled or failed meanwhile), so this
 *   runner stops and leaves it to whoever moved it.
 * - `idle`: there was nothing to do: the run is gone, over, paused or
 *   waiting for approval.
 */
export type RunStepsOutcome =
  | "done"
  | "cancelled"
  | "failed"
  | "more"
  | "lost"
  | "idle";

export interface RunStepsResult {
  outcome: RunStepsOutcome;
  /** Steps this call saved. */
  steps: number;
}

export async function runSteps(
  deps: RunStepsDeps,
  input: RunStepsInput
): Promise<RunStepsResult> {
  const now = deps.now ?? (() => new Date());
  const taken = await takeUp(deps, input.runId, now);
  if ("outcome" in taken) return taken;
  const { kind } = taken;
  let { run } = taken;

  let steps = 0;
  let longestMs = 0;
  for (;;) {
    if (run.cancelRequestedAt !== null) return cancel(deps, run, steps, now);
    if (run.state !== "running") return { outcome: "idle", steps };

    const startedAt = now();
    const stepDeadline = nextStepDeadline(input, startedAt, steps, longestMs);
    if (stepDeadline === null) return { outcome: "more", steps };

    const ended = await takeStep(deps, kind, run, stepDeadline, startedAt, now);
    if (ended !== null) return { outcome: ended, steps };

    steps += 1;
    longestMs = Math.max(longestMs, now().getTime() - startedAt.getTime());

    const fresh = await deps.store.get(run.id);
    if (fresh === null) return { outcome: "lost", steps };
    run = fresh;
    input.onStep?.(run);
    if (run.state === "done") return { outcome: "done", steps };
  }
}

/**
 * Read the run and its kind, and move a queued run to running. Gives back
 * the outcome instead when there is nothing for this runner to do.
 */
async function takeUp(
  deps: RunStepsDeps,
  runId: string,
  now: () => Date
): Promise<{ run: DataRunRow; kind: AnyRunKind } | RunStepsResult> {
  const run = await deps.store.get(runId);
  if (run === null) return { outcome: "idle", steps: 0 };

  const kind = deps.kinds.get(run.kind);
  if (kind === undefined) {
    // Thrown rather than recorded as the run failing: during a rolling deploy
    // an instance that does not know a new kind yet can take a pass, and the
    // job retries on its own backoff until one that does.
    throw NextlyError.configuration({
      logMessage: `No data run kind is registered as "${run.kind}".`,
      logContext: { runId: run.id, kind: run.kind },
    });
  }

  if (run.state !== "queued" || run.cancelRequestedAt !== null) {
    return { run, kind };
  }
  if (!(await deps.store.markRunning(run, now()))) {
    return { outcome: "lost", steps: 0 };
  }
  return { run: { ...run, state: "running" }, kind };
}

/**
 * When the next step should end by, or `null` when the pass has no time for
 * another step: the time left must hold the longest step seen so far.
 */
function nextStepDeadline(
  input: RunStepsInput,
  startedAt: Date,
  steps: number,
  longestMs: number
): Date | null {
  const stepBudgetMs = input.stepBudgetMs ?? DEFAULT_STEP_BUDGET_MS;
  const marginMs = input.marginMs ?? DEFAULT_PASS_MARGIN_MS;
  const budgetEnd = startedAt.getTime() + stepBudgetMs;
  if (input.deadline === null) return new Date(budgetEnd);

  const passEnd = input.deadline.getTime() - marginMs;
  const left = passEnd - startedAt.getTime();
  // The first step of a pass is always taken when there is any time at all,
  // or a pass whose margin outgrew its budget would never move.
  if (left <= 0 || (steps > 0 && left < longestMs)) return null;
  return new Date(Math.min(budgetEnd, passEnd));
}

/**
 * Take one step and commit it with its writes. `null` when it was saved;
 * otherwise how the run ended here: `failed` when the step threw, `lost`
 * when the run moved under this runner.
 */
async function takeStep(
  deps: RunStepsDeps,
  kind: AnyRunKind,
  run: DataRunRow,
  stepDeadline: Date,
  startedAt: Date,
  now: () => Date
): Promise<"failed" | "lost" | null> {
  try {
    const outcome = await kind.step({
      runId: run.id,
      input: run.input ?? {},
      position: run.position ?? {},
      step: run.step,
      stepDeadline,
      now: startedAt,
    });
    const committed = await deps.store.commitStep(
      run.id,
      run.step,
      {
        position: outcome.position,
        stage: outcome.stage,
        counts: outcome.counts,
        ...(outcome.finished === undefined
          ? {}
          : { finished: outcome.finished }),
      },
      outcome.write,
      now()
    );
    return committed ? null : "lost";
  } catch (error) {
    // A step that throws fails the run, keeping what earlier steps did; it
    // can be resumed from its position. If the run moved meanwhile, the
    // fenced write refuses and whoever moved it decides.
    const message = error instanceof Error ? error.message : String(error);
    const failed = await deps.store.markFailed(
      run.id,
      run.step,
      message,
      now()
    );
    return failed ? "failed" : "lost";
  }
}

/**
 * Stop a run a person asked to stop: release what it held for the work it
 * did, then mark it cancelled. In that order, so a run is never marked
 * cancelled with its effects still held; releasing is idempotent, so a pass
 * that dies between the two releases again next time and then marks it.
 */
async function cancel(
  deps: RunStepsDeps,
  run: DataRunRow,
  steps: number,
  now: () => Date
): Promise<RunStepsResult> {
  await deps.heldEffects.endEarly(run.id);
  const marked = await deps.store.markCancelled(
    run.id,
    run.step,
    ["queued", "running", "waiting_for_approval", "paused"],
    now()
  );
  return { outcome: marked ? "cancelled" : "lost", steps };
}
