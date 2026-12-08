/**
 * A scheduled release's one activity row.
 *
 * Applying a due release is one run (`domains/audit/system-run`): the
 * documents it publishes and withdraws are counted into it rather than
 * recorded a row each (each still has its own History), and the release is
 * recorded once, when its outcome settles: published, or stopped because it
 * can never run. A pass that leaves it scheduled (a member failed and will be
 * retried, or the pass ran out of time) sets its run aside, keeping what it
 * changed for the pass that settles it, which folds it in.
 *
 * The row is filed under `content-releases`, read with the release list's own
 * permission, and recorded as the release, with the person who last scheduled
 * it: who asked for it to run, read under the settle's lock. Its documents
 * are each still written as their own author.
 *
 * The row is written by the settle itself, in its transaction, beside the
 * release's new state (`ReleasesRepository`), and a settle that moves nothing
 * writes none. It is never the settle's condition: written in a savepoint, a
 * row that cannot be written is logged as lost and the release settles.
 *
 * @module domains/releases/release-run-rows
 */

import type { ReleaseState } from "../../schemas/releases/types";
import {
  appSystemRunTarget,
  endSetAsideRunIn,
  finishSystemRun,
  openSystemRun,
  recordRunEndIn,
  runInSystemRun,
  setAsideSystemRun,
  type SystemRun,
  type SystemRunActor,
  type SystemRunTarget,
} from "../audit/system-run";

import { latestScheduleOf, type ReleaseStopReason } from "./release-events";
import { RELEASES_TABLE } from "./release-tables";
import type { ReleaseRow, ReleasesTxApi } from "./releases-repository";

/** How a settle ended a release's run. */
export type ReleaseRunEnding =
  | { outcome: "published" }
  | { outcome: "stopped"; reason?: ReleaseStopReason }
  | { outcome: "cancelled" };

/** How a release's end reads as its run's outcome, and with what facts. */
function runEndOf(ending: ReleaseRunEnding): {
  outcome: "finished" | "failed" | "cancelled";
  facts?: { failedReason: string };
} {
  if (ending.outcome === "published") return { outcome: "finished" };
  if (ending.outcome === "cancelled") return { outcome: "cancelled" };
  return {
    outcome: "failed",
    facts: { failedReason: ending.reason ?? "stopped" },
  };
}

/**
 * The runs of one pass's due releases, as the settle that ends them records
 * them. Handed to `markReleasesPublished` and `blockReleases`.
 */
export interface ReleaseRunEnds {
  /** Record release `releaseId`'s run as `ending` on `tx`; nothing for a release with none. */
  endIn(
    tx: ReleasesTxApi,
    releaseId: string,
    ending: ReleaseRunEnding
  ): Promise<void>;
}

/** The runs of one pass's due releases. */
export interface ReleaseRuns extends ReleaseRunEnds {
  /** Run `work`, a write of release `releaseId`'s, inside its run. */
  within<T>(releaseId: string, work: () => Promise<T>): Promise<T>;
  /**
   * Set aside every run this pass did not end: its release stays scheduled,
   * and what the pass changed of it is kept for the pass that settles it.
   * Never throws.
   */
  setAsideRest(): Promise<void>;
}

/**
 * Open a run for each of `releases`, the pass's due releases: one each,
 * keyed by the release's id, so the pass that settles a release finds what
 * earlier passes changed of it.
 */
export async function openReleaseRuns(
  target: SystemRunTarget,
  releases: readonly Pick<ReleaseRow, "id" | "title" | "createdBy">[]
): Promise<ReleaseRuns> {
  const runs = new Map<string, SystemRun>();
  const createdBy = new Map<string, string | null>();
  for (const release of releases) {
    createdBy.set(release.id, release.createdBy);
    runs.set(
      release.id,
      await openSystemRun(
        {
          kind: "scheduled-run",
          id: release.id,
          title: release.title,
          actor: releaseActor(release.createdBy),
        },
        target,
        { marker: "carried" }
      )
    );
  }
  return {
    within(releaseId, work) {
      const run = runs.get(releaseId);
      return run === undefined ? work() : runInSystemRun(run, work);
    },
    async endIn(tx, releaseId, ending) {
      const run = runs.get(releaseId);
      if (run === undefined) return;
      const { outcome, facts } = runEndOf(ending);
      // In a savepoint of the settle (`recordRunEndIn`): a row that cannot
      // be written, the scheduler's read included, is logged as lost and the
      // release still settles, so the next pass never applies it again.
      await recordRunEndIn(tx, run, outcome, async db => {
        const scheduler = await schedulerOf(
          tx,
          releaseId,
          createdBy.get(releaseId) ?? null
        );
        await finishSystemRun(run, outcome, {
          tx: db,
          actor: releaseActor(scheduler),
          ...(facts === undefined ? {} : { facts }),
        });
      });
    },
    async setAsideRest() {
      for (const run of runs.values()) await setAsideSystemRun(run);
    },
  };
}

/**
 * Who a release's run is recorded for: the person whose schedule (or Publish
 * now) it last ran on, read on `tx`; otherwise, for a schedule an API key or
 * the system made, the release's creator, the person it belongs to.
 */
async function schedulerOf(
  tx: ReleasesTxApi,
  releaseId: string,
  createdBy: string | null
): Promise<string | null> {
  const latest = await latestScheduleOf(tx, releaseId);
  return latest?.actorKind === "person" && latest.actorId !== null
    ? latest.actorId
    : createdBy;
}

/** The release as a run's actor, for `person`; the system for nobody. */
function releaseActor(person: string | null): SystemRunActor {
  return person === null
    ? { kind: "system" }
    : { kind: "release", userId: person };
}

/**
 * Record, on `tx`, the run of release `releaseId` ended outside the drain (a
 * person stopping or cancelling it, or a stop found on its own screen), from
 * what earlier passes kept: nothing was applied now, so a release no pass
 * changed anything of gets no run row. Recorded for the person who last
 * scheduled it, read on `tx`, else the creator its run kept. In a savepoint:
 * a row that cannot be written is logged as lost, and the end still commits.
 */
export async function endSetAsideReleaseIn(
  tx: ReleasesTxApi,
  releaseId: string,
  ending: ReleaseRunEnding
): Promise<void> {
  const target = appSystemRunTarget();
  if (target === undefined) return;
  const { outcome, facts } = runEndOf(ending);
  await endSetAsideRunIn(
    tx,
    target,
    { kind: "scheduled-run", id: releaseId },
    outcome,
    {
      ...(facts === undefined ? {} : { facts }),
      actorOf: async kept =>
        releaseActor(
          await schedulerOf(
            tx,
            releaseId,
            kept.kind === "release" ? kept.userId : null
          )
        ),
    }
  );
}

/**
 * Whether release `releaseId` is still going (a draft or scheduled, held or
 * waiting for its next pass), has ended (published, stopped or cancelled),
 * or is gone: what a start asks before it records a release's kept run
 * counts as stopped.
 */
export async function releaseRunOwnerState(
  db: {
    select<T = unknown>(
      table: string,
      options?: {
        columns?: string[];
        where?: { and: { column: string; op: "="; value: string }[] };
        limit?: number;
      }
    ): Promise<T[]>;
  },
  releaseId: string
): Promise<"live" | "ended" | "gone"> {
  const [row] = await db.select<{ state: ReleaseState }>(RELEASES_TABLE, {
    columns: ["state"],
    where: { and: [{ column: "id", op: "=", value: releaseId }] },
    limit: 1,
  });
  if (row === undefined) return "gone";
  return row.state === "draft" || row.state === "scheduled" ? "live" : "ended";
}
