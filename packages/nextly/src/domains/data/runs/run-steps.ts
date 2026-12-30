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
 * One runner at a time. Each runner is unique to one attempt at a run's
 * steps (`RunRunner`), and the run records the one that holds it. A queued
 * run is taken up, and a running run taken over, by a write naming what was
 * read, BEFORE any step; every step's save and a failure are fenced on the
 * holder; and the holder is checked again after every step. A run is taken
 * over, or a queued run handed to a pass taken up, only by a runner doing the
 * same work (`mayTakeOver`): a pass run again after it handed the run on
 * takes no step, and an attempt started because the one before it went quiet
 * takes the run from it, so the earlier one's save, should it still come,
 * lands nothing. What a step does outside the database is the step
 * contract's to keep safe (`run-kinds`).
 *
 * A cancel is honoured before the run's kind is looked for, so a run whose
 * kind this instance does not know can still be stopped.
 *
 * ## Held to who started it
 *
 * A run a person started is held to them and to what they started it with
 * (`run-as`), whatever its kind: both are judged once a pass, before its
 * first step, and again before each later step of a kind whose steps act as
 * them. Three answers, and only the first takes a step:
 *
 * - they stand: the pass goes on;
 * - they don't, or the run doesn't say what it was started with: the run
 *   fails, saying so, with no work done;
 * - it can't be told (the database is busy, a value can't be read): neither.
 *   The run stays as it is, and the caller tries again later.
 *
 * A run no person started is held to nobody, and goes on as it is.
 *
 * @module domains/data/runs/run-steps
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import {
  runDetachedFromRequest,
  runWithCallerScope,
  runWithRouteActor,
} from "../../../auth/caller-scope";
import { NextlyError } from "../../../errors";

import type { RunAsRefusal, RunAsResolver, StandingStarter } from "./run-as";
import { startedWithOf } from "./run-credential";
import { LONGEST_STEP_MS } from "./run-hold";
import type { RunHeldEffects } from "./run-held-effects";
import {
  checkedPauseReason,
  pauseStage,
  RUN_RETRY_AT_MOST_MS,
  type AnyRunKind,
  type RunKindRegistry,
  type RunJson,
  type RunStepOutcome,
} from "./run-kinds";
import type { DataRunRow, RunsRepository, SavedStep } from "./runs-repository";
import {
  STARTED_WITH_UNKNOWN_ERROR,
  STARTER_FELL_ERROR,
} from "./starter-fell";

/**
 * How long a step may take when the caller does not say. Never more than
 * `LONGEST_STEP_MS`, whatever the caller says, so every step ends well inside
 * the shortest serverless time limit.
 */
const DEFAULT_STEP_BUDGET_MS = 5_000;
/**
 * How long a pass goes on what it was told of its run's starter before it asks
 * again, for a kind not asked before every step. Longer than a scheduled pass
 * lasts, so those ask once; a pass with no such limit is held to its run's
 * starter all the same.
 */
const STANDING_HOLDS_MS = 60_000;
/** Time kept free at the end of a pass for the last write to commit. */
const DEFAULT_PASS_MARGIN_MS = 2_000;

/** The store surface the loop needs. `RunsRepository` satisfies it. */
export type RunsStore = Pick<
  RunsRepository,
  | "get"
  | "markRunning"
  | "takeOver"
  | "commitStep"
  | "markCancelled"
  | "markFailed"
>;

/** Who takes a run's steps. */
export interface RunRunner {
  /**
   * What the run records as its holder: unique to this one attempt at the
   * run's steps, so two attempts running at once never pass for each other.
   */
  id: string;
  /**
   * Whether this runner may take a run over from `holder`, which holds it or
   * was handed it: only when `holder` is this same work under another
   * attempt, one that has stopped or not yet started.
   */
  mayTakeOver(holder: string): boolean;
}

