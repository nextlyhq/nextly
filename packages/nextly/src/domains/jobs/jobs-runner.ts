/**
 * Assembling a drain pass — the ONE place both triggers build it.
 *
 * The cron/manual route and the post-response fast path call this rather than
 * each constructing their own dependencies, so they cannot drift in how the
 * engine is wired. `domains/webhooks/drain-runner` exists for exactly this
 * reason and states it plainly; the same reasoning applies here, and two
 * triggers that assemble a runner differently are two runners.
 *
 * @module domains/jobs/jobs-runner
 */

import { runDetachedFromRequest } from "../../auth/caller-scope";
import type { NextlyServiceConfig } from "../../di/boot/service-config";
import { container } from "../../di/container";
import { nextly } from "../../direct-api/nextly";
import { NextlyError } from "../../errors";
import type { RunAsDeps } from "../../shared/lib/resolve-run-as";
import { systemRunTargetFor } from "../audit/system-run";
import { recordJobsPassStarted } from "../health/scheduled-work-times";
import type { LimitStore } from "../limits/limit-store";
import { sweepAndReport } from "../limits/limit-sweep-report";

import type { JobRegistry } from "./job-registry";
import { DEFAULT_RETENTION_MS, resolveRetentionMs } from "./job-retention";
import { databaseRunAs, type UsersReadDb } from "./job-run-as";
import { JobsRepository, type JobsDatabase } from "./jobs-repository";
import { SWEEP_KEY_PREFIX } from "./portable-key";
import {
  DEFAULT_MAX_DURATION_MS,
  runJobs,
  type JobsStore,
  type RunJobsResult,
} from "./run-jobs";

/**
 * The database surface one pass needs: the jobs table plus the users read the
 * identity resolver performs. Named as the minimal intersection, rather than the
 * concrete adapter type, so a caller resolves it from the DI container as
 * exactly what a pass uses — the same reason `WebhookDrainDatabase` exists.
 */
export type JobsPassDatabase = JobsDatabase & UsersReadDb;

/** How long a schedule's past windows are kept: 30 days. */
const SCHEDULE_WINDOW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Rows a single pass may remove, so a sweep cannot become a long delete. */
export const DEFAULT_PRUNE_LIMIT = 100;

export interface RunJobsPassOptions {
  now?: () => Date;
  runnerId?: string;
  batchSize?: number;
  maxDurationMs?: number;
  leaseMs?: number;
  random?: () => number;
  /** Override the identity reads; the default goes to the database. */
  runAs?: RunAsDeps;
  /**
   * How long a finished row is kept. `null` disables removal entirely, for a
   * deployment that would rather keep the history and prune it itself.
   */
  retentionMs?: number | null;
  /** Rows one pass may remove. */
  pruneLimit?: number;
  /** Told when a sweep could not be queued; the pass proceeds regardless. */
  onSweepError?: (error: unknown, slug: string) => void;
}

/**
 * Run one drain pass, assembling the engine from the adapter and the registry.
 *
 * Returns once nothing further is immediately actionable or the wall-clock
 * budget is spent; jobs scheduled for a future retry are left for a later pass.
 */
/**
 * The dedupe key that keeps exactly one of a sweep outstanding.
 *
 * Stable, so a second trigger firing while the first sweep is still queued or
 * running is refused as a duplicate rather than queueing a second copy. It stops
 * being a duplicate the moment the row goes terminal: `finalize` clears
 * `dedupe_key` for precisely this reason, so the next trigger queues a fresh
 * sweep instead of finding the key held forever by a job that has been and gone.
 *
 * A sweep that runs out of attempts does NOT go terminal: it becomes Stuck,
 * stays `pending` and keeps the key, so every later pass finds it and queues
 * nothing, and it is tried on its slow schedule until it works. Before, the
 * key was released on the last failure and each pass queued a fresh sweep
 * with a fresh budget, which failed and alerted again every few passes.
 */
export function sweepDedupeKey(slug: string): string {
  return `${SWEEP_KEY_PREFIX}${slug}`;
}

/**
 * Make sure every sweep this installation registered has a row waiting.
 *
 * Without this, a registered sweep is a handler nobody enqueues. `releases:drain`
 * is the case that proves it: a release comes due at an instant with no request
 * attached, so no code path is ever in a position to queue the work, and the
 * queue stays empty while looking exactly like a queue with nothing to do.
 *
 * Failures here do not fail the pass. The jobs already in the table are real
 * work, and refusing to run them because a housekeeping insert failed would turn
 * a recoverable hiccup into a stalled queue.
 */
async function queueSweeps(
  repository: JobsRepository,
  registry: JobRegistry,
  now: Date,
  logger?: (error: unknown, slug: string) => void
): Promise<void> {
  for (const definition of registry.sweeps()) {
    try {
      await queueSweep(repository, definition.slug, now);
    } catch (error) {
      logger?.(error, definition.slug);
    }
  }
}

