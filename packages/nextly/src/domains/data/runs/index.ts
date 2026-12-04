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

// What the rest of the package wires up today: the job and the core kinds.
// The other modules are imported by path until a caller outside this folder
// needs them.
export { coreRunKinds } from "./core-run-kinds";
export { createDataRunJob } from "./data-run-job";
