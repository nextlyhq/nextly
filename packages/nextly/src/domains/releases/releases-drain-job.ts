/**
 * Materialising due releases as a job type.
 *
 * A release is a promise about a future instant, and nothing keeps a promise
 * unless something runs. This is that something: the runner's periodic sweep
 * reaches this job, the job asks which releases have come due, and performs
 * them through the ordinary content mutation as each member's own author.
 *
 * ## Why a factory rather than a bare definition
 *
 * Materialisation needs the raw adapter — the releases repository is built on
 * it — and a handler receives only its input and a context. The webhook drain
 * takes its dependencies the same way and for the same reason: widening
 * `JobContext` to carry the Nextly instance would point the jobs domain at the
 * instance that owns it.
 *
 * ## Why the pass reports rather than throws
 *
 * `applyDueReleases` records a per-member outcome and never lets one bad member
 * end the pass — an unresolvable author must not stop every other release on
 * the site. The handler therefore succeeds even when members failed, and their
 * releases stay `scheduled` so the next sweep retries them. Throwing here would
 * charge the whole sweep an attempt for one document's problem, and eventually
 * fail the sweep permanently over a single unrunnable member.
 *
 * ## Why overdue releases are told first
 *
 * Before it runs anything, the pass tells the owner of each release that is
 * overdue as it starts (`recordOverdueReleases`). First, so a release the pass
 * then fails to run, or a pass that dies part-way, still leaves its owner
 * told; and contained, so a sweep that fails is logged and never stops the
 * releases due now from running.
 *
 * ## Why releases holding a removed entity's document are stopped first
 *
 * Before that, the pass stops each scheduled release holding a document of a
 * collection or Single removed from code (`stopReleasesOfRemovedEntities`),
 * whether a migration has retired it yet or not.
 * No write to such an entity succeeds, so the release can never run, and
 * this pass is the first writer under the configuration that removed it: a
 * server's start writes nothing. Stopped now, before its time, its owner is
 * told at once instead of at its time; and stopped before anything due runs,
 * a due one is stopped whole rather than part-applied. First, too, so an
 * overdue release it stops is not also reported overdue. Bounded to half of
 * what is left of the pass, so however many releases it finds, the due ones
 * still have time to run; what it did not reach, the next pass does. Contained
 * like the overdue notices: a failure is logged, and never stops the due
 * releases.
 *
 * @module domains/releases/releases-drain-job
 */

import { getNextlyLogger } from "../../observability/logger";
import type { RunAsDeps } from "../../shared/lib/resolve-run-as";
import { rowLockServer } from "../audit/audit-log-writer";
import { systemRunTargetFor } from "../audit/system-run";
import type { JobContentSource } from "../jobs/job-content-api";
import { defineJob } from "../jobs/job-registry";
import type { JobDefinition } from "../jobs/job-registry";

import { applyDueReleases } from "./apply-due-releases";
import type { ApplyDueReleasesResult } from "./apply-due-releases";
import { createReleaseMutations } from "./release-mutations";
import { ReleasesRepository } from "./releases-repository";
import type { ReleasesDbApi } from "./releases-repository";
import { stopReleasesOfRemovedEntities } from "./removed-entity-releases";

/** The registered slug. Stated once so the runner and the trigger agree. */
export const RELEASES_DRAIN_JOB = "releases:drain";

