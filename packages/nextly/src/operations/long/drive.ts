/**
 * Driving a background run from this process while a person waits for it.
 *
 * Every long run is recorded for the site's jobs runner, one pass of the `nextly:data-run` job at
 * a time. A command line that waits runs those passes itself, one after another, through
 * `runJobNow`: the jobs runner's own claim, lease and recorded outcome, so it is another trigger
 * of the same runner, never a second one. A pass another runner already holds is left to it, and
 * the run is read again until that pass ends or its lease lapses.
 *
 * Stopping the wait (Ctrl+C) never cancels the run: the driver stops at once and answers
 * `detached`, leaving the run as its record holds it. A pass that was under way is the process's
 * to end, which a command line does by exiting; its job's lease then lapses, and the next runner
 * (the site's scheduled work, or `nextly jobs resume` driving it here) takes the run over from
 * where its last step saved.
 *
 * @module operations/long/drive
 * @experimental
 */
import { setTimeout as sleepFor } from "node:timers/promises";

import { passJobOf } from "../../domains/data/runs/data-run-job";
import type { DataRunView } from "../../domains/data/runs/data-runs";
import { isFinalRunState } from "../../domains/data/runs/run-states";
import type { JobRegistry } from "../../domains/jobs/job-registry";
import {
  runJobNow,
  type JobsPassDatabase,
  type RunJobsPassOptions,
} from "../../domains/jobs/jobs-runner";
import { NextlyError } from "../../errors/nextly-error";

import type { OperationRunRecord } from "./runs";

/**
 * Runs the pass job `jobId` now, through the jobs runner's own claim and lease, and answers
 * whether this process took it: false when it is not due, or another runner holds it.
 *
 * @experimental
 */
export type RunPassNow = (jobId: string) => Promise<boolean>;

/**
 * Passes run in this process, on `database`, by the job code `registry` holds: each through
 * `runJobNow`, the jobs runner's own way to run one job now.
 *
 * @experimental
 */
export function passesRunHere(
  database: JobsPassDatabase,
  registry: JobRegistry,
  options?: RunJobsPassOptions
): RunPassNow {
  return async jobId =>
    (await runJobNow(database, registry, jobId, options)).claimed > 0;
}

/** How long a driver waits between reads of a run, unless told otherwise. */
const DEFAULT_POLL_MS = 1_000;

/** What driving a run takes. */
export interface DriveDeps {
  readonly record: Pick<OperationRunRecord, "get" | "resume">;
  readonly runPass: RunPassNow;
  /**
   * How long to wait between reads of the run: while a pass runs, for its progress, and while no
   * pass can be taken, for the one another runner holds to end.
   */
  readonly pollMs?: number;
}

/** What a driver is told while it drives. */
export interface DriveOptions {
  /** Aborted when the person stops waiting: the driver answers `detached` and cancels nothing. */
  readonly signal?: AbortSignal;
  /** Told the run each time it is read and has moved. */
  readonly onRun?: (run: DataRunView) => void;
}

/**
 * How driving ended:
 * - `ended`: the run is done, cancelled or failed;
 * - `stopped`: it is paused or waits for a person's approval, which no pass moves;
 * - `detached`: the person stopped waiting, and the run goes on wherever its passes are run.
 *
 * @experimental
 */
export type DriveEnd = {
  readonly kind: "ended" | "stopped" | "detached";
  readonly run: DataRunView;
};

/** What a run read now says about driving it further, or undefined while there is work to drive. */
function endOf(run: DataRunView): DriveEnd | undefined {
  if (isFinalRunState(run.state) || run.state === "failed") {
    return { kind: "ended", run };
  }
  if (run.state === "paused" || run.state === "waiting_for_approval") {
    return { kind: "stopped", run };
  }
  return undefined;
}

/**
 * What a run shows a person while it goes on: its stage (its state where it has none) and its
 * counts, the same facts its progress line is made of, so a read that changed neither tells
 * `onRun` nothing. How it ends is said by whoever drove it, from the run it ended at.
 */
function seenAs(run: DataRunView): string {
  return JSON.stringify([run.stage ?? run.state, run.counts]);
}

/** A promise that settles when `signal` aborts, and never otherwise. */
function abortOf(signal: AbortSignal | undefined): Promise<"abort"> {
  return new Promise(resolve => {
    if (signal === undefined) return;
    if (signal.aborted) resolve("abort");
    else
      signal.addEventListener("abort", () => resolve("abort"), { once: true });
  });
}

