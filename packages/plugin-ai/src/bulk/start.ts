import { randomUUID } from "node:crypto";

import {
  NextlyError,
  type PluginRouteIdentity,
  type RunView,
} from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

import { budgetsLeft } from "./budgets";
import { planOf, type JobConfirmed, type JobPlan } from "./estimate";
import { BULK_KIND, jobInputOf, type JobInput } from "./job";
import { costKept } from "./price";
import { liveJobs, startedBefore, type LiveJob } from "./queue";
import type { BulkSite } from "./started";

/** What starting a job reaches: the package's database and its own runs. */
export type StartSite = Pick<BulkSite, "db" | "runs">;

/** Who starts a job. */
export interface Starter {
  /** Already found to be somebody who may run bulk jobs (`checkBulkAIJobAs`). */
  readonly identity: PluginRouteIdentity;
  /** The API key they ask on, by its id; null for a person. */
  readonly apiKeyId: string | null;
}

/**
 * The jobs `person` has going for the same estimate as `asked`, on the same API
 * key or signed in alike, the first started first. One asked to stop isn't
 * among them: it does no more than the entry under way.
 */
async function sameJobs(
  runs: StartSite["runs"],
  person: string | null,
  asked: JobInput
): Promise<readonly RunView[]> {
  const place = ({ run, position }: LiveJob) => ({
    id: run.id,
    startedAt: position.startedAt,
  });
  return (await liveJobs(runs, asked.task))
    .filter(({ run }) => {
      const input = jobInputOf(run.input);
      return (
        run.startedBy === person &&
        !run.cancelRequested &&
        input?.confirm === asked.confirm &&
        input.startedOn === asked.startedOn
      );
    })
    .sort((a, b) => (startedBefore(place(a), place(b)) ? -1 : 1))
    .map(({ run }) => run);
}

/**
 * The one job that goes on of those started for the same estimate: the first.
 * Two estimates of one job can be confirmed at the same instant, as from two
 * windows, and neither start then finds the other's. Each looks again once its
 * own is recorded, so the later look finds both, and cancels every one but the
 * first.
 */
async function onlyOne(
  runs: StartSite["runs"],
  started: RunView,
  asked: JobInput
): Promise<RunView> {
  const [first, ...others] = await sameJobs(runs, started.startedBy, asked);
  if (first === undefined) return started;
  for (const { id } of others) {
    // One that ended meanwhile, or that the other start cancelled, is over.
    await runs.cancel(id).catch(() => undefined);
  }
  return first;
}

/**
 * The job `confirmed` asks for as it would run now, refused where it is no
 * longer the one that was shown, and where a budget applies to a model with no
 * price, since its first entry would be. Reads alone.
 */
export async function planConfirmed(
  db: StartSite["db"],
  runtime: AIRuntime,
  { identity }: Pick<Starter, "identity">,
  { asked, shown }: JobConfirmed
): Promise<JobPlan> {
  const now = new Date();
  const plan = await planOf(db, runtime, identity, asked, now);
  if (plan.shown !== shown) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This isn't the job that was estimated: its entries, its model or its price differ. Nothing was started. Ask for the estimate again, then confirm it.",
      logContext: { reason: "ai-bulk-estimate-stale" },
    });
  }
  if (typeof plan.entryCost !== "number") {
    const budgets = await budgetsLeft(
      db,
      asked.task,
      identity.user.id,
      null,
      now
    );
    if (budgets.some(each => each.applies)) throw plan.entryCost;
  }
  return plan;
}

/**
 * Starts the job a person confirmed, where `planConfirmed` lets it. The same
 * job asked for twice is started once: by one estimate for good, at the same
 * instant too, and by another while the first job goes on. The one way a job
 * starts, for the package's route and its operations.
 */
export async function startConfirmed(
  { db, runs }: StartSite,
  runtime: AIRuntime,
  by: Starter,
  confirmed: JobConfirmed
): Promise<{ run: RunView; started: boolean }> {
  const plan = await planConfirmed(db, runtime, by, confirmed);
  const input: JobInput = {
    ...confirmed.asked,
    confirm: confirmed.shown,
    startId: randomUUID(),
    startedOn: by.apiKeyId,
    entryCost: costKept(plan.entryCost),
  };
  const [same] = await sameJobs(runs, by.identity.user.id, input);
  if (same !== undefined) return { run: same, started: false };
  const run = await runs.start({
    kind: BULK_KIND,
    input,
    as: by.identity,
    once: confirmed.confirm,
  });
  // One found under this estimate may be well on its way, or over. Its own,
  // which a runner may have taken up already, is held to the others.
  if (jobInputOf(run.input)?.startId !== input.startId) {
    return { run, started: false };
  }
  const first = await onlyOne(runs, run, input);
  return { run: first, started: first.id === run.id };
}