export function createReleasesDrainJob(deps: {
  db: ReleasesDbApi;
  /** The Direct API the member's bound client wraps. */
  contentApi: JobContentSource;
  /** The identity reads, so a member's author can be resolved. */
  runAs: RunAsDeps;
  /**
   * What to do with the outcome of each pass. REQUIRED.
   *
   * Not optional, because a pass can fail members while the job row completes
   * successfully: an author is deleted, a write is refused, a release is
   * cancelled mid-pass. Those releases stay `scheduled` and are retried
   * forever, and with an optional callback the only trace of why is a returned
   * object nobody read — no durable error, nothing for an administrator to
   * diagnose.
   *
   * The domain does not pick a logger: the wiring site knows where a report
   * belongs. Making it required is what forces that decision to be MADE rather
   * than defaulted to silence.
   */
  onOutcome: (result: ApplyDueReleasesResult) => void | Promise<void>;
  /**
   * The repository each pass runs on, built when the pass starts. The install's wiring hands
   * the one carrying its cache revalidator, so a held release's flush reaches the pages readers
   * are served. Optional: left out, a pass runs on a repository of `db` that flushes no pages.
   */
  repository?: () => ReleasesRepository;
}): JobDefinition {
  return defineJob({
    slug: RELEASES_DRAIN_JOB,
    // A sweep: a release comes due at an instant with no request attached, so
    // nothing is ever in a position to enqueue this. A trigger keeps one queued
    // instead. Without it the handler is registered and never runs, which looks
    // exactly like a site with no releases due.
    sweep: true,
    handler: async (_input, context) => {
      const startedAt = Date.now();
      // ONE origin for both sides of the pass's `now() >= deadline` test.
      // `context.now` is the instant the runner is treating as now and does
      // not advance during the pass, so elapsed time comes from the real clock
      // offset by the difference: a virtual clock stays authoritative for WHEN
      // the pass thinks it is, without making the budget unmeasurable.
      const passNow = () =>
        new Date(context.now.getTime() + (Date.now() - startedAt));
      const repository = deps.repository?.() ?? new ReleasesRepository(deps.db);
      // Half of what is left of the pass, on the pass's own clock: the other
      // half is kept for running what is due, whatever the stop finds.
      const stopBy =
        context.now.getTime() +
        (context.deadline.getTime() - context.now.getTime()) / 2;
      await stopReleasesOfRemovedEntitiesContained(
        repository,
        () => passNow().getTime() >= stopBy
      );
      await tellOverdueOwners(repository, context.now);
      const result = await applyDueReleases({
        now: passNow,
        // The runner's own deadline, passed through. It needs no arithmetic:
        // `runJobs` derives it and `context.now` from one clock, and the clock
        // above is anchored to `context.now`, so the two sides already share an
        // origin. Re-expressing it as `context.now + (deadline - context.now)`
        // would cancel to this exact value — a no-op that reads as load-bearing.
        //
        // What this DOES replace is a budget of the job's own. `runJobs` checks
        // its budget before starting a handler and cannot interrupt a running
        // one, so a drain that begins late has less pass left than any constant
        // could know: an earlier job that overran leaves this one with seconds
        // rather than a whole tick, and taking a fixed budget anyway means
        // outliving the invocation and being killed part-way.
        deadline: context.deadline,
        repository,
        mutations: createReleaseMutations({
          contentApi: deps.contentApi,
          lockServer: rowLockServer(deps.db, deps.db.dialect),
        }),
        runAs: deps.runAs,
        // Each due release's one activity row, on the drain's database. The
        // drain itself is a sweep and records none of its own.
        runTarget: systemRunTargetFor(deps.db),
      });
      await deps.onOutcome(result);
    },
  });
}

/**
 * Stop the scheduled releases holding a document of an entity removed from
 * code, logging rather than throwing a failure: the pass still runs what is
 * due, and the next pass asks again.
 */
async function stopReleasesOfRemovedEntitiesContained(
  repository: ReleasesRepository,
  outOfTime: () => boolean
): Promise<void> {
  try {
    await stopReleasesOfRemovedEntities({
      heldScopes: () => repository.scheduledMemberScopes(),
      outOfTime,
    });
  } catch (error) {
    getNextlyLogger().warn({
      kind: "release-removed-entity-stop-failed",
      message:
        "Releases holding a document of an entity removed from code could not be stopped; the next pass tries again",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Tell overdue releases' owners, logging rather than throwing a failure. */
async function tellOverdueOwners(
  repository: ReleasesRepository,
  now: Date
): Promise<void> {
  try {
    await repository.recordOverdueReleases(now);
  } catch (error) {
    getNextlyLogger().warn({
      kind: "release-overdue-notices-failed",
      message:
        "Overdue releases' owners could not be told; the next pass tries again",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