/**
 * Queue one sweep, or find the one already outstanding: its dedupe key keeps
 * exactly one queued or running, so either way the answer is that row.
 */
function queueSweep(
  repository: JobsRepository,
  slug: string,
  now: Date
): Promise<{ id: string }> {
  return repository.enqueue({
    slug,
    input: null,
    // Due immediately: the trigger firing IS the schedule. A future `runAt`
    // would make the sweep wait for a tick after the one that queued it.
    runAt: null,
    // No principal. A sweep acts as nobody and resolves each item's own
    // identity when it performs it; a user here would be an authority the
    // sweep could lend to work that never asked for it.
    runAsUserId: null,
    dedupeKey: sweepDedupeKey(slug),
    now,
  });
}

/**
 * The parts of a pass both triggers share: the store, the identity reads and
 * the Direct API a job's bound client wraps. One assembly, so a job run on
 * demand runs exactly as it would in a pass.
 */
function passDeps(
  adapter: JobsPassDatabase,
  registry: JobRegistry,
  store: JobsStore,
  options: RunJobsPassOptions | undefined
): Parameters<typeof runJobs>[0] {
  return {
    store,
    registry,
    runAs: options?.runAs ?? databaseRunAs(adapter),
    now: options?.now,
    runnerId: options?.runnerId,
    batchSize: options?.batchSize,
    maxDurationMs: options?.maxDurationMs,
    leaseMs: options?.leaseMs,
    random: options?.random,
    // The real Direct API, resolved lazily per call so a job queued before the
    // runtime finished booting still binds to a live one.
    contentApi: nextly,
    // Each job's activity row, on the database the pass runs on.
    runTarget: systemRunTargetFor(adapter),
  };
}

/**
 * Run one queued job now, if no runner holds it.
 *
 * Through `runJobs` itself, with its candidates narrowed to this one row, so
 * the claim, the lease and its renewal, the identity the job runs as and the
 * recorded outcome are exactly a pass's: running now is another trigger, not a
 * second runner. A job another runner holds, or one that is not pending and
 * due, is not claimed, and the answer's `claimed` is 0. Bounded by
 * `maxDurationMs` the way a pass is, and the handler receives that deadline.
 */
export function runJobNow(
  adapter: JobsPassDatabase,
  registry: JobRegistry,
  jobId: string,
  options?: RunJobsPassOptions
): Promise<RunJobsResult> {
  const repository = new JobsRepository(adapter);
  const store: JobsStore = {
    findDue: input => repository.findDue({ ...input, ids: [jobId] }),
    claimForRun: (id, runnerId, now, leaseMs, run) =>
      repository.claimForRun(id, runnerId, now, leaseMs, run),
    markAttempt: (id, runnerId, attemptCount, now) =>
      repository.markAttempt(id, runnerId, attemptCount, now),
    finalizeOutcome: input => repository.finalizeOutcome(input),
    renewLease: (id, runnerId, now, leaseMs) =>
      repository.renewLease(id, runnerId, now, leaseMs),
    confirmStart: (id, runnerId, now, leaseMs) =>
      repository.confirmStart(id, runnerId, now, leaseMs),
    cancelBeforeStart: input => repository.cancelBeforeStart(input),
    forgetReport: input => repository.forgetReport(input),
  };
  // Nobody's, whoever asked for it: the job runs as whom it names, not under
  // the key of the request that set it going.
  return runDetachedFromRequest(() =>
    runJobs(passDeps(adapter, registry, store, options))
  );
}

/**
 * Run a sweep now, if no runner holds it.
 *
 * Queues the sweep's one outstanding row the way a pass does (or finds it),
 * then runs it through {@link runJobNow}. When another runner is already
 * running it, `claimed` is 0 and nothing ran here; that runner, or the next
 * pass, does the work.
 *
 * A row that is not due is not run either: one waiting out a retry's back-off,
 * and a Stuck one waiting for its next slow try. Callers kick a sweep after
 * their own writes (page-builder's bindings report does, up to once a second
 * per process), so running a Stuck sweep on each kick would turn its hourly
 * try into a retry storm against whatever is broken. So a kick finds the
 * Stuck row by its key, queues nothing, runs nothing, and leaves its Stuck
 * mark and its record of what was reported as they were; the next slow try,
 * or a person's "Retry now", runs it.
 */
export async function runSweepNow(
  adapter: JobsPassDatabase,
  registry: JobRegistry,
  slug: string,
  options?: RunJobsPassOptions
): Promise<RunJobsResult> {
  if (!registry.sweeps().some(definition => definition.slug === slug)) {
    throw NextlyError.internal({
      logContext: { reason: "not-a-registered-sweep", slug },
    });
  }
  const now = (options?.now ?? (() => new Date()))();
  const { id } = await queueSweep(new JobsRepository(adapter), slug, now);
  return runJobNow(adapter, registry, id, options);
}