export interface RunStepsDeps {
  store: RunsStore;
  kinds: RunKindRegistry;
  heldEffects: RunHeldEffects;
  /**
   * Judges the starter of a run a person started, and rebuilds them for a
   * kind that runs as them (`run-as`). Absent, no step of such a run is
   * taken: it fails as one whose starter can't be found standing.
   */
  runAs?: RunAsResolver;
  /**
   * Told of a run this runner stopped because its starter no longer stands,
   * and why, once the run is marked. A failure of it is the caller's to keep
   * from the run, which has stopped either way.
   */
  onStarterFell?: (run: DataRunRow, cause: StarterFellCause) => Promise<void>;
  /** Told that a run's starter couldn't be judged, with the error, so no step was taken. */
  onStarterUnchecked?: (run: DataRunRow, error: unknown) => void;
  /**
   * Queues the pass a run waits for until `dueAt` and hands the run to it, in
   * the transaction that saves the step that put it off, so a runner that
   * stops right after has lost neither the step nor the wait. Answers the
   * run's new holder. Absent where the caller of {@link runSteps} queues no
   * pass: the run then stays this runner's.
   */
  passLater?: (
    tx: TransactionContext,
    runId: string,
    dueAt: Date
  ) => Promise<string>;
  now?: () => Date;
}

export interface RunStepsInput {
  runId: string;
  /**
   * Who takes the steps: an attempt at a jobs runner's pass, or the CLI
   * process. Only the runner that holds a running run takes its steps.
   */
  runner: RunRunner;
  /** When this pass must have returned; `null` for no limit (the CLI). */
  deadline: Date | null;
  /** The most a single step is given; capped at `LONGEST_STEP_MS`. */
  stepBudgetMs?: number;
  /** Time kept free before `deadline`. */
  marginMs?: number;
  /** Told after each saved step, with the run as it now stands. */
  onStep?: (run: DataRunRow) => void;
  /**
   * Awaited after each saved step, before the run is read again: a caller
   * whose own stop request is still being written settles it here, so the
   * read sees it and no further step starts.
   */
  beforeNextStep?: () => Promise<void>;
}

/**
 * Why the loop returned:
 * - `done`, `cancelled`, `failed`: the run reached that state here.
 * - `more`: the pass ran out of time with work left; the caller queues the
 *   next pass.
 * - `lost`: the run is not this runner's: another runner holds it or took it
 *   over, or it was cancelled or failed meanwhile, so this runner leaves it
 *   to whoever has it.
 * - `idle`: there was nothing to do: the run is gone, over, paused or
 *   waiting for approval.
 * - `no_kind`: this instance does not know the run's kind, so it took no
 *   step and left the run as it was. During a rolling deploy an instance not
 *   replaced yet can meet a kind added since; the caller tries again later.
 * - `unchecked`: whether the run's starter still stands could not be told, so
 *   no further step was taken and the run was left as it was; the caller tries
 *   again later.
 * - `paused`: a step paused the run; it waits for someone to resume it.
 * - `later`: a step put the run's next pass off until `retryAt`, queued with
 *   the step where the caller has passes (`RunStepsDeps.passLater`).
 */
export type RunStepsOutcome =
  | "done"
  | "cancelled"
  | "failed"
  | "more"
  | "lost"
  | "idle"
  | "no_kind"
  | "unchecked"
  | "paused"
  | "later";

export interface RunStepsResult {
  outcome: RunStepsOutcome;
  /** Steps this call saved. */
  steps: number;
  /** For `later`: when the next pass is due. */
  retryAt?: Date;
}

const IDLE: RunStepsResult = { outcome: "idle", steps: 0 };
const LOST: RunStepsResult = { outcome: "lost", steps: 0 };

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
  let judged: Judged | undefined;
  for (;;) {
    const startedAt = now();
    const stepDeadline = nextStepDeadline(input, startedAt, steps, longestMs);
    if (stepDeadline === null) return { outcome: "more", steps };

    // A precondition of the step, asked before anything of it runs.
    const standing = await standingFor(
      deps,
      kind,
      run,
      judged,
      startedAt.getTime()
    );
    if (!("starter" in standing)) {
      const outcome = await stopped(deps, run, input.runner.id, standing, now);
      return { outcome, steps };
    }
    judged = standing;

    const ended = await takeStep(deps, kind, run, input.runner.id, {
      starter: standing.starter,
      stepDeadline,
      startedAt,
      now,
    });
    if (ended === "paused" || (typeof ended === "object" && ended !== null)) {
      return waiting(deps, input, run.id, ended, steps + 1, now);
    }
    if (ended !== null) return { outcome: ended, steps };

    steps += 1;
    longestMs = Math.max(longestMs, now().getTime() - startedAt.getTime());

    await input.beforeNextStep?.();
    const fresh = await deps.store.get(run.id);
    if (fresh === null) return { outcome: "lost", steps };
    run = fresh;
    input.onStep?.(run);
    const stop = await afterStep(deps, run, input.runner, steps, now);
    if (stop !== null) return stop;
  }
}