/** One drive of one run: how it reads the run, what it last read, and how it waits. */
interface Drive {
  readonly deps: DriveDeps;
  readonly runId: string;
  readonly pollMs: number;
  /** Settles when the person stops waiting. */
  readonly aborted: Promise<"abort">;
  readonly signal: AbortSignal | undefined;
  /** Reads the run, telling `onRun` when it has moved, and keeps it as `latest`. */
  read(): Promise<DataRunView>;
  /** The run as last read. */
  latest(): DataRunView;
}

function driveOf(
  deps: DriveDeps,
  runId: string,
  options: DriveOptions,
  first: DataRunView
): Drive {
  let shown = seenAs(first);
  let latest = first;
  return {
    deps,
    runId,
    pollMs: deps.pollMs ?? DEFAULT_POLL_MS,
    aborted: abortOf(options.signal),
    signal: options.signal,
    read: async () => {
      const run = await readRun(deps, runId);
      latest = run;
      const seen = seenAs(run);
      if (seen !== shown) {
        shown = seen;
        options.onRun?.(run);
      }
      return run;
    },
    latest: () => latest,
  };
}

/** The run, or the answer that there is no such run. */
async function readRun(deps: DriveDeps, runId: string): Promise<DataRunView> {
  const run = await deps.record.get(runId);
  if (run === null) throw NextlyError.notFound({ logContext: { runId } });
  return run;
}

/**
 * Drives the run `runId` from this process until it ends, stops, or the person stops waiting,
 * telling `onRun` how it moves. A run whose runner stopped part-way is resumed from where it
 * stopped, as a person resuming it would.
 *
 * @throws NextlyError (`NOT_FOUND`) when there is no such run.
 */
export async function driveRun(
  deps: DriveDeps,
  runId: string,
  options: DriveOptions = {}
): Promise<DriveEnd> {
  const first = await readRun(deps, runId);
  options.onRun?.(first);
  const drive = driveOf(deps, runId, options, first);
  let run = first;
  for (;;) {
    const end =
      endOf(run) ??
      (drive.signal?.aborted === true
        ? { kind: "detached" as const, run }
        : undefined);
    if (end !== undefined) return end;
    const next = await turn(drive, run);
    if ("end" in next) return next.end;
    run = next.run;
  }
}

/**
 * One turn of a drive: a run whose runner stopped is resumed; otherwise the pass it waits on is
 * run here, or, where another runner holds it, the drive waits a moment and reads it again.
 */
async function turn(
  drive: Drive,
  run: DataRunView
): Promise<{ end: DriveEnd } | { run: DataRunView }> {
  if (run.runnerStopped) {
    // No step is in flight: the run is queued again with a new pass, which the next turn runs.
    await drive.deps.record.resume(drive.runId);
    return { run: await drive.read() };
  }
  const pass = passJobOf(run.runnerId);
  const took =
    pass === null ? false : await passWatched(drive.deps.runPass(pass), drive);
  if (took === "abort") {
    return { end: { kind: "detached", run: drive.latest() } };
  }
  const after = await drive.read();
  if (took || endOf(after) !== undefined) return { run: after };
  const woke = await Promise.race([
    sleepFor(drive.pollMs).then(() => "tick" as const),
    drive.aborted,
  ]);
  return woke === "abort"
    ? { end: { kind: "detached", run: after } }
    : { run: after };
}

/**
 * Waits for the pass `pass` to end, reading the run every `pollMs` meanwhile for its progress, or
 * answers `abort` the moment the person stops waiting. A pass left under way is never awaited
 * again, so a failure it ends with later is kept off the process's unhandled rejections.
 */
async function passWatched(
  pass: Promise<boolean>,
  watch: Pick<Drive, "aborted" | "pollMs" | "read">
): Promise<boolean | "abort"> {
  const settled = pass.then(
    took => ({ kind: "took" as const, took }),
    (error: unknown) => ({ kind: "threw" as const, error })
  );
  for (;;) {
    const next = await Promise.race([
      settled,
      watch.aborted,
      sleepFor(watch.pollMs).then(() => "tick" as const),
    ]);
    if (next === "abort") return "abort";
    if (next === "tick") {
      await watch.read();
      continue;
    }
    if (next.kind === "threw") throw next.error;
    return next.took;
  }
}