export function runJobsPass(
  adapter: JobsPassDatabase,
  registry: JobRegistry,
  options?: RunJobsPassOptions
): Promise<RunJobsResult> {
  // Nobody's, as `runJobNow` runs one job.
  return runDetachedFromRequest(() => passAsNobody(adapter, registry, options));
}

async function passAsNobody(
  adapter: JobsPassDatabase,
  registry: JobRegistry,
  options?: RunJobsPassOptions
): Promise<RunJobsResult> {
  const repository = new JobsRepository(adapter);

  // When this pass started, recorded first, before anything is claimed, so
  // the health read can tell a running trigger from a stopped one. Only here:
  // a job run on demand (`runJobNow`) says nothing about the schedule. Never
  // throws: a failed record is logged and the pass goes on.
  await recordJobsPassStarted(adapter, options);

  // BEFORE the drain, so the pass that queues a sweep is also the pass that
  // runs it. Queueing afterwards would leave every sweep waiting for the NEXT
  // trigger, doubling the latency of everything that depends on one.
  await queueSweeps(
    repository,
    registry,
    (options?.now ?? (() => new Date()))(),
    options?.onSweepError
  );
  // The plugins' schedules, after the sweeps and before the drain for the
  // same reason: the pass that enqueues a window's job is the pass that runs
  // it. A schedule that cannot be swept is reported by the schedules
  // themselves and never fails the pass. The sweep spends the pass's own
  // time, so the drain is given what is left of it rather than a fresh
  // budget a serverless limit would cut short.
  const schedules = registry.schedules();
  let drainOptions = options;
  if (schedules !== undefined) {
    const budgetMs = options?.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;
    const sweptFrom = Date.now();
    await schedules
      .sweep((options?.now ?? (() => new Date()))(), sweptFrom + budgetMs)
      .catch(() => undefined);
    drainOptions = {
      ...options,
      maxDurationMs: Math.max(0, budgetMs - (Date.now() - sweptFrom)),
    };
  }

  const result = await runJobs(
    passDeps(adapter, registry, repository, drainOptions)
  );

  // Prune AFTER the drain, and never in a way that can fail it. A queue without
  // this grows forever — a recurring workload writes one row per run, and every
  // finished row keeps its input and its error. Bounded per pass so a sweep
  // cannot become a long delete that outlives the tick running it.
  const retentionMs = resolveRetentionMs(options?.retentionMs);
  if (retentionMs !== null) {
    const now = options?.now ?? (() => new Date());
    try {
      await repository.pruneTerminal(
        new Date(now().getTime() - retentionMs),
        options?.pruneLimit ?? DEFAULT_PRUNE_LIMIT
      );
    } catch {
      // Housekeeping is not the work. A failed prune must not turn a pass that
      // ran its jobs into a pass that reports failure.
    }
  }
  // Schedule windows are kept longer than finished jobs, and on their own
  // clock: a window's record is what stops it being enqueued twice.
  await registry
    .schedules()
    ?.prune(
      new Date(
        (options?.now ?? (() => new Date()))().getTime() -
          SCHEDULE_WINDOW_RETENTION_MS
      ),
      options?.pruneLimit ?? DEFAULT_PRUNE_LIMIT
    )
    .catch(() => 0);

  // Last, and never able to fail a pass that ran its jobs.
  await sweepLimitStore().catch(() => undefined);

  return result;
}

/**
 * The limit store's sweep, where the site said the job runner does it
 * (`rateLimit.sweep: "jobs"`), since the store then runs no timer of its own.
 *
 * Read here rather than handed in by the trigger, so a site that runs its own
 * pass with `runJobsPass` is swept as one that calls the route is. It runs
 * past the pass's own time, for as long as a store call may take. A failure
 * is reported, a store that could not be made included, and the next pass
 * sweeps again.
 */
async function sweepLimitStore(): Promise<void> {
  if (!container.has("config")) return;
  const { rateLimit } = container.get<NextlyServiceConfig>("config");
  if (rateLimit?.sweep !== "jobs") return;
  await sweepAndReport({
    sweep: async () => container.get<LimitStore>("limitStore").sweep(),
  });
}

/**
 * Re-exported so existing importers keep one name for them. Declared in
 * `./job-retention`, a leaf, because this module imports the Direct API and a
 * client wanting the number must not pay for that.
 */
export { DEFAULT_RETENTION_MS, resolveRetentionMs };

/**
 * Re-exported for the same reason: declared in `./job-run-as`, which imports
 * no Direct API, so a person's Retry can ask the runner's own identity rule
 * without importing the runner.
 */
export { databaseRunAs };