/**
 * Whether the loop stops after a saved step, read from the run as it now
 * stands: done, no longer held by this runner, or asked to stop.
 */
async function afterStep(
  deps: RunStepsDeps,
  run: DataRunRow,
  runner: RunRunner,
  steps: number,
  now: () => Date
): Promise<RunStepsResult | null> {
  if (run.state === "done") return { outcome: "done", steps };
  if (run.state !== "running" || run.runnerId !== runner.id) {
    return { outcome: "lost", steps };
  }
  if (run.cancelRequestedAt !== null) {
    return cancel(deps, run, runner.id, steps, now);
  }
  return null;
}

/**
 * How the loop ends after a step that paused its run or put it off: the run
 * waits now, so a cancel asked during the step is honoured here, as no pass
 * may come for a day and none comes to a paused run.
 */
async function waiting(
  deps: RunStepsDeps,
  input: RunStepsInput,
  runId: string,
  then: "paused" | Later,
  steps: number,
  now: () => Date
): Promise<RunStepsResult> {
  await input.beforeNextStep?.();
  const stopped = await cancelAskedMeanwhile(
    deps,
    runId,
    then === "paused" ? null : then.holder,
    steps,
    now
  );
  if (stopped !== null) return stopped;
  return then === "paused"
    ? { outcome: "paused", steps }
    : { outcome: "later", steps, retryAt: then.later };
}

/**
 * After a step that paused its run or put it off: a cancel asked while the
 * step ran stops the run now, as it would have at the end of any step. `null`
 * when none was asked, or the run moved on from how the step left it: paused,
 * or running and held by `holder`, this runner or the pass it was handed to.
 */
async function cancelAskedMeanwhile(
  deps: RunStepsDeps,
  runId: string,
  holder: string | null,
  steps: number,
  now: () => Date
): Promise<RunStepsResult | null> {
  const run = await deps.store.get(runId);
  if (run === null || run.cancelRequestedAt === null) return null;
  const asLeft =
    holder === null
      ? run.state === "paused"
      : run.state === "running" && run.runnerId === holder;
  return asLeft ? cancel(deps, run, holder, steps, now) : null;
}

/**
 * Read the run, hold it, and find its kind: a queued run is moved to
 * running, held by this runner; a running run is taken over where this
 * runner may. A cancel is honoured first, kind or no kind. Gives back the
 * outcome instead when there is nothing for this runner to do.
 */
async function takeUp(
  deps: RunStepsDeps,
  input: RunStepsInput,
  now: () => Date
): Promise<{ run: DataRunRow; kind: AnyRunKind } | RunStepsResult> {
  const read = await deps.store.get(input.runId);
  if (read === null) return IDLE;
  const run = await holdRun(deps, read, input.runner, now);
  if ("outcome" in run) return run;

  // Stopping needs no step, so it needs no kind either: a run whose kind
  // this instance does not know is stopped here all the same.
  if (run.cancelRequestedAt !== null) {
    return cancel(deps, run, input.runner.id, 0, now);
  }

  // Not recorded as the run failing: the kind exists, on instances newer
  // than this one, and the caller tries again on one of them.
  const kind = deps.kinds.get(run.kind);
  if (kind === undefined) return { outcome: "no_kind", steps: 0 };

  if (run.state === "running") return { run, kind };
  if (!(await deps.store.markRunning(run, input.runner.id, now()))) {
    return LOST;
  }
  return { run: { ...run, state: "running", runnerId: input.runner.id }, kind };
}

