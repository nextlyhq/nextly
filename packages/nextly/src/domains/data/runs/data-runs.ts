/**
 * Data runs: start one, read them, cancel one, resume one.
 *
 * The internal API the run's readers and steerers build on (`nextly jobs`,
 * the run page, long operations through the doors, `data copy`, bulk jobs).
 * Kept small on purpose: a run is started from a registered kind and an
 * input, read by id or listed, cancelled, or resumed. Everything else about a
 * run is its row.
 *
 * ## "No runner is set up"
 *
 * A run queued for the jobs runner that no runner has started within
 * {@link NO_RUNNER_AFTER_MS} is marked: its `noRunnerAt` is set, for a reader
 * to point the person to how to run the jobs queue. The run stays `queued`, so once a runner is set up it starts by itself and
 * the mark clears. The check runs whenever runs are read, because on a site
 * with no runner nothing else ever runs: a check left to a background job
 * would itself never run there.
 *
 * @module domains/data/runs/data-runs
 */

import { NextlyError } from "../../../errors";
import type { DataRunRunner } from "../../../schemas/data-runs/types";
import { enqueueInTransaction } from "../../jobs/jobs-repository";

import { DATA_RUN_JOB_SLUG } from "./data-run-job";
import type { RunHeldEffects } from "./run-held-effects";
import type { RunJson, RunKindRegistry } from "./run-kinds";
import { assertRunMove } from "./run-states";
import type {
  DataRunRow,
  RunsDatabase,
  RunsRepository,
} from "./runs-repository";

/** How long a queued run waits for a runner before it is marked. */
export const NO_RUNNER_AFTER_MS = 10 * 60_000;

export interface DataRunsDeps {
  db: Pick<RunsDatabase, "transaction">;
  repo: RunsRepository;
  kinds: RunKindRegistry;
  heldEffects: RunHeldEffects;
  now?: () => Date;
}

/** What starting a run takes. */
export interface StartDataRun {
  kind: string;
  input: RunJson;
  /** `jobs` (the default) queues it for the jobs runner; `local` is the CLI. */
  runsIn?: DataRunRunner;
  startedBy?: string | null;
  onBehalfOf?: string | null;
  siteRole?: string | null;
  planDigest?: string | null;
  backupId?: string | null;
}

export class DataRuns {
  private readonly now: () => Date;

  constructor(private readonly deps: DataRunsDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Record a new run, queued, at the position its kind starts from. A run
   * for the jobs runner has its first pass queued in the same transaction,
   * so there is never a queued run with no pass coming, or a pass with no run.
   */
  async start(request: StartDataRun): Promise<DataRunRow> {
    const kind = this.deps.kinds.get(request.kind);
    if (kind === undefined) {
      throw NextlyError.invalidInput({
        message: `No data run kind is registered as "${request.kind}".`,
      });
    }
    const id = crypto.randomUUID();
    const now = this.now();
    const begin = await kind.start(request.input, { runId: id, now });
    const runsIn = request.runsIn ?? "jobs";

    await this.deps.db.transaction(async tx => {
      await this.deps.repo.create(tx, {
        id,
        kind: kind.kind,
        input: request.input,
        position: begin.position,
        stage: begin.stage,
        counts: begin.counts,
        runsIn,
        planDigest: request.planDigest ?? null,
        startedBy: request.startedBy ?? null,
        onBehalfOf: request.onBehalfOf ?? null,
        siteRole: request.siteRole ?? null,
        backupId: request.backupId ?? null,
        now,
      });
      if (runsIn === "jobs") await queuePass(tx, id, now);
    });
    return this.read(id);
  }

  /** One run, after marking any run left waiting with no runner. */
  async get(id: string): Promise<DataRunRow | null> {
    await this.markNoRunner();
    return this.deps.repo.get(id);
  }

  /** Runs, newest first, after marking any run left waiting with no runner. */
  async list(
    input: Parameters<RunsRepository["list"]>[0]
  ): Promise<DataRunRow[]> {
    await this.markNoRunner();
    return this.deps.repo.list(input);
  }

  /**
   * Cancel a run. The request is recorded first. Then, when no step can be
   * in flight (it is queued, paused or waiting for approval with nobody
   * holding it, or running with a holder that stopped for good), this call
   * holds the run and stops it now: it ends what the run held, then marks it
   * cancelled. Otherwise the runner holding it stops it at the end of its
   * current step, keeping what was done.
   *
   * Holding it first is what keeps a runner that started the run a moment
   * ago from having its step's effects let go under it: the hold is a
   * compare-and-set the runner's start and this call cannot both win.
   */
  async cancel(id: string): Promise<DataRunRow> {
    const run = await this.read(id);
    assertRunMove(run.state, "cancelled");
    const now = this.now();
    await this.deps.repo.requestCancel(id, now);
    const asked = await this.read(id);
    const canceller = { runnerId: `cancel:${crypto.randomUUID()}`, attempt: 0 };
    if (await this.deps.repo.holdToCancel(asked, canceller, now)) {
      await this.deps.heldEffects.endEarly(id);
      await this.deps.repo.markCancelled(id, asked.step, canceller, now);
    }
    return this.read(id);
  }

  /**
   * Resume a paused or failed run from its stored position, let one that
   * waited for approval go on, or take back one still marked running whose
   * holder stopped for good (a CLI process that was killed, a pass whose job
   * ran out of attempts). A run for the jobs runner gets its next pass queued
   * with it; a local run is taken up again by the CLI.
   */
  async resume(id: string): Promise<DataRunRow> {
    const run = await this.read(id);
    assertRunMove(run.state, "queued");
    const now = this.now();
    if (
      run.state === "running" &&
      (run.heldUntil === null || run.heldUntil >= now)
    ) {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "The data run is still running. Cancel it, or wait for it to stop.",
        logContext: { runId: id },
      });
    }
    const moved = await this.deps.db.transaction(async tx => {
      if (!(await this.deps.repo.requeue(tx, run, now))) return false;
      if (run.runsIn === "jobs") await queuePass(tx, id, now);
      return true;
    });
    if (!moved) {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "The data run changed while it was being resumed. Read it again.",
        logContext: { runId: id },
      });
    }
    return this.read(id);
  }

  private async markNoRunner(): Promise<void> {
    const now = this.now();
    await this.deps.repo.markNoRunner(
      new Date(now.getTime() - NO_RUNNER_AFTER_MS),
      now
    );
  }

  private async read(id: string): Promise<DataRunRow> {
    const run = await this.deps.repo.get(id);
    if (run === null) {
      throw NextlyError.notFound({ logContext: { runId: id } });
    }
    return run;
  }
}

/** Queue a pass of the jobs runner for a run, in the caller's transaction. */
async function queuePass(
  tx: Parameters<typeof enqueueInTransaction>[0],
  runId: string,
  now: Date
): Promise<void> {
  await enqueueInTransaction(tx, {
    slug: DATA_RUN_JOB_SLUG,
    input: { runId },
    runAt: null,
    // The pass acts as nobody: what a run may do was decided when it was
    // started and planned, and the run's own record says who started it.
    runAsUserId: null,
    now,
  });
}
