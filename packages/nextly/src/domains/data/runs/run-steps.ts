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
 * One holder at a time (see the runs repository): the loop works only on a
 * run it holds, coming to hold it by starting it, or, for a later attempt of
 * the job that holds it, by taking it back. Every step's save and a failure
 * are fenced on holding it, and a run another holder has is left alone.
 *
 * @module domains/data/runs/run-steps
 */

import type { RunHeldEffects } from "./run-held-effects";
import type { AnyRunKind, RunKindRegistry } from "./run-kinds";
import type { DataRunRow, RunHolder, RunsRepository } from "./runs-repository";

/** How long a step may take when the caller does not say. */
const DEFAULT_STEP_BUDGET_MS = 5_000;
/** Time kept free at the end of a pass for the last write to commit. */
const DEFAULT_PASS_MARGIN_MS = 2_000;

/** The store surface the loop needs. `RunsRepository` satisfies it. */
export type RunsStore = Pick<
  RunsRepository,
  | "get"
  | "start"
  | "retake"
  | "holdToCancel"
  | "commitStep"
  | "markCancelled"
  | "markFailed"
>;

export interface RunStepsDeps {
  store: RunsStore;
  kinds: RunKindRegistry;
  heldEffects: RunHeldEffects;
  now?: () => Date;
}

export interface RunStepsInput {
  runId: string;
  /**
   * Who takes the steps: one attempt of a jobs pass (its job id and
   * attempt) or the CLI process. Only the holder of a running run takes its
   * steps; see the runs repository.
   */
  holder: RunHolder;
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
 * - `lost`: the run is not this runner's: another runner holds it, or it was
 *   cancelled or failed meanwhile, so this runner leaves it to whoever has it.
 * - `idle`: there was nothing to do: the run is gone, over, paused or
 *   waiting for approval.
 * - `no_kind`: this instance does not know the run's kind, so it took no
 *   step and left the run as it was. During a rolling deploy an instance not
 *   replaced yet can meet a kind added since; the caller tries again later.
 */
export type RunStepsOutcome =
  | "done"
  | "cancelled"
  | "failed"
  | "more"
  | "lost"
  | "idle"
  | "no_kind";

export interface RunStepsResult {
  outcome: RunStepsOutcome;
  /** Steps this call saved. */
  steps: number;
  /**
   * With `no_kind`: whether this runner holds the run (a running run it
   * took back), so the caller hands it on rather than just trying again.
   */
  held?: boolean;
}

export async function runSteps(
  deps: RunStepsDeps,
  input: RunStepsInput
): Promise<RunStepsResult> {
  const now = deps.now ?? (() => new Date());
  const taken = await takeUp(deps, input, now);
  if ("outcome" in taken) return taken;
  const { kind } = taken;
  let { run } = taken;

  let steps = 0;
  let longestMs = 0;
  for (;;) {
    if (run.cancelRequestedAt !== null) {
      return cancel(deps, run, input.holder, steps, now);
    }
    if (run.state !== "running") return { outcome: "idle", steps };

    const startedAt = now();
    const stepDeadline = nextStepDeadline(input, startedAt, steps, longestMs);
    if (stepDeadline === null) return { outcome: "more", steps };

    const ended = await takeStep(deps, kind, run, input.holder, {
      stepDeadline,
      startedAt,
      now,
    });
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
 * Read the run and come to hold it: start a queued run, or take back a
 * running one for a later attempt of the job that holds it. A cancel asked
 * for is acted on here, before the kind is looked up, so a run whose kind no
 * instance knows can still be cancelled. Gives back the outcome instead when
 * there is nothing for this runner to do.
 */
async function takeUp(
  deps: RunStepsDeps,
  input: RunStepsInput,
  now: () => Date
): Promise<{ run: DataRunRow; kind: AnyRunKind } | RunStepsResult> {
  const run = await deps.store.get(input.runId);
  if (run === null) return { outcome: "idle", steps: 0 };
  const me = input.holder;

  if (run.state === "queued") {
    // A stop asked for before it started: end it here, holding it to do so.
    if (run.cancelRequestedAt !== null) {
      if (!(await deps.store.holdToCancel(run, me, now()))) {
        return { outcome: "lost", steps: 0 };
      }
      return cancel(deps, run, me, 0, now);
    }
    // Not recorded as the run failing: the kind exists, on instances newer
    // than this one, and the caller tries again on one of them.
    const kind = deps.kinds.get(run.kind);
    if (kind === undefined) return { outcome: "no_kind", steps: 0 };
    if (!(await deps.store.start(run, me, now()))) {
      return { outcome: "lost", steps: 0 };
    }
    return { run: heldBy(run, me, "running"), kind };
  }

  // Paused, waiting for approval, or over: nothing for a runner to do.
  if (run.state !== "running") return { outcome: "idle", steps: 0 };

  // Running: this runner's, a later attempt of the job that holds it, or
  // another's (which takes its steps, cancel included).
  if (run.runnerId !== me.runnerId) return { outcome: "lost", steps: 0 };
  if (run.runnerAttempt !== me.attempt) {
    if ((run.runnerAttempt ?? 0) > me.attempt) {
      return { outcome: "lost", steps: 0 };
    }
    if (!(await deps.store.retake(run, me, now()))) {
      return { outcome: "lost", steps: 0 };
    }
  }
  const held = heldBy(run, me, "running");
  if (held.cancelRequestedAt !== null) return cancel(deps, held, me, 0, now);

  const kind = deps.kinds.get(run.kind);
  if (kind === undefined) return { outcome: "no_kind", steps: 0, held: true };
  return { run: held, kind };
}

/** The run as `holder` now holds it, in `state`. */
function heldBy(
  run: DataRunRow,
  holder: RunHolder,
  state: DataRunRow["state"]
): DataRunRow {
  return {
    ...run,
    state,
    runnerId: holder.runnerId,
    runnerAttempt: holder.attempt,
  };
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
  holder: RunHolder,
  time: { stepDeadline: Date; startedAt: Date; now: () => Date }
): Promise<"failed" | "lost" | null> {
  const { now } = time;
  try {
    const outcome = await kind.step({
      runId: run.id,
      input: run.input ?? {},
      position: run.position ?? {},
      step: run.step,
      stepDeadline: time.stepDeadline,
      now: time.startedAt,
    });
    const committed = await deps.store.commitStep(
      run.id,
      run.step,
      holder,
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
      holder,
      message,
      now()
    );
    return failed ? "failed" : "lost";
  }
}

/**
 * Stop a run a person asked to stop, which `holder` holds, so no step of it
 * can be in flight: release what it held for the work it did, then mark it
 * cancelled. In that order, so a run is never marked cancelled with its
 * effects still held; releasing is idempotent, so a holder that dies between
 * the two leaves a hold that lapses, and the next one releases again and
 * then marks it.
 */
async function cancel(
  deps: RunStepsDeps,
  run: DataRunRow,
  holder: RunHolder,
  steps: number,
  now: () => Date
): Promise<RunStepsResult> {
  await deps.heldEffects.endEarly(run.id);
  const marked = await deps.store.markCancelled(
    run.id,
    run.step,
    holder,
    now()
  );
  return { outcome: marked ? "cancelled" : "lost", steps };
}