/**
 * The run as this runner holds it: a queued run as it was read (taken up
 * later, once its kind is known), or a running run this runner holds or has
 * just taken over. `lost` for a run another runner holds or was handed,
 * `idle` for one with nothing to do (over, paused, waiting for approval).
 */
async function holdRun(
  deps: RunStepsDeps,
  run: DataRunRow,
  runner: RunRunner,
  now: () => Date
): Promise<DataRunRow | RunStepsResult> {
  // A queued run handed to a pass is that pass's to take up; the claim names
  // the holder read here, so a hand-over meanwhile defeats it.
  if (run.state === "queued") return mayTakeUp(run, runner) ? run : LOST;
  if (run.state !== "running") return IDLE;
  if (run.runnerId === runner.id) return run;
  return takeOver(deps, run, runner, now);
}

/** Whether a queued run is this runner's: handed to nobody, or to its work. */
function mayTakeUp(run: DataRunRow, runner: RunRunner): boolean {
  const holder = run.runnerId;
  return holder === null || holder === runner.id || runner.mayTakeOver(holder);
}

/**
 * Take a running run over from another runner, where it is this same work
 * under another attempt; otherwise that runner takes the steps, cancel
 * included. The run is read again after, so a cancel recorded while it was
 * taken over is seen before any step.
 */
