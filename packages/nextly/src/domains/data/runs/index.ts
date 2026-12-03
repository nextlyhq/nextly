/**
 * Long data runs: the record, the run kinds, the step runner, and starting,
 * reading, cancelling and resuming a run.
 *
 * How the pieces fit:
 *
 * - A **run kind** (`defineRunKind`) is the code: where a run starts, and one
 *   bounded step of its work. See `run-kinds` for the step contract.
 * - A **run** is one row in `nextly_data_runs`: its kind, input, state,
 *   stage, counts and the position its next step starts from.
 * - **`DataRuns`** starts, reads, cancels and resumes runs.
 * - **`runSteps`** takes a run's steps until it is done, cancelled, failed,
 *   or out of time; the `nextly:data-run` job (`createDataRunJob`) runs it on
 *   the jobs runner, one pass per job, and the CLI runs it in its own process.
 *
 * @module domains/data/runs
 */

export { coreRunKinds } from "./core-run-kinds";
export { createDataRunJob, DATA_RUN_JOB_SLUG } from "./data-run-job";
export {
  DataRuns,
  NO_RUNNER_AFTER_MS,
  NO_RUNNER_HELP_PATH,
  type StartDataRun,
} from "./data-runs";
export { NO_HELD_EFFECTS, type RunHeldEffects } from "./run-held-effects";
export {
  defineRunKind,
  RunKindRegistry,
  type AnyRunKind,
  type RunCounts,
  type RunJson,
  type RunKind,
  type RunStart,
  type RunStepContext,
  type RunStepOutcome,
} from "./run-kinds";
export { canMoveRun, DATA_RUN_MOVES, isFinalRunState } from "./run-states";
export { runSteps, type RunStepsOutcome } from "./run-steps";
export {
  RunsRepository,
  type DataRunRow,
  type RunsDatabase,
} from "./runs-repository";
