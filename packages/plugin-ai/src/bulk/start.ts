import { randomUUID } from "node:crypto";

import {
  NextlyError,
  type PluginRouteIdentity,
  type RunView,
} from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

import { budgetsLeft } from "./budgets";
import {
  estimatedAt,
  planOf,
  type JobConfirmed,
  type JobPlan,
} from "./estimate";
import { BULK_KIND, jobInputOf, type JobInput } from "./job";
import { costKept } from "./price";
import { endedRuns, liveJobs, startedBefore, type LiveJob } from "./queue";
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
 * Whether `run` is the job `asked` asks for: `person`'s own, of the same
 * estimate, on the same API key or signed in alike. One asked to stop isn't: it
 * does no more than the entry under way.
 */
function isSameJob(
  run: RunView,
  person: string | null,
  asked: JobInput
): boolean {
  const input = jobInputOf(run.input);
  return (
    run.startedBy === person &&
    !run.cancelRequested &&
    input?.confirm === asked.confirm &&
    input.startedOn === asked.startedOn
  );
}

/** The {@link isSameJob} jobs `person` has going, the first started first. */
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
    .filter(({ run }) => isSameJob(run, person, asked))
    .sort((a, b) => (startedBefore(place(a), place(b)) ? -1 : 1))
    .map(({ run }) => run);
}

/** `at` in whole seconds, which is all SQLite keeps of a run's end. */
const secondOf = (at: Date): number => Math.floor(at.getTime() / 1_000);

/**
 * The {@link isSameJob} job that ended in the second `since`, when the estimate
 * now confirmed was made, or later: done, or stopped before its end, which a
 * resume goes on with. That estimate was of this very job, and its confirm may
 * have been answered with it before. An estimate made once the job had ended is
 * another matter, and starts a job; one of the same second can't be told from
 * one before, and is taken for it, since the other mistake pays twice. Never
 * the one just `started`.
 */
async function endedSince(
  runs: StartSite["runs"],
  person: string | null,
  asked: JobInput,
  since: Date,
  started?: string
): Promise<RunView | undefined> {
  for await (const run of endedRuns(runs, ["done", "failed"])) {
    if (
      run.id !== started &&
      run.endedAt !== null &&
      secondOf(run.endedAt) >= secondOf(since) &&
      isSameJob(run, person, asked)
    ) {
      return run;
    }
  }
  return undefined;
}

/**
 * The one job that goes on of those started for the same estimate: the first.
 * Two estimates of one job can be confirmed at the same instant, as from two
 * windows, and neither start then finds the other's. Each looks again once its
 * own is recorded, so the later look finds both, and cancels every one but the
 * first. The other may be over by then, begun and done between the two looks:
 * the one just started would do its work again, and is cancelled.
 */
async function onlyOne(
  runs: StartSite["runs"],
  started: RunView,
  asked: JobInput,
  since: Date
): Promise<RunView> {
  const person = started.startedBy;
  // Those that go on first: one that ends after that look is found by the next.
  const [first, ...others] = await sameJobs(runs, person, asked);
  const over = await endedSince(runs, person, asked, since, started.id);
  const extra = over === undefined ? others.map(({ id }) => id) : [started.id];
  for (const id of extra) {
    // One that ended meanwhile, or that the other start cancelled, is over.
    await runs.cancel(id).catch(() => undefined);
  }
  return over ?? first ?? started;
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
 * instant too, and by another made before the first job ended. A person's
 * sign-in and each of their API keys start their own. The one way a job starts,
 * for the package's route and its operations.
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
  const person = by.identity.user.id;
  const since = estimatedAt(confirmed.confirm);
  const same =
    (await sameJobs(runs, person, input))[0] ??
    (await endedSince(runs, person, input, since));
  if (same !== undefined) return { run: same, started: false };
  const run = await runs.start({
    kind: BULK_KIND,
    input,
    as: by.identity,
    // Core knows a start by its person alone, and a job is its key's too.
    once: JSON.stringify([input.startedOn, confirmed.confirm]),
  });
  // One found under this estimate may be well on its way, or over. Its own,
  // which a runner may have taken up already, is held to the others.
  if (jobInputOf(run.input)?.startId !== input.startId) {
    return { run, started: false };
  }
  const first = await onlyOne(runs, run, input, since);
  return { run: first, started: first.id === run.id };
}