async function takeOver(
  deps: RunStepsDeps,
  run: DataRunRow,
  runner: RunRunner,
  now: () => Date
): Promise<DataRunRow | RunStepsResult> {
  const holder = run.runnerId;
  if (holder === null || !runner.mayTakeOver(holder)) return LOST;
  if (!(await deps.store.takeOver(run, runner.id, now()))) return LOST;
  const taken = await deps.store.get(run.id);
  return taken?.state === "running" && taken.runnerId === runner.id
    ? taken
    : LOST;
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
  const stepBudgetMs = Math.min(
    input.stepBudgetMs ?? DEFAULT_STEP_BUDGET_MS,
    LONGEST_STEP_MS
  );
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
 * How a saved step left its run: going on (`null`), paused, or waiting for a
 * later pass.
 */
type StepThen = null | "paused" | Later;

/** A run put off until `later`, and who holds it until then. */
interface Later {
  readonly later: Date;
  readonly holder: string;
}

/**
 * A step's outcome as the run saves it, and what follows it. A pause keeps
 * its reason as the stage; a later pass is held between now and
 * {@link RUN_RETRY_AT_MOST_MS} ahead. An outcome that asks for two of
 * finishing, pausing and waiting at once, a pause reason that is not a short
 * code and a line of plain text, or a `retryAt` that is not a time, fails
 * the run rather than being guessed at.
 */
function savedOutcome(
  outcome: RunStepOutcome<RunJson>,
  now: Date
): { saved: SavedStep; then: null | "paused" | { later: Date } } {
  const asked = [
    outcome.finished !== undefined,
    outcome.pause !== undefined,
    outcome.retryAt !== undefined,
  ].filter(Boolean).length;
  if (asked > 1) {
    throw NextlyError.invalidInput({
      message:
        "A data run step may finish its run, pause it or put it off, but only one of them.",
    });
  }
  const base: SavedStep = {
    position: outcome.position,
    stage: outcome.stage,
    counts: outcome.counts,
  };
  if (outcome.finished !== undefined) {
    return { saved: { ...base, finished: outcome.finished }, then: null };
  }
  if (outcome.pause !== undefined) {
    const reason = checkedPauseReason(outcome.pause.reason);
    return {
      saved: { ...base, stage: pauseStage(reason), paused: true },
      then: "paused",
    };
  }
  if (outcome.retryAt !== undefined) {
    const at =
      outcome.retryAt instanceof Date ? outcome.retryAt.getTime() : Number.NaN;
    if (!Number.isFinite(at)) {
      throw NextlyError.invalidInput({
        message:
          "A data run step put its run off with a retryAt that is not a time.",
      });
    }
    const latest = now.getTime() + RUN_RETRY_AT_MOST_MS;
    const later = new Date(Math.min(Math.max(at, now.getTime()), latest));
    return { saved: base, then: { later } };
  }
  return { saved: base, then: null };
}

/**
 * What a step's save writes beside the position, and how the run is left once
 * it is saved: the step's own writes, then, for a run put off, its next pass
 * and the hand-over to it.
 */
function savedWith(
  deps: RunStepsDeps,
  runId: string,
  runnerId: string,
  outcome: RunStepOutcome<RunJson>,
  then: null | "paused" | { later: Date }
): { write: RunStepOutcome<RunJson>["write"]; left: () => StepThen } {
  const { passLater } = deps;
  if (then === null || then === "paused") {
    return { write: outcome.write, left: () => then };
  }
  let holder = runnerId;
  return {
    write:
      passLater === undefined
        ? outcome.write
        : async tx => {
            await outcome.write?.(tx);
            holder = await passLater(tx, runId, then.later);
          },
    left: () => ({ later: then.later, holder }),
  };
}

/** Why a run's starter no longer stands, or why the run can't be held to one at all. */
export type StarterFellCause =
  | RunAsRefusal
  /** A person started it, and it doesn't say with what: an earlier version's run. */
  | "started-with-unknown"
  /** What it keeps of its start is not what its kind's steps act on now. */
  | "kind-changed"
  /** Nobody started a run whose steps act as whoever did, or nothing here can judge them. */
  | "no-starter";

/**
 * What judging a run's starter came to: who the step acts as (nobody for a
 * kind that runs as nobody), why the run stops, or the error that left it
 * unanswered.
 */
type Judgement =
  | { readonly starter: StandingStarter | undefined }
  | { readonly fell: StarterFellCause }
  | { readonly unchecked: unknown };

/**
 * Whether the run may take a step, by who started it and with what, judged
 * now. `samePass` says this pass has judged them already (`RunAsResolver`).
 *
 * A run nobody started is held to nobody. One a person started that keeps
 * nothing of what they started it with can't be held to it, so it takes no
 * step. Nor does one whose kind has changed under it: its steps would go on
 * as nobody, held to no one's rights, or as somebody it wasn't started to act
 * as.
 */
async function judgeStarter(
  deps: RunStepsDeps,
  kind: AnyRunKind,
  run: DataRunRow,
  samePass: boolean
): Promise<Judgement> {
  const acts = kind.runAs !== undefined;
  if (run.startedBy === null) {
    return acts || run.startedWith !== null
      ? { fell: "no-starter" }
      : { starter: undefined };
  }
  const kept = startedWithOf(run.startedWith);
  if (kept === null) return { fell: "started-with-unknown" };
  if (kept.actsAs !== acts) return { fell: "kind-changed" };
  if (deps.runAs === undefined) return { fell: "no-starter" };
  try {
    const answer = await deps.runAs.resolve(
      { startedBy: run.startedBy, credential: kept.credential },
      {
        permissions: [
          ...new Set([...kept.needs, ...(kind.runAs?.permissions ?? [])]),
        ],
      },
      { samePass }
    );
    if (!answer.stands) return { fell: answer.cause };
    return { starter: acts ? answer : undefined };
  } catch (error) {
    return { unchecked: error };
  }
}

/** A run's starter found standing, or that it has none, and when this pass was told. */
interface Judged {
  readonly starter: StandingStarter | undefined;
  readonly at: number;
}

/**
 * The run's starter as this pass goes on: `earlier`, what it was already
 * told, while that holds, or judged now. A kind whose steps act as their
 * starter has them judged before every step, since each step acts with what
 * they hold then.
 */
async function standingFor(
  deps: RunStepsDeps,
  kind: AnyRunKind,
  run: DataRunRow,
  earlier: Judged | undefined,
  at: number
): Promise<Judged | Exclude<Judgement, { starter: unknown }>> {
  const holds = earlier !== undefined && at - earlier.at < STANDING_HOLDS_MS;
  if (holds && kind.runAs === undefined) return earlier;
  const answer = await judgeStarter(deps, kind, run, holds);
  if (!("starter" in answer)) return answer;
  return { starter: answer.starter, at: holds ? earlier.at : at };
}

/**
 * Ends a pass whose run may take no step: the run failed, saying why in the
 * words everybody who follows it may read, or left as it is where nothing
 * could be told. `lost` where the run moved under this runner, which whoever
 * moved it then decides.
 */
async function stopped(
  deps: RunStepsDeps,
  run: DataRunRow,
  runnerId: string,
  answer: Exclude<Judgement, { starter: unknown }>,
  now: () => Date
): Promise<"failed" | "lost" | "unchecked"> {
  if ("unchecked" in answer) {
    deps.onStarterUnchecked?.(run, answer.unchecked);
    return "unchecked";
  }
  const failed = await deps.store.markFailed(
    run.id,
    run.step,
    runnerId,
    answer.fell === "started-with-unknown"
      ? STARTED_WITH_UNKNOWN_ERROR
      : STARTER_FELL_ERROR,
    now()
  );
  if (!failed) return "lost";
  await deps.onStarterFell?.(run, answer.fell);
  return "failed";
}

/**
 * Run a step's code, and its writes, as its starter alone: outside whatever
 * request the pass is driven from, and with a key's own scope in force for
 * everything the code calls, as a request made on that key has it. So a call
 * that names only the person is judged by the key too, never by all the
 * person may do. What it writes as its starter is recorded under them as a
 * request of theirs is: the key by its id, never the person who made it.
 */
function actingAs<T>(
  starter: StandingStarter | undefined,
  work: () => Promise<T>
): Promise<T> {
  if (starter === undefined) return runDetachedFromRequest(work);
  const { caller, actor } = starter;
  const { id: userId } = caller.user;
  return runDetachedFromRequest(() =>
    runWithRouteActor({ userId, actor }, () =>
      runWithCallerScope(caller.authenticatedScope, work, userId)
    )
  );
}

/**
 * Take one step and commit it with its writes. `null` when it was saved and
 * the run goes on; `paused` or a later pass when the step said so; otherwise
 * how the run ended here: `failed` when the step threw, `lost` when the run
 * moved under this runner. Called only once the run's starter was found
 * standing, with who the step acts as (`time.starter`).
 */
async function takeStep(
  deps: RunStepsDeps,
  kind: AnyRunKind,
  run: DataRunRow,
  runnerId: string,
  time: {
    starter: StandingStarter | undefined;
    stepDeadline: Date;
    startedAt: Date;
    now: () => Date;
  }
): Promise<"failed" | "lost" | StepThen> {
  const { now, starter } = time;
  try {
    return await actingAs(starter, async () => {
      const outcome = await kind.step({
        runId: run.id,
        runnerId,
        input: run.input ?? {},
        position: run.position ?? {},
        step: run.step,
        stepDeadline: time.stepDeadline,
        now: time.startedAt,
        ...(starter === undefined ? {} : { runAs: starter.caller }),
      });
      const { saved, then } = savedOutcome(outcome, now());
      const { write, left } = savedWith(deps, run.id, runnerId, outcome, then);
      const committed = await deps.store.commitStep(
        run.id,
        run.step,
        runnerId,
        saved,
        write,
        now()
      );
      return committed ? left() : "lost";
    });
  } catch (error) {
    // A step that throws fails the run, keeping what earlier steps did; it
    // can be resumed from its position. If the run moved meanwhile, the
    // fenced write refuses and whoever moved it decides.
    const message = error instanceof Error ? error.message : String(error);
    const failed = await deps.store.markFailed(
      run.id,
      run.step,
      runnerId,
      message,
      now()
    );
    return failed ? "failed" : "lost";
  }
}

/**
 * Stop a run a person asked to stop: mark it cancelled, and release what it
 * held for the work it did in the same transaction, once the mark has
 * landed (`markCancelled`). A queued run is stopped from queued; a running
 * one only while `holder` holds it.
 */
async function cancel(
  deps: RunStepsDeps,
  run: DataRunRow,
  holder: string | null,
  steps: number,
  now: () => Date
): Promise<RunStepsResult> {
  const marked = await deps.store.markCancelled(
    {
      id: run.id,
      step: run.step,
      states: [run.state],
      ...(run.state === "running" ? { holder } : {}),
    },
    now(),
    tx => deps.heldEffects.endEarly(run.id, tx)
  );
  return { outcome: marked ? "cancelled" : "lost", steps };
}
